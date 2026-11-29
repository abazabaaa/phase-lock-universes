//! Zero-dependency `wasm32-unknown-unknown` `extern "C"` FFI wrapper around `circle_core`.
//!
//! Exports an opaque handle lifecycle, chunked & synchronous tapestry/atlas
//! rendering, live column probe, twin-walker stepper, and zero-copy raw buffer
//! pointers into WASM linear memory.

use circle_core::{
    deriv, min_derivative, probe_column as core_probe_column, step, AtlasConfig, AtlasState,
    ProbeResult, TapestryConfig, TapestryState, TwinCircleStepper,
};

/// Opaque engine state allocated on the WASM heap via `engine_create`.
pub struct EngineHandle {
    tapestry: TapestryState,
    atlas: AtlasState,
    probe: ProbeResult,
    /// Layout:
    /// `[omega, k, a2, lyapunov, winding, winding_num, winding_den, period, min_slope, has_fold, near_cliff, bistable]`
    probe_scalars: [f64; 12],
    twin: TwinCircleStepper,
    /// Layout:
    /// `[theta_a, theta_b, separation, max_separation, eps0, kick_count, omega, k]`
    twin_telemetry: [f64; 8],
}

impl EngineHandle {
    fn new() -> Self {
        let probe = ProbeResult::default();
        let twin = TwinCircleStepper::new();
        let mut h = Self {
            tapestry: TapestryState::new(),
            atlas: AtlasState::new(),
            probe,
            probe_scalars: [0.0; 12],
            twin,
            twin_telemetry: [0.0; 8],
        };
        h.sync_probe_scalars();
        h.sync_twin_telemetry();
        h
    }

    fn sync_probe_scalars(&mut self) {
        let p = &self.probe;
        self.probe_scalars = [
            p.omega,
            p.k,
            p.a2,
            p.lyapunov,
            p.winding,
            p.winding_num as f64,
            p.winding_den as f64,
            p.period as f64,
            p.min_slope,
            if p.has_fold { 1.0 } else { 0.0 },
            if p.near_cliff { 1.0 } else { 0.0 },
            if p.bistable { 1.0 } else { 0.0 },
        ];
    }

    fn sync_twin_telemetry(&mut self) {
        let t = &self.twin;
        self.twin_telemetry = [
            t.theta_a,
            t.theta_b,
            t.separation,
            t.max_separation,
            t.eps0,
            t.kick_count as f64,
            t.omega,
            t.k,
        ];
    }
}

// ============================================================================
// Lifecycle
// ============================================================================

#[no_mangle]
pub extern "C" fn engine_create() -> *mut EngineHandle {
    Box::into_raw(Box::new(EngineHandle::new()))
}

#[no_mangle]
pub unsafe extern "C" fn engine_destroy(handle: *mut EngineHandle) {
    if !handle.is_null() {
        drop(Box::from_raw(handle));
    }
}

// ============================================================================
// Direct Pure Math Utilities
// ============================================================================

#[no_mangle]
pub extern "C" fn circle_step(theta: f64, omega: f64, k: f64, a2: f64) -> f64 {
    step(theta, omega, k, a2)
}

#[no_mangle]
pub extern "C" fn circle_deriv(theta: f64, k: f64, a2: f64) -> f64 {
    deriv(theta, k, a2)
}

#[no_mangle]
pub extern "C" fn circle_min_deriv(k: f64, a2: f64) -> f64 {
    min_derivative(k, a2)
}

// ============================================================================
// Tapestry Slice Renderer (Chunked + Full Sync)
// ============================================================================

#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn tapestry_begin(
    handle: *mut EngineHandle,
    k: f64,
    a2: f64,
    om_min: f64,
    om_max: f64,
    th_min: f64,
    th_max: f64,
    width: u32,
    height: u32,
    n_trans: u32,
    n_plot: u32,
) {
    tapestry_begin_strip(
        handle,
        k,
        a2,
        om_min,
        om_max,
        th_min,
        th_max,
        width,
        height,
        n_trans,
        n_plot,
        0,
        width.max(1),
    );
}

/// Start a strip in `[start_col, end_col)` on the full-width Ω grid.
/// All buffer dimensions and progress counts are local to the strip.
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn tapestry_begin_strip(
    handle: *mut EngineHandle,
    k: f64,
    a2: f64,
    om_min: f64,
    om_max: f64,
    th_min: f64,
    th_max: f64,
    width: u32,
    height: u32,
    n_trans: u32,
    n_plot: u32,
    start_col: u32,
    end_col: u32,
) {
    if handle.is_null() {
        return;
    }
    let h = &mut *handle;
    h.tapestry.begin_tapestry_strip(
        TapestryConfig {
            k,
            a2,
            om_min,
            om_max,
            th_min,
            th_max,
            width: width as usize,
            height: height as usize,
            n_trans: n_trans as usize,
            n_plot: n_plot as usize,
        },
        start_col as usize,
        end_col as usize,
    );
}

#[no_mangle]
pub unsafe extern "C" fn tapestry_step(handle: *mut EngineHandle, max_cols: u32) -> u32 {
    if handle.is_null() {
        return 0;
    }
    let h = &mut *handle;
    h.tapestry.step_tapestry(max_cols as usize) as u32
}

#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn tapestry_compute(
    handle: *mut EngineHandle,
    k: f64,
    a2: f64,
    om_min: f64,
    om_max: f64,
    th_min: f64,
    th_max: f64,
    width: u32,
    height: u32,
    n_trans: u32,
    n_plot: u32,
) {
    if handle.is_null() {
        return;
    }
    let h = &mut *handle;
    h.tapestry.compute_tapestry(TapestryConfig {
        k,
        a2,
        om_min,
        om_max,
        th_min,
        th_max,
        width: width as usize,
        height: height as usize,
        n_trans: n_trans as usize,
        n_plot: n_plot as usize,
    });
}

#[no_mangle]
pub unsafe extern "C" fn tapestry_rgba_ptr(handle: *const EngineHandle) -> *const u8 {
    if handle.is_null() {
        return std::ptr::null();
    }
    (*handle).tapestry.rgba.as_ptr()
}

#[no_mangle]
pub unsafe extern "C" fn tapestry_rgba_len(handle: *const EngineHandle) -> u32 {
    if handle.is_null() {
        return 0;
    }
    (*handle).tapestry.rgba.len() as u32
}

#[no_mangle]
pub unsafe extern "C" fn tapestry_lyap_ptr(handle: *const EngineHandle) -> *const f32 {
    if handle.is_null() {
        return std::ptr::null();
    }
    (*handle).tapestry.lyap.as_ptr()
}

#[no_mangle]
pub unsafe extern "C" fn tapestry_winding_ptr(handle: *const EngineHandle) -> *const f32 {
    if handle.is_null() {
        return std::ptr::null();
    }
    (*handle).tapestry.winding.as_ptr()
}

#[no_mangle]
pub unsafe extern "C" fn tapestry_winding_num_ptr(handle: *const EngineHandle) -> *const i32 {
    if handle.is_null() {
        return std::ptr::null();
    }
    (*handle).tapestry.winding_num.as_ptr()
}

#[no_mangle]
pub unsafe extern "C" fn tapestry_winding_den_ptr(handle: *const EngineHandle) -> *const i32 {
    if handle.is_null() {
        return std::ptr::null();
    }
    (*handle).tapestry.winding_den.as_ptr()
}

#[no_mangle]
pub unsafe extern "C" fn tapestry_period_ptr(handle: *const EngineHandle) -> *const i32 {
    if handle.is_null() {
        return std::ptr::null();
    }
    (*handle).tapestry.period.as_ptr()
}

#[no_mangle]
pub unsafe extern "C" fn tapestry_bistable_ptr(handle: *const EngineHandle) -> *const u8 {
    if handle.is_null() {
        return std::ptr::null();
    }
    (*handle).tapestry.bistable.as_ptr()
}

#[no_mangle]
pub unsafe extern "C" fn tapestry_width(handle: *const EngineHandle) -> u32 {
    if handle.is_null() {
        return 0;
    }
    (*handle).tapestry.config.width as u32
}

#[no_mangle]
pub unsafe extern "C" fn tapestry_height(handle: *const EngineHandle) -> u32 {
    if handle.is_null() {
        return 0;
    }
    (*handle).tapestry.config.height as u32
}

#[no_mangle]
pub unsafe extern "C" fn tapestry_done_cols(handle: *const EngineHandle) -> u32 {
    if handle.is_null() {
        return 0;
    }
    (*handle).tapestry.next_col as u32
}

// ============================================================================
// 2D Universe Atlas (Arnold Tongues, Chunked + Full Sync)
// ============================================================================

#[no_mangle]
pub unsafe extern "C" fn atlas_begin(
    handle: *mut EngineHandle,
    a2: f64,
    width: u32,
    height: u32,
    k_min: f64,
    k_max: f64,
) {
    if handle.is_null() {
        return;
    }
    (*handle)
        .atlas
        .begin_atlas(a2, width as usize, height as usize, k_min, k_max);
}

/// Start a strip in `[start_row, end_row)` on the full-height K grid.
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn atlas_begin_strip(
    handle: *mut EngineHandle,
    a2: f64,
    width: u32,
    height: u32,
    k_min: f64,
    k_max: f64,
    start_row: u32,
    end_row: u32,
) {
    if handle.is_null() {
        return;
    }
    (*handle).atlas.begin_atlas_strip(
        AtlasConfig {
            a2,
            width: width as usize,
            height: height as usize,
            k_min,
            k_max,
        },
        start_row as usize,
        end_row as usize,
    );
}

#[no_mangle]
pub unsafe extern "C" fn atlas_step(handle: *mut EngineHandle, max_rows: u32) -> u32 {
    if handle.is_null() {
        return 0;
    }
    (*handle).atlas.step_atlas(max_rows as usize) as u32
}

#[no_mangle]
pub unsafe extern "C" fn atlas_compute(
    handle: *mut EngineHandle,
    a2: f64,
    width: u32,
    height: u32,
    k_min: f64,
    k_max: f64,
) {
    if handle.is_null() {
        return;
    }
    (*handle)
        .atlas
        .compute_atlas(a2, width as usize, height as usize, k_min, k_max);
}

#[no_mangle]
pub unsafe extern "C" fn atlas_rgba_ptr(handle: *const EngineHandle) -> *const u8 {
    if handle.is_null() {
        return std::ptr::null();
    }
    (*handle).atlas.rgba.as_ptr()
}

#[no_mangle]
pub unsafe extern "C" fn atlas_rgba_len(handle: *const EngineHandle) -> u32 {
    if handle.is_null() {
        return 0;
    }
    (*handle).atlas.rgba.len() as u32
}

#[no_mangle]
pub unsafe extern "C" fn atlas_lyap_ptr(handle: *const EngineHandle) -> *const f32 {
    if handle.is_null() {
        return std::ptr::null();
    }
    (*handle).atlas.lyap.as_ptr()
}

#[no_mangle]
pub unsafe extern "C" fn atlas_winding_den_ptr(handle: *const EngineHandle) -> *const i32 {
    if handle.is_null() {
        return std::ptr::null();
    }
    (*handle).atlas.winding_den.as_ptr()
}

#[no_mangle]
pub unsafe extern "C" fn atlas_period_ptr(handle: *const EngineHandle) -> *const i32 {
    if handle.is_null() {
        return std::ptr::null();
    }
    (*handle).atlas.period.as_ptr()
}

#[no_mangle]
pub unsafe extern "C" fn atlas_width(handle: *const EngineHandle) -> u32 {
    if handle.is_null() {
        return 0;
    }
    (*handle).atlas.config.width as u32
}

#[no_mangle]
pub unsafe extern "C" fn atlas_height(handle: *const EngineHandle) -> u32 {
    if handle.is_null() {
        return 0;
    }
    (*handle).atlas.config.height as u32
}

#[no_mangle]
pub unsafe extern "C" fn atlas_done_rows(handle: *const EngineHandle) -> u32 {
    if handle.is_null() {
        return 0;
    }
    (*handle).atlas.next_row as u32
}

// ============================================================================
// Single-Column Live Probe
// ============================================================================

#[no_mangle]
pub unsafe extern "C" fn probe_column(handle: *mut EngineHandle, omega: f64, k: f64, a2: f64) {
    if handle.is_null() {
        return;
    }
    let h = &mut *handle;
    h.probe = core_probe_column(omega, k, a2);
    h.sync_probe_scalars();
}

#[no_mangle]
pub unsafe extern "C" fn probe_scalars_ptr(handle: *const EngineHandle) -> *const f64 {
    if handle.is_null() {
        return std::ptr::null();
    }
    (*handle).probe_scalars.as_ptr()
}

#[no_mangle]
pub unsafe extern "C" fn probe_orbit_ptr(handle: *const EngineHandle) -> *const f32 {
    if handle.is_null() {
        return std::ptr::null();
    }
    (*handle).probe.orbit_points.as_ptr()
}

#[no_mangle]
pub unsafe extern "C" fn probe_orbit_len(handle: *const EngineHandle) -> u32 {
    if handle.is_null() {
        return 0;
    }
    (*handle).probe.orbit_points.len() as u32
}

#[no_mangle]
pub unsafe extern "C" fn probe_return_curve_ptr(handle: *const EngineHandle) -> *const f32 {
    if handle.is_null() {
        return std::ptr::null();
    }
    (*handle).probe.return_curve.as_ptr()
}

#[no_mangle]
pub unsafe extern "C" fn probe_return_curve_len(handle: *const EngineHandle) -> u32 {
    if handle.is_null() {
        return 0;
    }
    (*handle).probe.return_curve.len() as u32
}

// ============================================================================
// Live Twin-Walker Stepper
// ============================================================================

#[no_mangle]
pub unsafe extern "C" fn twin_reset(
    handle: *mut EngineHandle,
    omega: f64,
    k: f64,
    a2: f64,
    eps0: f64,
) {
    if handle.is_null() {
        return;
    }
    let h = &mut *handle;
    h.twin.reset(omega, k, a2, eps0);
    h.sync_twin_telemetry();
}

#[no_mangle]
pub unsafe extern "C" fn twin_step(handle: *mut EngineHandle, n: u32) {
    if handle.is_null() {
        return;
    }
    let h = &mut *handle;
    h.twin.step(n as usize);
    h.sync_twin_telemetry();
}

#[no_mangle]
pub unsafe extern "C" fn twin_telemetry_ptr(handle: *const EngineHandle) -> *const f64 {
    if handle.is_null() {
        return std::ptr::null();
    }
    (*handle).twin_telemetry.as_ptr()
}

#[no_mangle]
pub unsafe extern "C" fn twin_cobweb_ptr(handle: *const EngineHandle) -> *const f32 {
    if handle.is_null() {
        return std::ptr::null();
    }
    (*handle).twin.cobweb_a.as_ptr()
}

#[no_mangle]
pub unsafe extern "C" fn twin_cobweb_len(handle: *const EngineHandle) -> u32 {
    if handle.is_null() {
        return 0;
    }
    (*handle).twin.cobweb_a.len() as u32
}

#[no_mangle]
pub unsafe extern "C" fn twin_cobweb_b_ptr(handle: *const EngineHandle) -> *const f32 {
    if handle.is_null() {
        return std::ptr::null();
    }
    (*handle).twin.cobweb_b.as_ptr()
}

#[no_mangle]
pub unsafe extern "C" fn twin_cobweb_b_len(handle: *const EngineHandle) -> u32 {
    if handle.is_null() {
        return 0;
    }
    (*handle).twin.cobweb_b.len() as u32
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn atlas_strips_match_the_full_k_grid() {
        unsafe {
            let full = engine_create();
            let strip = engine_create();
            let (width, height) = (39, 31);
            atlas_compute(full, -0.24, width, height, 0.0, 3.0);
            let full_atlas = &(*full).atlas;

            // At this scale K=1 lies on global row 20. Rendering it as a
            // one-row strip exercises global mapping and gold-line shading.
            for (start, end) in [(0, 20), (20, 21), (21, 24), (24, height)] {
                atlas_begin_strip(strip, -0.24, width, height, 0.0, 3.0, start, end);
                assert_eq!(atlas_width(strip), width);
                assert_eq!(atlas_height(strip), end - start);
                assert_eq!(atlas_step(strip, 0), end - start);
                while atlas_step(strip, 7) > 0 {}
                assert_eq!(atlas_done_rows(strip), end - start);

                let strip_atlas = &(*strip).atlas;
                let first = (start * width) as usize;
                let last = (end * width) as usize;
                assert_eq!(strip_atlas.rgba, full_atlas.rgba[first * 4..last * 4]);
                assert_eq!(strip_atlas.lyap, full_atlas.lyap[first..last]);
                assert_eq!(strip_atlas.period, full_atlas.period[first..last]);
                assert_eq!(strip_atlas.winding_den, full_atlas.winding_den[first..last]);
            }

            engine_destroy(strip);
            engine_destroy(full);
        }
    }

    #[test]
    fn tapestry_strips_match_the_full_omega_grid() {
        unsafe {
            let full = engine_create();
            let strip = engine_create();
            let (width, height) = (97, 55);
            tapestry_compute(
                full, 2.0, -0.24, 0.128, 0.912, 0.15, 0.81, width, height, 200, 300,
            );
            let full_rgba = std::slice::from_raw_parts(
                tapestry_rgba_ptr(full),
                tapestry_rgba_len(full) as usize,
            );

            for (start, end) in [(0, 17), (17, 18), (18, 71), (71, width)] {
                tapestry_begin_strip(
                    strip, 2.0, -0.24, 0.128, 0.912, 0.15, 0.81, width, height, 200, 300, start,
                    end,
                );
                let strip_width = end - start;
                assert_eq!(tapestry_width(strip), strip_width);
                assert_eq!(tapestry_height(strip), height);
                assert_eq!(tapestry_step(strip, 0), strip_width);
                while tapestry_step(strip, 7) > 0 {}
                assert_eq!(tapestry_done_cols(strip), strip_width);
                let rgba = std::slice::from_raw_parts(
                    tapestry_rgba_ptr(strip),
                    tapestry_rgba_len(strip) as usize,
                );
                assert_eq!(rgba.len(), (strip_width * height * 4) as usize);
                for (y, row) in rgba.chunks_exact((strip_width * 4) as usize).enumerate() {
                    let offset = y * width as usize;
                    assert_eq!(
                        row,
                        &full_rgba[(offset + start as usize) * 4..(offset + end as usize) * 4],
                    );
                }

                let full_periods = &(*full).tapestry.period;
                assert_eq!(
                    (*strip).tapestry.period,
                    full_periods[start as usize..end as usize]
                );
            }

            engine_destroy(strip);
            engine_destroy(full);
        }
    }

    #[test]
    fn ffi_lifecycle_tapestry_atlas_probe_and_twin() {
        unsafe {
            let h = engine_create();
            assert!(!h.is_null());

            // Chunked tapestry through FFI matches sync tapestry byte-for-byte.
            tapestry_compute(h, 1.30, 0.0, 0.08781, 0.94264, 0.0, 1.0, 48, 32, 300, 400);
            let sync_len = tapestry_rgba_len(h) as usize;
            assert_eq!(sync_len, 48 * 32 * 4);
            let sync_bytes = std::slice::from_raw_parts(tapestry_rgba_ptr(h), sync_len).to_vec();

            tapestry_begin(h, 1.30, 0.0, 0.08781, 0.94264, 0.0, 1.0, 48, 32, 300, 400);
            while tapestry_step(h, 11) > 0 {}
            assert_eq!(tapestry_done_cols(h), 48);
            let chunked_bytes = std::slice::from_raw_parts(tapestry_rgba_ptr(h), sync_len).to_vec();
            assert_eq!(sync_bytes, chunked_bytes);

            // Chunked atlas through FFI.
            atlas_begin(h, 0.0, 32, 24, 0.0, 3.2);
            while atlas_step(h, 5) > 0 {}
            assert_eq!(atlas_done_rows(h), 24);
            assert_eq!(atlas_rgba_len(h), 32 * 24 * 4);
            assert!(!atlas_rgba_ptr(h).is_null());

            // Probe 1/2 bridge at (0.5, 1.30).
            probe_column(h, 0.5, 1.30, 0.0);
            let scalars = std::slice::from_raw_parts(probe_scalars_ptr(h), 12);
            assert!((scalars[0] - 0.5).abs() < 1e-12); // omega
            assert!((scalars[1] - 1.30).abs() < 1e-12); // k
            assert!(scalars[3] < 0.0); // lyapunov
            assert_eq!(scalars[5] as i32, 1); // winding_num
            assert_eq!(scalars[6] as i32, 2); // winding_den
            assert_eq!(scalars[7] as i32, 2); // period
            assert_eq!(scalars[9] as i32, 1); // has_fold
            assert_eq!(probe_orbit_len(h), 128);
            assert_eq!(probe_return_curve_len(h), 256 * 3);

            // Twin stepper divergence in chaos vs convergence in lock.
            twin_reset(h, 0.5, 1.30, 0.0, 1e-3);
            twin_step(h, 80);
            let tel_lock = std::slice::from_raw_parts(twin_telemetry_ptr(h), 8);
            assert!(tel_lock[2] < 1e-6); // separation
            assert_eq!(tel_lock[5] as u64, 80); // kick_count
            assert!(twin_cobweb_len(h) > 0);

            twin_reset(h, 0.24, 1.30, 0.0, 1e-4);
            twin_step(h, 120);
            let tel_chaos = std::slice::from_raw_parts(twin_telemetry_ptr(h), 8);
            assert!(tel_chaos[3] > 0.05); // max_separation

            engine_destroy(h);
        }
    }
}
