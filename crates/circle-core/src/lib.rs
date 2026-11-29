//! Pure `f64` dynamical-systems engine for the Bimodal Sine Circle Map
//! with harmonic wave-shape tilt `a2`:
//!
//! ```text
//! θ_{n+1} = (θ_n + Ω - (K / 2π) sin(2π θ_n) - (a2 / 2π) sin(4π θ_n)) mod 1
//! f'(θ)   = 1 - K cos(2π θ) - 2 a2 cos(4π θ)
//! ```
//!
//! Zero external crate dependencies. All rendering pipelines support both full
//! synchronous execution and deterministic chunked stepping that produces
//! byte-for-byte identical RGBA8 and telemetry buffers.

use std::f64::consts::TAU;
use std::sync::OnceLock;

/// Lyapunov threshold separating locked/periodic (`<=`) from chaotic (`>`).
pub const CHAOS_LYAP_THRESHOLD: f64 = 0.002;

/// Number of samples in the return-map curve `(θ, f(θ), f'(θ))`.
pub const RETURN_CURVE_SAMPLES: usize = 256;

/// Number of settled phase samples returned by `probe_column`.
pub const PROBE_ORBIT_SAMPLES: usize = 128;

/// Maximum cobweb line segments retained per walker in `TwinCircleStepper`.
pub const MAX_COBWEB_SEGMENTS: usize = 64;

/// Obsidian charcoal reference background `RGB(17, 16, 14)` (`#11100e`).
pub const BG_RGB: [u8; 3] = [17, 16, 14];

/// Unwrapped single-step phase increment `F(θ) - θ`.
#[inline]
pub fn step_delta(theta: f64, omega: f64, k: f64, a2: f64) -> f64 {
    let ang = TAU * theta;
    let mut d = omega - (k / TAU) * ang.sin();
    if a2 != 0.0 {
        d -= (a2 / TAU) * (2.0 * ang).sin();
    }
    d
}

/// Wrapped single step of the Bimodal Sine Circle Map into `[0, 1)`.
#[inline]
pub fn step(theta: f64, omega: f64, k: f64, a2: f64) -> f64 {
    wrap_phase(theta + step_delta(theta, omega, k, a2))
}

#[inline]
fn wrap_phase(value: f64) -> f64 {
    // The usual orbit only crosses one boundary. The subtraction in [1, 2)
    // is exact, and the fallback preserves remainder semantics at -1 and
    // outside these ranges.
    if (0.0..1.0).contains(&value) {
        value
    } else if (1.0..2.0).contains(&value) {
        value - 1.0
    } else if value > -1.0 && value < 0.0 {
        value + 1.0
    } else {
        value.rem_euclid(1.0)
    }
}

/// Spatial derivative `f'(θ) = 1 - K cos(2πθ) - 2 a2 cos(4πθ)`.
#[inline]
pub fn deriv(theta: f64, k: f64, a2: f64) -> f64 {
    let ang = TAU * theta;
    let mut d = 1.0 - k * ang.cos();
    if a2 != 0.0 {
        d -= 2.0 * a2 * (2.0 * ang).cos();
    }
    d
}

/// Exact analytical minimum of `deriv(θ, k, a2)` over `θ ∈ [0, 1)`.
///
/// Using `c = cos(2πθ) ∈ [-1, 1]` and `cos(4πθ) = 2c² - 1`,
/// `deriv(θ) = g(c) = -4 a2 c² - K c + (1 + 2 a2)`.
/// Its minimum on `[-1, 1]` occurs at `c = -1`, `c = 1`, or the vertex `c* = -K / (8 a2)`.
#[inline]
pub fn min_derivative(k: f64, a2: f64) -> f64 {
    if a2.abs() < 1e-12 {
        return 1.0 - k.abs();
    }
    let g = |c: f64| -4.0 * a2 * c * c - k * c + (1.0 + 2.0 * a2);
    let mut m = g(1.0).min(g(-1.0));
    let c_star = -k / (8.0 * a2);
    if (-1.0..=1.0).contains(&c_star) {
        m = m.min(g(c_star));
    }
    m
}

/// Critical points (`deriv(θ) = 0`) used as initial conditions so bistable
/// attractors and supercritical caustic folds are captured completely.
///
/// - When `|a2| < 1e-12 && k > 1.0`: exact `±arccos(1/k) / (2π)` wrapped to `[0, 1)`.
/// - When monotonic (`min_derivative(k, a2) >= 0.0`): fallback `[0.15, 0.65]`.
/// - When `a2 != 0` and folded: root scan + bisection on `deriv(θ) = 0` (up to 4 roots).
pub fn critical_points(k: f64, a2: f64) -> Vec<f64> {
    if a2.abs() < 1e-12 {
        if k > 1.0 || k < -1.0 {
            let c = (1.0 / k).clamp(-1.0, 1.0).acos() / TAU;
            return vec![c, (1.0 - c).rem_euclid(1.0)];
        }
        return vec![0.15, 0.65];
    }

    if min_derivative(k, a2) >= 0.0 {
        return vec![0.15, 0.65];
    }

    // General root scan on [0, 1) with bisection refinement to machine precision.
    const SAMPLES: usize = 256;
    let mut roots: Vec<f64> = Vec::with_capacity(4);
    let dt = 1.0 / (SAMPLES as f64);

    let push_unique = |roots: &mut Vec<f64>, cand: f64| {
        let r = cand.rem_euclid(1.0);
        if !roots.iter().any(|&ex| circle_dist(ex, r) < 1e-7) {
            roots.push(r);
        }
    };

    for i in 0..SAMPLES {
        let t0 = (i as f64) * dt;
        let t1 = ((i + 1) as f64) * dt;
        let d0 = deriv(t0, k, a2);
        let d1 = deriv(t1, k, a2);

        if d0.abs() < 1e-13 {
            push_unique(&mut roots, t0);
            continue;
        }
        if (d0 < 0.0 && d1 > 0.0) || (d0 > 0.0 && d1 < 0.0) {
            let mut lo = t0;
            let mut hi = t1;
            let mut flo = d0;
            for _ in 0..54 {
                let mid = 0.5 * (lo + hi);
                let fmid = deriv(mid, k, a2);
                if fmid == 0.0 {
                    lo = mid;
                    hi = mid;
                    break;
                }
                if (flo < 0.0 && fmid < 0.0) || (flo > 0.0 && fmid > 0.0) {
                    lo = mid;
                    flo = fmid;
                } else {
                    hi = mid;
                }
            }
            push_unique(&mut roots, 0.5 * (lo + hi));
        }
    }

    if roots.is_empty() {
        return vec![0.15, 0.65];
    }
    roots.sort_by(|a, b| a.total_cmp(b));
    roots.truncate(4);
    roots
}

/// Shortest distance between two phases on the unit circle `S¹ = [0, 1)`.
#[inline]
pub fn circle_dist(a: f64, b: f64) -> f64 {
    let d = wrap_phase((a - b).abs());
    d.min(1.0 - d)
}

#[inline]
fn gcd_u32(mut a: u32, mut b: u32) -> u32 {
    while b != 0 {
        let t = a % b;
        a = b;
        b = t;
    }
    a.max(1)
}

/// Best reduced rational approximation `p / q` with `1 <= q <= max_q`.
pub fn best_rational(w: f64, max_q: u32) -> (i32, u32) {
    if !w.is_finite() {
        return (0, 1);
    }
    let limit = max_q.max(1);
    let mut best_p: i32 = w.round() as i32;
    let mut best_q: u32 = 1;
    let mut best_err: f64 = (w - best_p as f64).abs();

    for q in 1..=limit {
        let p = (w * (q as f64)).round() as i32;
        let err = (w - (p as f64) / (q as f64)).abs();
        if err + 1e-9 < best_err {
            best_err = err;
            best_p = p;
            best_q = q;
            if best_err < 1e-9 {
                break;
            }
        }
    }

    let g = gcd_u32(best_p.unsigned_abs(), best_q);
    (best_p / (g as i32), best_q / g)
}

/// Exact reduced rational winding ratio when a periodic orbit of period `p` is known,
/// falling back to `best_rational(winding, 16)` if `q > 16` or `period == 0`.
fn winding_rational(winding: f64, period: u32) -> (i32, i32) {
    if period > 0 {
        let turns = (winding * (period as f64)).round() as i32;
        let err = (winding - (turns as f64) / (period as f64)).abs();
        if err < 2e-3 {
            let g = gcd_u32(turns.unsigned_abs(), period);
            let p = turns / (g as i32);
            let q = period / g;
            if q <= 16 {
                return (p, q as i32);
            }
        }
    }
    let (p, q) = best_rational(winding, 16);
    (p, q as i32)
}

/// Detects smallest period `1..=max_period` from a settled orbit tail.
/// Returns `0` when chaotic or aperiodic within `max_period`.
pub fn detect_period(tail: &[f64], max_period: usize, tol: f64) -> u32 {
    let n = tail.len();
    if n < 2 {
        return 0;
    }
    let cap = max_period.min(n / 2);
    for p in 1..=cap {
        let check_len = (n - p).min(24.max(p));
        let start = n - p - check_len;
        let mut ok = true;
        for i in start..(n - p) {
            if circle_dist(tail[i], tail[i + p]) > tol {
                ok = false;
                break;
            }
        }
        if ok {
            return p as u32;
        }
    }
    0
}

#[derive(Clone, Debug)]
struct IcSummary {
    lyap: f64,
    winding: f64,
    period: u32,
    chaotic: bool,
    tail: [f64; 64],
}

fn is_bistable(results: &[IcSummary]) -> bool {
    if results.len() < 2 {
        return false;
    }
    let first = &results[0];
    for other in &results[1..] {
        if first.chaotic != other.chaotic {
            return true;
        }
        if (first.winding - other.winding).abs() > 2e-3 {
            return true;
        }
        if !first.chaotic && !other.chaotic {
            if first.period != other.period {
                return true;
            }
            if first.period > 0 {
                let p = (first.period as usize).min(64);
                let probe_pt = other.tail[63];
                let slice_a = &first.tail[(64 - p)..64];
                if !slice_a.iter().any(|&a| circle_dist(a, probe_pt) < 2.5e-3) {
                    return true;
                }
            }
        }
    }
    false
}

/// Select the representative IC for column telemetry.
/// If any IC is chaotic, pick the one with highest Lyapunov; otherwise pick the
/// first periodic IC (or lowest-index IC if all quasiperiodic).
fn pick_primary_ic(results: &[IcSummary]) -> &IcSummary {
    let mut best = &results[0];
    for r in &results[1..] {
        if r.chaotic && (!best.chaotic || r.lyap > best.lyap) {
            best = r;
        } else if !best.chaotic && !r.chaotic && best.period == 0 && r.period > 0 {
            best = r;
        }
    }
    best
}

#[inline]
fn lerp_u8(a: f64, b: f64, t: f64) -> f64 {
    a + (b - a) * t
}

/// HDR ember-crimson caustic palette matching `docs/reference_tapestry.jpg`:
/// `[17,16,14] -> [43,17,12] -> [174,70,59] -> [232,102,82] -> [255,158,132]`.
const CRIMSON_STOPS: [(f64, [f64; 3]); 5] = [
    (0.00, [17.0, 16.0, 14.0]),
    (0.14, [43.0, 17.0, 12.0]),
    (0.54, [174.0, 70.0, 59.0]),
    (0.84, [232.0, 102.0, 82.0]),
    (1.00, [255.0, 158.0, 132.0]),
];

#[inline]
fn sample_crimson_ramp(t: f64) -> [f64; 3] {
    let tc = t.clamp(0.0, 1.0);
    for w in CRIMSON_STOPS.windows(2) {
        let (t0, c0) = w[0];
        let (t1, c1) = w[1];
        if tc <= t1 {
            let u = ((tc - t0) / (t1 - t0)).clamp(0.0, 1.0);
            return [
                lerp_u8(c0[0], c1[0], u),
                lerp_u8(c0[1], c1[1], u),
                lerp_u8(c0[2], c1[2], u),
            ];
        }
    }
    CRIMSON_STOPS[CRIMSON_STOPS.len() - 1].1
}

const CRIMSON_BINS_PER_UNIT: usize = 1024;
const CRIMSON_BIN_LIMIT: usize = 10;
/// Bin entry for densities whose colour must come from the continuous ramp.
/// Cached entries are opaque, so they are never zero.
const UNCACHED_CRIMSON: u32 = 0;
/// A bin is cached only if both ends lie this close to the same integer.
/// It sits just under 0.5 so that floating-point error in `ln`/`powf` and in
/// the density-to-bin index cannot push a pixel across a rounding boundary.
const CRIMSON_ROUNDING_MARGIN: f64 = 0.499_999_999;

#[inline]
fn tapestry_crimson_position(relative_density: f64) -> f64 {
    let position = (1.0 + relative_density * 1.35).ln() / 14.0_f64.ln();
    position.clamp(0.0, 1.0).powf(1.18)
}

/// Packed RGBA for ramp positions `lo..=hi` if all of them round to one colour.
fn crimson_bin_pixel(lo_position: f64, hi_position: f64) -> u32 {
    // The ramp is linear between stops and the position rises with density, so
    // in a bin with no stop strictly inside it, every channel is monotonic and
    // the two ends bound every colour in between.
    if CRIMSON_STOPS
        .iter()
        .any(|&(t, _)| lo_position < t && t < hi_position)
    {
        return UNCACHED_CRIMSON;
    }
    let lo = sample_crimson_ramp(lo_position);
    let hi = sample_crimson_ramp(hi_position);
    let rounded = lo.map(f64::round);
    let same_pixel = (0..3).all(|channel| {
        (lo[channel] - rounded[channel]).abs() < CRIMSON_ROUNDING_MARGIN
            && (hi[channel] - rounded[channel]).abs() < CRIMSON_ROUNDING_MARGIN
    });
    if !same_pixel {
        return UNCACHED_CRIMSON;
    }
    let [r, g, b] = rounded.map(|channel| channel as u8);
    u32::from_le_bytes([r, g, b, 255])
}

fn tapestry_crimson_bins() -> &'static [u32] {
    static BINS: OnceLock<Box<[u32]>> = OnceLock::new();
    BINS.get_or_init(|| {
        let count = CRIMSON_BINS_PER_UNIT * CRIMSON_BIN_LIMIT;
        let edge = |i: usize| tapestry_crimson_position(i as f64 / CRIMSON_BINS_PER_UNIT as f64);
        // The extra last entry covers every density from the limit up, whose
        // ramp positions run from `edge(count)` to the clamp at 1.0.
        (0..=count)
            .map(|i| crimson_bin_pixel(edge(i), if i < count { edge(i + 1) } else { 1.0 }))
            .collect()
    })
}

#[inline]
fn tapestry_crimson_pixel(relative_density: f64, bins: &[u32]) -> u32 {
    if relative_density >= 0.0 {
        let bin = (relative_density * CRIMSON_BINS_PER_UNIT as f64) as usize;
        bins[bin.min(bins.len() - 1)]
    } else {
        UNCACHED_CRIMSON // Negative or NaN.
    }
}

/// Configuration for a 1D-sweep Tapestry Slice (`Ω × θ`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TapestryConfig {
    pub k: f64,
    pub a2: f64,
    pub om_min: f64,
    pub om_max: f64,
    pub th_min: f64,
    pub th_max: f64,
    pub width: usize,
    pub height: usize,
    pub n_trans: usize,
    pub n_plot: usize,
}

impl Default for TapestryConfig {
    fn default() -> Self {
        Self {
            k: 1.3000,
            a2: 0.0,
            om_min: 0.08781,
            om_max: 0.94264,
            th_min: 0.0,
            th_max: 1.0,
            width: 1024,
            height: 451,
            n_trans: 1500,
            n_plot: 3000,
        }
    }
}

const MAX_ORBIT_PERIOD: usize = 32;

fn settle_orbit(mut theta: f64, omega: f64, k: f64, a2: f64, mut remaining: usize) -> (f64, usize) {
    while remaining > 0 {
        let anchor = theta.to_bits();
        let probe_len = remaining.min(MAX_ORBIT_PERIOD);
        for period in 1..=probe_len {
            theta = step(theta, omega, k, a2);
            if theta.to_bits() == anchor && theta.is_finite() {
                // A bit-identical return makes every successive finite orbit
                // state repeat. Jump whole cycles without changing the state.
                for _ in 0..remaining % period {
                    theta = step(theta, omega, k, a2);
                }
                return (theta, period);
            }
        }
        remaining -= probe_len;
    }
    (theta, 0)
}

#[derive(Clone, Copy, Default)]
struct OrbitSample {
    theta: f64,
    log_slope: f64,
    delta: f64,
}

#[inline]
fn orbit_sample(theta: f64, omega: f64, k: f64, a2: f64) -> OrbitSample {
    let log_slope = deriv(theta, k, a2).abs().max(1e-12).ln();
    let delta = step_delta(theta, omega, k, a2);
    OrbitSample {
        theta: wrap_phase(theta + delta),
        log_slope,
        delta,
    }
}

fn sample_exact_cycle<const TAIL: usize>(
    mut theta: f64,
    omega: f64,
    k: f64,
    a2: f64,
    period: usize,
    n_plot: usize,
) -> (f64, f64, [f64; TAIL]) {
    let mut samples = [OrbitSample::default(); MAX_ORBIT_PERIOD];
    let cycle = &mut samples[..period];
    for sample in &mut *cycle {
        *sample = orbit_sample(theta, omega, k, a2);
        theta = sample.theta;
    }

    // Replay the same sequential additions for byte-identical telemetry.
    let mut lyap_sum = 0.0;
    let mut delta_sum = 0.0;
    for _ in 0..n_plot / period {
        for sample in &*cycle {
            lyap_sum += sample.log_slope;
            delta_sum += sample.delta;
        }
    }
    for sample in &cycle[..n_plot % period] {
        lyap_sum += sample.log_slope;
        delta_sum += sample.delta;
    }

    let mut tail = [0.0; TAIL];
    let tail_start = n_plot - TAIL;
    for (i, theta) in tail.iter_mut().enumerate() {
        *theta = cycle[(tail_start + i) % period].theta;
    }
    (lyap_sum / n_plot as f64, delta_sum / n_plot as f64, tail)
}

#[inline]
fn sample_orbit<const TAIL: usize>(
    mut theta: f64,
    omega: f64,
    k: f64,
    a2: f64,
    exact_period: usize,
    n_plot: usize,
) -> (f64, f64, [f64; TAIL]) {
    if exact_period > 0 {
        return sample_exact_cycle(theta, omega, k, a2, exact_period, n_plot);
    }

    let mut lyap_sum = 0.0;
    let mut delta_sum = 0.0;
    let mut tail = [0.0; TAIL];
    let tail_start = n_plot - TAIL;
    for t in 0..n_plot {
        let sample = orbit_sample(theta, omega, k, a2);
        lyap_sum += sample.log_slope;
        delta_sum += sample.delta;
        theta = sample.theta;
        if t >= tail_start {
            tail[t - tail_start] = theta;
        }
    }
    (lyap_sum / n_plot as f64, delta_sum / n_plot as f64, tail)
}

fn summarize_tapestry_cycle(
    theta: f64,
    omega: f64,
    k: f64,
    a2: f64,
    period: usize,
    n_plot: usize,
) -> Option<IcSummary> {
    if period == 0 {
        return None;
    }

    let (lyap, winding, tail) = sample_exact_cycle(theta, omega, k, a2, period, n_plot);
    if lyap > CHAOS_LYAP_THRESHOLD {
        // An unstable exact cycle can still be classified as chaotic and need
        // the original density histogram, so use the regular sampling loop.
        return None;
    }

    Some(IcSummary {
        lyap,
        winding,
        period: detect_period(&tail, MAX_ORBIT_PERIOD, 2e-5),
        chaotic: false,
        tail,
    })
}

// The same one-pixel stroke is used when sampling a branch in either direction.
const IVORY_RADIUS: f64 = 1.35;

fn ivory_coverage(distance: f64) -> f64 {
    0.5 + 0.5 * (std::f64::consts::PI * distance / IVORY_RADIUS).cos()
}

fn mark_cycle(column: &mut [f64], cycle: &[f64], cfg: &TapestryConfig, y_scale: f64, weight: f64) {
    for &phase in cycle {
        if !(cfg.th_min..=cfg.th_max).contains(&phase) {
            continue;
        }
        let row = (cfg.th_max - phase) * y_scale;
        let center = (row.round() as usize).min(column.len() - 1);
        let first = center.saturating_sub(1);
        let last = (center + 1).min(column.len() - 1);
        for (offset, pixel) in column[first..=last].iter_mut().enumerate() {
            let distance = (row - (first + offset) as f64).abs();
            if distance < IVORY_RADIUS {
                *pixel = pixel.max(weight * ivory_coverage(distance));
            }
        }
    }
}

// Along a period-p branch the sensitivities obey s_next = 1 + f'(phase) * s.
// Closing the cycle gives its slope with respect to pace at every visited phase.
fn max_cycle_slope(cycle: &[f64], k: f64, a2: f64) -> f64 {
    let mut slopes = [0.0; MAX_ORBIT_PERIOD];
    let slopes = &mut slopes[..cycle.len()];
    let mut gain = 1.0;
    let mut shift = 0.0;
    for (&phase, slope) in cycle.iter().zip(slopes.iter_mut()) {
        *slope = deriv(phase, k, a2);
        gain *= *slope;
        shift = 1.0 + *slope * shift;
    }
    if gain.abs() >= 1.0 {
        return 0.0;
    }
    let mut sensitivity = shift / (1.0 - gain);
    let mut max = sensitivity.abs();
    for &slope in slopes.iter() {
        sensitivity = 1.0 + slope * sensitivity;
        max = max.max(sensitivity.abs());
    }
    max
}

// Continue the observed cycle at a pace inside the pixel. Newton's method
// solves F^p(phase) = phase (mod 1); a fold or failed solve adds no stroke.
fn sample_locked_subpixel(
    cfg: &TapestryConfig,
    mut start: f64,
    omega: f64,
    period: usize,
    column: &mut [f64],
    y_scale: f64,
    weight: f64,
) {
    let mut points = [0.0; MAX_ORBIT_PERIOD];
    let cycle = &mut points[..period];
    let tolerance = 1e-10_f64.min(0.01 / y_scale.abs());
    for _ in 0..6 {
        let mut phase = start;
        let mut gain = 1.0;
        for pt in cycle.iter_mut() {
            *pt = phase;
            gain *= deriv(phase, cfg.k, cfg.a2);
            phase = step(phase, omega, cfg.k, cfg.a2);
        }
        let delta = phase - start;
        let residual = delta - delta.round();
        if residual.abs() <= tolerance {
            if gain.abs() < 1.0 {
                mark_cycle(column, cycle, cfg, y_scale, weight);
            }
            return;
        }
        let correction = residual / (1.0 - gain);
        if !correction.is_finite() || correction.abs() > 0.5 / period as f64 {
            return;
        }
        start = wrap_phase(start + correction);
    }
}

/// Tapestry slice state supporting synchronous and chunked column rendering.
pub struct TapestryState {
    pub config: TapestryConfig,
    pub next_col: usize,
    pub rgba: Vec<u8>,
    pub lyap: Vec<f32>,
    pub winding: Vec<f32>,
    pub winding_num: Vec<i32>,
    pub winding_den: Vec<i32>,
    pub period: Vec<i32>,
    pub bistable: Vec<u8>,
    full_width: usize,
    omega_per_pixel: f64,
    start_col: usize,
    ics: Vec<f64>,
    ic_hist: Vec<f64>,
    chaos_col: Vec<f64>,
    per_col: Vec<f64>,
    steep_fixed_rows: Vec<(usize, f64)>,
    qp_col: Vec<f64>,
}

impl Default for TapestryState {
    fn default() -> Self {
        Self::new()
    }
}

impl TapestryState {
    pub fn new() -> Self {
        Self {
            config: TapestryConfig::default(),
            next_col: 0,
            rgba: Vec::new(),
            lyap: Vec::new(),
            winding: Vec::new(),
            winding_num: Vec::new(),
            winding_den: Vec::new(),
            period: Vec::new(),
            bistable: Vec::new(),
            full_width: 0,
            omega_per_pixel: 0.0,
            start_col: 0,
            ics: Vec::new(),
            ic_hist: Vec::new(),
            chaos_col: Vec::new(),
            per_col: Vec::new(),
            steep_fixed_rows: Vec::new(),
            qp_col: Vec::new(),
        }
    }

    /// Initialize buffers and start a new chunked tapestry render.
    pub fn begin_tapestry(&mut self, cfg: TapestryConfig) {
        self.begin_tapestry_strip(cfg, 0, cfg.width.max(1));
    }

    /// Render a half-open range of columns on the full configuration's Ω grid.
    /// Buffer dimensions, telemetry, and progress are all strip-local.
    pub fn begin_tapestry_strip(&mut self, cfg: TapestryConfig, start_col: usize, end_col: usize) {
        let full_width = cfg.width.max(1);
        let start_col = start_col.min(full_width);
        let width = end_col.min(full_width).saturating_sub(start_col);
        let height = cfg.height.max(1);
        let n_plot = cfg.n_plot.max(64);
        let mut clean = cfg;
        clean.width = width;
        clean.height = height;
        clean.n_plot = n_plot;
        if (clean.th_max - clean.th_min).abs() < 1e-12 {
            clean.th_min = 0.0;
            clean.th_max = 1.0;
        }
        self.config = clean;
        self.full_width = full_width;
        self.omega_per_pixel = if full_width > 1 {
            (cfg.om_max - cfg.om_min) / (full_width - 1) as f64
        } else {
            0.0
        };
        self.start_col = start_col;
        self.next_col = 0;

        let px_bytes = width * height * 4;
        self.rgba.resize(px_bytes, 0);
        for chunk in self.rgba.chunks_exact_mut(4) {
            chunk[0] = BG_RGB[0];
            chunk[1] = BG_RGB[1];
            chunk[2] = BG_RGB[2];
            chunk[3] = 255;
        }

        self.lyap.clear();
        self.lyap.resize(width, 0.0);
        self.winding.clear();
        self.winding.resize(width, 0.0);
        self.winding_num.clear();
        self.winding_num.resize(width, 0);
        self.winding_den.clear();
        self.winding_den.resize(width, 1);
        self.period.clear();
        self.period.resize(width, 0);
        self.bistable.clear();
        self.bistable.resize(width, 0);

        self.steep_fixed_rows.clear();
        if self.omega_per_pixel != 0.0 && height > 1 {
            let d_phase = (clean.th_max - clean.th_min) / (height - 1) as f64;
            for y in 0..height {
                let phase = clean.th_max - y as f64 * d_phase;
                let slope = deriv(phase, clean.k, clean.a2);
                // For a fixed point, Ω = m - step_delta(θ, 0). Scan its steep
                // portions by phase so even a fold inside a pixel ends accurately.
                if (0.0..=1.0).contains(&phase)
                    && slope.abs() < 1.0
                    && ((1.0 - slope) * d_phase).abs() <= self.omega_per_pixel.abs()
                {
                    self.steep_fixed_rows
                        .push((y, -step_delta(phase, 0.0, clean.k, clean.a2)));
                }
            }
        }

        self.ics = critical_points(clean.k, clean.a2);
        self.ic_hist.resize(height, 0.0);
        self.chaos_col.resize(height, 0.0);
        self.per_col.resize(height, 0.0);
        self.qp_col.resize(height, 0.0);
    }

    /// Render up to `max_cols` columns and return the number of remaining columns.
    pub fn step_tapestry(&mut self, max_cols: usize) -> usize {
        let width = self.config.width;
        if self.next_col >= width {
            return 0;
        }
        let end_col = (self.next_col.saturating_add(max_cols)).min(width);
        for x in self.next_col..end_col {
            self.render_column(x);
        }
        self.next_col = end_col;
        width - self.next_col
    }

    /// Render the full tapestry synchronously (guaranteed byte-identical to chunked stepping).
    pub fn compute_tapestry(&mut self, cfg: TapestryConfig) {
        self.begin_tapestry(cfg);
        self.step_tapestry(self.config.width);
    }

    fn render_column(&mut self, x: usize) {
        let cfg = self.config;
        let width = cfg.width;
        let height = cfg.height;
        let global_col = self.start_col + x;
        let omega = if self.full_width > 1 {
            cfg.om_min
                + ((global_col as f64) / ((self.full_width - 1) as f64)) * (cfg.om_max - cfg.om_min)
        } else {
            0.5 * (cfg.om_min + cfg.om_max)
        };
        let th_min = cfg.th_min;
        let th_max = cfg.th_max;
        let th_span = th_max - th_min;
        let y_scale = ((height.saturating_sub(1)) as f64) / th_span;
        let k = cfg.k;
        let a2 = cfg.a2;
        let n_trans = cfg.n_trans;
        let n_plot = cfg.n_plot;

        self.chaos_col.fill(0.0);
        self.per_col.fill(0.0);
        self.qp_col.fill(0.0);

        for &(row, offset) in &self.steep_fixed_rows {
            let turns = omega - offset;
            let distance = (turns - turns.round()).abs() / self.omega_per_pixel.abs();
            if distance < IVORY_RADIUS {
                self.per_col[row] = ivory_coverage(distance);
            }
        }

        let mut chaotic_ic_count: usize = 0;
        let mut qp_ic_count: usize = 0;
        let mut summaries: Vec<IcSummary> = Vec::with_capacity(self.ics.len());

        for ic_idx in 0..self.ics.len() {
            let (th, exact_period) = settle_orbit(self.ics[ic_idx], omega, k, a2, n_trans);
            let summary = summarize_tapestry_cycle(th, omega, k, a2, exact_period, n_plot)
                .unwrap_or_else(|| self.sample_orbit_histogram(th, omega, y_scale));

            if summary.chaotic {
                chaotic_ic_count += 1;
                for y in 0..height {
                    self.chaos_col[y] += self.ic_hist[y];
                }
            } else if summary.period > 0 {
                let period = summary.period as usize;
                let cycle = &summary.tail[summary.tail.len() - period..];
                self.paint_periodic_cycle(cycle, global_col, omega, y_scale);
            } else {
                // Quasiperiodic coasting or high-period Cantor edge.
                qp_ic_count += 1;
                for y in 0..height {
                    self.qp_col[y] += self.ic_hist[y];
                }
            }

            summaries.push(summary);
        }

        let bistable = is_bistable(&summaries);
        let primary = pick_primary_ic(&summaries);
        let (wnum, wden) = winding_rational(primary.winding, primary.period);

        self.lyap[x] = primary.lyap as f32;
        self.winding[x] = primary.winding as f32;
        self.winding_num[x] = wnum;
        self.winding_den[x] = wden;
        self.period[x] = primary.period as i32;
        self.bistable[x] = u8::from(bistable);

        // Column-local HDR density scales (invariant to n_plot and chunking!).
        let chaos_expected = if chaotic_ic_count > 0 {
            ((n_plot * chaotic_ic_count) as f64 * th_span.abs().max(0.08) / (height as f64))
                .max(0.5)
        } else {
            1.0
        };
        let qp_expected = if qp_ic_count > 0 {
            ((n_plot * qp_ic_count) as f64 * th_span.abs().max(0.08) / (height as f64)).max(0.5)
        } else {
            1.0
        };
        let qp_log_denom = (1.0 + 8.0_f64).ln();
        let crimson_bins = tapestry_crimson_bins();

        for y in 0..height {
            let chaos = self.chaos_col[y];
            let qp = self.qp_col[y];
            let periodic = self.per_col[y];
            if chaos == 0.0 && qp == 0.0 && periodic == 0.0 {
                // begin_tapestry_strip already filled this pixel with BG_RGB.
                continue;
            }
            let off = (y * width + x) * 4;
            let mut rgb = [BG_RGB[0] as f64, BG_RGB[1] as f64, BG_RGB[2] as f64];

            if chaos > 0.0 {
                let rel = chaos / chaos_expected;
                if qp == 0.0 && periodic == 0.0 {
                    let pixel = tapestry_crimson_pixel(rel, crimson_bins);
                    if pixel != UNCACHED_CRIMSON {
                        self.rgba[off..off + 4].copy_from_slice(&pixel.to_le_bytes());
                        continue;
                    }
                }
                rgb = sample_crimson_ramp(tapestry_crimson_position(rel));
            }

            // Combine crisp locked periodic coverage + soft quasiperiodic/Cantor ivory mist.
            let mut ivory_alpha = periodic;
            if qp > 0.0 {
                let rel = qp / qp_expected;
                let qa = ((1.0 + rel * 1.2).ln() / qp_log_denom).clamp(0.0, 1.0) * 0.55;
                if qa > ivory_alpha {
                    ivory_alpha = qa;
                }
            }

            if ivory_alpha > 0.0 {
                let a = ivory_alpha.clamp(0.0, 1.0);
                // Ivory-silver ramp from #aca9a4 (172, 169, 164) to #ece8e2 (236, 232, 226).
                let iv_r = 172.0 + 64.0 * a;
                let iv_g = 169.0 + 63.0 * a;
                let iv_b = 164.0 + 62.0 * a;
                rgb[0] = rgb[0] * (1.0 - a) + iv_r * a;
                rgb[1] = rgb[1] * (1.0 - a) + iv_g * a;
                rgb[2] = rgb[2] * (1.0 - a) + iv_b * a;
            }

            let off = (y * width + x) * 4;
            self.rgba[off] = rgb[0].round().clamp(0.0, 255.0) as u8;
            self.rgba[off + 1] = rgb[1].round().clamp(0.0, 255.0) as u8;
            self.rgba[off + 2] = rgb[2].round().clamp(0.0, 255.0) as u8;
        }
    }

    fn paint_periodic_cycle(&mut self, cycle: &[f64], global_col: usize, omega: f64, y_scale: f64) {
        let cfg = &self.config;
        mark_cycle(&mut self.per_col, cycle, cfg, y_scale, 1.0);
        if cycle.len() == 1 {
            return; // Steep fixed points are already rasterized by phase.
        }
        let span = max_cycle_slope(cycle, cfg.k, cfg.a2) * (self.omega_per_pixel * y_scale).abs();
        if span <= 1.0 {
            return;
        }
        // Aim for one row between samples, with bounded work during drags.
        let per_side = (0.5 * span).ceil().min(8.0) as i32;
        let left = if global_col == 0 { 0 } else { -per_side };
        let right = if global_col + 1 == self.full_width {
            0
        } else {
            per_side
        };
        for i in left..=right {
            if i == 0 {
                continue;
            }
            let offset = 0.5 * f64::from(i) / f64::from(per_side);
            // An off-center sample represents only its half of the pixel.
            sample_locked_subpixel(
                cfg,
                cycle[0],
                omega + offset * self.omega_per_pixel,
                cycle.len(),
                &mut self.per_col,
                y_scale,
                0.5 * ivory_coverage(offset),
            );
        }
    }

    fn sample_orbit_histogram(&mut self, mut theta: f64, omega: f64, y_scale: f64) -> IcSummary {
        let TapestryConfig {
            k,
            a2,
            height,
            th_min,
            th_max,
            n_plot,
            ..
        } = self.config;
        self.ic_hist.fill(0.0);
        let mut lyap_sum = 0.0;
        let mut delta_sum = 0.0;
        let mut tail = [0.0; 64];
        let tail_start = n_plot - tail.len();

        for t in 0..n_plot {
            let sample = orbit_sample(theta, omega, k, a2);
            lyap_sum += sample.log_slope;
            delta_sum += sample.delta;
            theta = sample.theta;

            if t >= tail_start {
                tail[t - tail_start] = theta;
            }

            if theta >= th_min && theta <= th_max {
                let yf = (th_max - theta) * y_scale;
                let y0 = (yf as usize).min(height - 1);
                let frac = (yf - (y0 as f64)).clamp(0.0, 1.0);
                let y1 = (y0 + 1).min(height - 1);
                self.ic_hist[y0] += 1.0 - frac;
                self.ic_hist[y1] += frac;
            }
        }

        let lyap = lyap_sum / n_plot as f64;
        let chaotic = lyap > CHAOS_LYAP_THRESHOLD;
        let period = if chaotic {
            0
        } else {
            detect_period(&tail, MAX_ORBIT_PERIOD, 2e-5)
        };
        IcSummary {
            lyap,
            winding: delta_sum / n_plot as f64,
            period,
            chaotic,
            tail,
        }
    }
}

/// Configuration for the 2D Universe Atlas (`Ω ∈ [0, 1] × K ∈ [k_min, k_max]`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct AtlasConfig {
    pub a2: f64,
    pub width: usize,
    pub height: usize,
    pub k_min: f64,
    pub k_max: f64,
}

impl Default for AtlasConfig {
    fn default() -> Self {
        Self {
            a2: 0.0,
            width: 320,
            height: 220,
            k_min: 0.0,
            k_max: 3.2,
        }
    }
}

/// 2D Arnold-Tongues Universe Atlas supporting chunked row rendering.
pub struct AtlasState {
    pub config: AtlasConfig,
    pub next_row: usize,
    pub rgba: Vec<u8>,
    pub lyap: Vec<f32>,
    pub winding_den: Vec<i32>,
    pub period: Vec<i32>,
    full_height: usize,
    start_row: usize,
}

impl Default for AtlasState {
    fn default() -> Self {
        Self::new()
    }
}

impl AtlasState {
    pub fn new() -> Self {
        Self {
            config: AtlasConfig::default(),
            next_row: 0,
            rgba: Vec::new(),
            lyap: Vec::new(),
            winding_den: Vec::new(),
            period: Vec::new(),
            full_height: 0,
            start_row: 0,
        }
    }

    pub fn begin_atlas(&mut self, a2: f64, width: usize, height: usize, k_min: f64, k_max: f64) {
        let config = AtlasConfig {
            a2,
            width,
            height,
            k_min,
            k_max,
        };
        self.begin_atlas_strip(config, 0, height.max(1));
    }

    /// Render a half-open range of rows on the full configuration's K grid.
    /// Buffer height, telemetry length, and row progress are strip-local.
    pub fn begin_atlas_strip(&mut self, mut config: AtlasConfig, start_row: usize, end_row: usize) {
        let full_height = config.height.max(1);
        let start_row = start_row.min(full_height);
        config.height = end_row.min(full_height).saturating_sub(start_row);
        config.width = config.width.max(1);
        if (config.k_max - config.k_min).abs() < 1e-12 {
            config.k_min = 0.0;
            config.k_max = 3.2;
        }
        self.config = config;
        self.full_height = full_height;
        self.start_row = start_row;
        self.next_row = 0;

        let cells = config.width * config.height;
        self.rgba.resize(cells * 4, 0);
        for chunk in self.rgba.chunks_exact_mut(4) {
            chunk[0] = BG_RGB[0];
            chunk[1] = BG_RGB[1];
            chunk[2] = BG_RGB[2];
            chunk[3] = 255;
        }
        self.lyap.clear();
        self.lyap.resize(cells, 0.0);
        self.winding_den.clear();
        self.winding_den.resize(cells, 0);
        self.period.clear();
        self.period.resize(cells, 0);
    }

    /// Render up to `max_rows` rows and return remaining row count.
    pub fn step_atlas(&mut self, max_rows: usize) -> usize {
        let height = self.config.height;
        if self.next_row >= height {
            return 0;
        }
        let end_row = (self.next_row.saturating_add(max_rows)).min(height);
        for y in self.next_row..end_row {
            self.render_row(y);
        }
        self.next_row = end_row;
        height - self.next_row
    }

    /// Render the full 2D Atlas synchronously (byte-identical to chunked stepping).
    pub fn compute_atlas(&mut self, a2: f64, width: usize, height: usize, k_min: f64, k_max: f64) {
        self.begin_atlas(a2, width, height, k_min, k_max);
        self.step_atlas(self.config.height);
    }

    fn render_row(&mut self, y: usize) {
        let cfg = self.config;
        let w = cfg.width;
        let h = self.full_height;
        let global_row = self.start_row + y;
        let k = if h > 1 {
            cfg.k_max - ((global_row as f64) / ((h - 1) as f64)) * (cfg.k_max - cfg.k_min)
        } else {
            0.5 * (cfg.k_min + cfg.k_max)
        };
        let a2 = cfg.a2;

        // Below K=1 with a2=0, map is monotonic -> 1 IC suffices for exact rotation number & stability.
        let ics: Vec<f64> = if a2.abs() < 1e-12 && k.abs() <= 1.0 {
            vec![0.15]
        } else {
            critical_points(k, a2)
        };

        // Check subtle gold hairline proximity at K = 1.0.
        let gold_blend = if cfg.k_min <= 1.0 && 1.0 <= cfg.k_max && h > 1 {
            let y_crit = (cfg.k_max - 1.0) / (cfg.k_max - cfg.k_min) * ((h - 1) as f64);
            let dy = (global_row as f64 - y_crit).abs();
            if dy < 0.85 {
                0.48 * (1.0 - dy / 0.85)
            } else {
                0.0
            }
        } else {
            0.0
        };

        const N_TRANS: usize = 180;
        const N_PLOT: usize = 160;
        const ATLAS_CHAOS_THRESH: f64 = 0.004;

        for x in 0..w {
            let omega = if w > 1 {
                (x as f64) / ((w - 1) as f64)
            } else {
                0.5
            };

            let mut best_lyap = f64::NEG_INFINITY;
            let mut best_winding = omega;
            let mut best_period: u32 = 0;
            let mut any_chaos = false;

            for &ic in &ics {
                let (theta, exact_period) = settle_orbit(ic, omega, k, a2, N_TRANS);
                let (lyap_i, winding_i, tail) =
                    sample_orbit::<48>(theta, omega, k, a2, exact_period, N_PLOT);
                let chaotic_i = lyap_i > ATLAS_CHAOS_THRESH;

                if chaotic_i {
                    if !any_chaos || lyap_i > best_lyap {
                        any_chaos = true;
                        best_lyap = lyap_i;
                        best_winding = winding_i;
                        best_period = 0;
                    }
                } else if !any_chaos {
                    let p_i = detect_period(&tail, 24, 5e-4);
                    if best_lyap == f64::NEG_INFINITY || (best_period == 0 && p_i > 0) {
                        best_lyap = lyap_i;
                        best_winding = winding_i;
                        best_period = p_i;
                    }
                }
            }

            let (_wnum, wden) = winding_rational(best_winding, best_period);
            let cell = y * w + x;
            self.lyap[cell] = best_lyap as f32;
            self.winding_den[cell] = wden;
            self.period[cell] = best_period as i32;

            let mut rgb = if any_chaos {
                // Glowing crimson chaotic sea scaled by λ.
                let t = (best_lyap / 0.72).clamp(0.0, 1.0).powf(0.58);
                sample_crimson_ramp(0.18 + 0.82 * t)
            } else if best_period > 0 {
                // Cool ivory / slate-blue Arnold tongues shaded by denominator q
                // so 0/1, 1/2, 1/3, 2/3, 1/4, 3/4, 1/5 pop unmistakably.
                let base: [f64; 3] = match wden {
                    1 => [228.0, 224.0, 218.0], // 0/1, 1/1 luminous ivory
                    2 => [196.0, 208.0, 222.0], // 1/2 bright silver-ice
                    3 => [150.0, 176.0, 206.0], // 1/3, 2/3 clear slate-sky
                    4 => [114.0, 146.0, 186.0], // 1/4, 3/4 steel-blue
                    5 => [88.0, 120.0, 164.0],  // 1/5..4/5 slate-indigo
                    6 => [72.0, 102.0, 144.0],
                    _ => {
                        let f = ((wden.min(16) - 6) as f64) / 10.0;
                        [
                            lerp_u8(68.0, 44.0, f),
                            lerp_u8(94.0, 62.0, f),
                            lerp_u8(132.0, 92.0, f),
                        ]
                    }
                };
                // Subtle shimmer along superstable tongue spines.
                let spine = ((-best_lyap).clamp(0.0, 2.2) / 2.2) * 0.14;
                let mut c = [
                    (base[0] * (1.0 + spine)).min(246.0),
                    (base[1] * (1.0 + spine)).min(244.0),
                    (base[2] * (1.0 + spine)).min(244.0),
                ];
                // Period-doubled cap inside a tongue gets a subtle warm-pearl accent.
                if best_period as i32 > wden {
                    c[0] = lerp_u8(c[0], 232.0, 0.24);
                    c[1] = lerp_u8(c[1], 186.0, 0.24);
                    c[2] = lerp_u8(c[2], 140.0, 0.24);
                }
                c
            } else {
                // Quasiperiodic sea between tongues: deep obsidian-slate.
                [21.0, 22.0, 26.0]
            };

            if gold_blend > 0.0 {
                rgb[0] = lerp_u8(rgb[0], 224.0, gold_blend);
                rgb[1] = lerp_u8(rgb[1], 188.0, gold_blend);
                rgb[2] = lerp_u8(rgb[2], 104.0, gold_blend);
            }

            let off = cell * 4;
            self.rgba[off] = rgb[0].round().clamp(0.0, 255.0) as u8;
            self.rgba[off + 1] = rgb[1].round().clamp(0.0, 255.0) as u8;
            self.rgba[off + 2] = rgb[2].round().clamp(0.0, 255.0) as u8;
            self.rgba[off + 3] = 255;
        }
    }
}

/// Complete live telemetry for a single probed column `(omega, k, a2)`.
#[derive(Clone, Debug)]
pub struct ProbeResult {
    pub omega: f64,
    pub k: f64,
    pub a2: f64,
    pub lyapunov: f64,
    pub winding: f64,
    pub winding_num: i32,
    pub winding_den: i32,
    pub period: i32,
    pub min_slope: f64,
    pub has_fold: bool,
    pub near_cliff: bool,
    pub bistable: bool,
    pub orbit_points: Vec<f32>,
    /// Flattened `256 * 3` samples `[θ_0, f(θ_0), f'(θ_0), ...]`.
    pub return_curve: Vec<f32>,
}

impl Default for ProbeResult {
    fn default() -> Self {
        probe_column(0.5, 1.30, 0.0)
    }
}

fn quick_is_chaotic(omega: f64, k: f64, a2: f64, ics: &[f64]) -> bool {
    const N_TRANS: usize = 600;
    const N_PLOT: usize = 600;
    for &ic in ics {
        let (theta, exact_period) = settle_orbit(ic, omega, k, a2, N_TRANS);
        let (lyap, _, _) = sample_orbit::<0>(theta, omega, k, a2, exact_period, N_PLOT);
        if lyap > CHAOS_LYAP_THRESHOLD {
            return true;
        }
    }
    false
}

/// Evaluate settled dynamics, cliff proximity, bistability, orbit samples,
/// and 256-point return map `(θ, f(θ), f'(θ))` for a single column `(omega, k, a2)`.
pub fn probe_column(omega: f64, k: f64, a2: f64) -> ProbeResult {
    let ics = critical_points(k, a2);
    let min_slope = min_derivative(k, a2);
    let has_fold = min_slope < 0.0;

    const N_TRANS: usize = 2000;
    const N_PLOT: usize = 2000;

    let mut summaries: Vec<IcSummary> = Vec::with_capacity(ics.len());
    let mut orbit_buffers: Vec<Vec<f32>> = Vec::with_capacity(ics.len());

    for &ic in &ics {
        let (theta, exact_period) = settle_orbit(ic, omega, k, a2, N_TRANS);
        let (lyap_i, winding_i, orbit) =
            sample_orbit::<PROBE_ORBIT_SAMPLES>(theta, omega, k, a2, exact_period, N_PLOT);
        let tail: [f64; 64] = orbit[(PROBE_ORBIT_SAMPLES - 64)..].try_into().unwrap();
        let chaotic_i = lyap_i > CHAOS_LYAP_THRESHOLD;
        let period_i = if chaotic_i {
            0
        } else {
            detect_period(&tail, MAX_ORBIT_PERIOD, 2e-5)
        };

        summaries.push(IcSummary {
            lyap: lyap_i,
            winding: winding_i,
            period: period_i,
            chaotic: chaotic_i,
            tail,
        });
        orbit_buffers.push(orbit.into_iter().map(|theta| theta as f32).collect());
    }

    let bistable = is_bistable(&summaries);
    let primary_idx = {
        let mut best_i = 0usize;
        for i in 1..summaries.len() {
            let r = &summaries[i];
            let best = &summaries[best_i];
            if r.chaotic && (!best.chaotic || r.lyap > best.lyap) {
                best_i = i;
            } else if !best.chaotic && !r.chaotic && best.period == 0 && r.period > 0 {
                best_i = i;
            }
        }
        best_i
    };

    let primary = &summaries[primary_idx];
    let (winding_num, winding_den) = winding_rational(primary.winding, primary.period);

    // Check regime flip (locked <-> chaotic) within ±0.004 in Ω.
    let near_cliff = if has_fold {
        let base_chaos = primary.chaotic;
        let offsets = [-0.004_f64, -0.002, 0.002, 0.004];
        offsets.iter().any(|&d_om| {
            let om_n = (omega + d_om).clamp(0.0, 1.0);
            quick_is_chaotic(om_n, k, a2, &ics) != base_chaos
        })
    } else {
        false
    };

    let mut return_curve = Vec::with_capacity(RETURN_CURVE_SAMPLES * 3);
    for i in 0..RETURN_CURVE_SAMPLES {
        let th = (i as f64) / ((RETURN_CURVE_SAMPLES - 1) as f64);
        let f_th = step(th, omega, k, a2);
        let df_th = deriv(th, k, a2);
        return_curve.push(th as f32);
        return_curve.push(f_th as f32);
        return_curve.push(df_th as f32);
    }

    ProbeResult {
        omega,
        k,
        a2,
        lyapunov: primary.lyap,
        winding: primary.winding,
        winding_num,
        winding_den,
        period: primary.period as i32,
        min_slope,
        has_fold,
        near_cliff,
        bistable,
        orbit_points: orbit_buffers.swap_remove(primary_idx),
        return_curve,
    }
}

/// Live twin-walker stepper tracking exponential divergence in chaos vs
/// phase-lock convergence in calm tongues, plus cobweb segments `(x0, y0, x1, y1)`.
#[derive(Clone, Debug)]
pub struct TwinCircleStepper {
    pub omega: f64,
    pub k: f64,
    pub a2: f64,
    pub eps0: f64,
    pub theta_a: f64,
    pub theta_b: f64,
    pub separation: f64,
    pub max_separation: f64,
    pub kick_count: u64,
    /// Rolling buffer of `(x0, y0, x1, y1)` cobweb segments for walker A.
    pub cobweb_a: Vec<f32>,
    /// Rolling buffer of `(x0, y0, x1, y1)` cobweb segments for walker B.
    pub cobweb_b: Vec<f32>,
}

impl Default for TwinCircleStepper {
    fn default() -> Self {
        let mut s = Self {
            omega: 0.5,
            k: 1.30,
            a2: 0.0,
            eps0: 1e-4,
            theta_a: 0.0,
            theta_b: 1e-4,
            separation: 1e-4,
            max_separation: 1e-4,
            kick_count: 0,
            cobweb_a: Vec::with_capacity(MAX_COBWEB_SEGMENTS * 4),
            cobweb_b: Vec::with_capacity(MAX_COBWEB_SEGMENTS * 4),
        };
        s.reset(0.5, 1.30, 0.0, 1e-4);
        s
    }
}

impl TwinCircleStepper {
    pub fn new() -> Self {
        Self::default()
    }

    /// Reset walkers onto the settled attractor at `(omega, k, a2)` separated by `eps0`.
    pub fn reset(&mut self, omega: f64, k: f64, a2: f64, eps0: f64) {
        let ics = critical_points(k, a2);
        let mut th = ics[0];
        for _ in 0..200 {
            th = step(th, omega, k, a2);
        }
        let clean_eps = if eps0.is_finite() {
            eps0.abs().min(0.49)
        } else {
            1e-4
        };
        self.reset_at(omega, k, a2, th, clean_eps);
    }

    /// Reset walkers at an explicit initial phase `theta0` with angular offset `eps0`.
    pub fn reset_at(&mut self, omega: f64, k: f64, a2: f64, theta0: f64, eps0: f64) {
        self.omega = omega;
        self.k = k;
        self.a2 = a2;
        self.eps0 = eps0;
        self.theta_a = theta0.rem_euclid(1.0);
        self.theta_b = (self.theta_a + eps0).rem_euclid(1.0);
        self.separation = circle_dist(self.theta_a, self.theta_b);
        self.max_separation = self.separation;
        self.kick_count = 0;
        self.cobweb_a.clear();
        self.cobweb_b.clear();
    }

    fn push_cobweb_pair(buf: &mut Vec<f32>, x: f64, y: f64) {
        const MAX_FLOATS: usize = MAX_COBWEB_SEGMENTS * 4;
        if buf.len() + 8 > MAX_FLOATS {
            let excess = buf.len() + 8 - MAX_FLOATS;
            buf.drain(0..excess);
        }
        // Vertical segment (x, x) -> (x, y) to the return curve.
        buf.push(x as f32);
        buf.push(x as f32);
        buf.push(x as f32);
        buf.push(y as f32);
        // Horizontal segment (x, y) -> (y, y) back to the diagonal.
        buf.push(x as f32);
        buf.push(y as f32);
        buf.push(y as f32);
        buf.push(y as f32);
    }

    /// Advance both twin walkers by `n` kicks, recording cobweb segments and angular separation.
    pub fn step(&mut self, n: usize) {
        for _ in 0..n {
            let next_a = step(self.theta_a, self.omega, self.k, self.a2);
            let next_b = step(self.theta_b, self.omega, self.k, self.a2);
            Self::push_cobweb_pair(&mut self.cobweb_a, self.theta_a, next_a);
            Self::push_cobweb_pair(&mut self.cobweb_b, self.theta_b, next_b);
            self.theta_a = next_a;
            self.theta_b = next_b;
            self.separation = circle_dist(self.theta_a, self.theta_b);
            if self.separation > self.max_separation {
                self.max_separation = self.separation;
            }
            self.kick_count += 1;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn critical_points_exact_and_monotonic_fallback() {
        // Pure symmetric sine map, K = 1.30 -> exact ±arccos(1/K)/(2π).
        let pts = critical_points(1.30, 0.0);
        assert_eq!(pts.len(), 2);
        let expected = (1.0_f64 / 1.30).acos() / TAU;
        assert!((pts[0] - expected).abs() < 1e-12);
        assert!((pts[1] - (1.0 - expected)).abs() < 1e-12);
        for &p in &pts {
            assert!(deriv(p, 1.30, 0.0).abs() < 1e-12);
        }

        // Monotonic K <= 1.0 -> fallback [0.15, 0.65], min_derivative >= 0.
        assert!(min_derivative(0.0, 0.0) >= 0.0);
        assert!(min_derivative(0.65, 0.0) >= 0.0);
        assert!((min_derivative(1.0, 0.0)).abs() < 1e-12);
        assert!(min_derivative(1.01, 0.0) < 0.0);
        assert_eq!(critical_points(0.65, 0.0), vec![0.15, 0.65]);
        assert_eq!(critical_points(1.0, 0.0), vec![0.15, 0.65]);

        // Harmonic tilt a2 != 0 with folding -> finds true roots with deriv == 0.
        let tilted = critical_points(1.1, 0.45);
        assert!(!tilted.is_empty() && tilted.len() <= 4);
        assert!(min_derivative(1.1, 0.45) < 0.0);
        for &r in &tilted {
            assert!(
                deriv(r, 1.1, 0.45).abs() < 1e-10,
                "root {r} has deriv {}",
                deriv(r, 1.1, 0.45)
            );
        }

        // Pure 2nd harmonic tilt with 4 critical points (K=0, a2=0.8).
        let quad = critical_points(0.0, 0.8);
        assert_eq!(quad.len(), 4);
        for &r in &quad {
            assert!(deriv(r, 0.0, 0.8).abs() < 1e-10);
        }
    }

    #[test]
    fn saddle_node_cliff_zero_over_one_at_k_1_30() {
        let cliff = 1.30 / TAU; // 0.2069014...
        assert!((cliff - 0.2069).abs() < 1e-4);

        // Well inside 0/1 calm lock: period 1, winding 0/1, negative Lyapunov, not near cliff.
        let calm = probe_column(0.15, 1.30, 0.0);
        assert_eq!(calm.period, 1);
        assert_eq!((calm.winding_num, calm.winding_den), (0, 1));
        assert!(calm.lyapunov < -0.1);
        assert!(calm.has_fold);
        assert!(!calm.near_cliff);

        // Just before saddle-node cliff: locked 0/1 AND near_cliff == true.
        let pre_cliff = probe_column(cliff - 0.0015, 1.30, 0.0);
        assert_eq!(pre_cliff.period, 1);
        assert_eq!((pre_cliff.winding_num, pre_cliff.winding_den), (0, 1));
        assert!(pre_cliff.lyapunov <= CHAOS_LYAP_THRESHOLD);
        assert!(
            pre_cliff.near_cliff,
            "expected near_cliff=true at Ω={}",
            cliff - 0.0015
        );

        // Just past saddle-node cliff: spills into crimson chaos (λ > 0.002).
        let post_cliff = probe_column(cliff + 0.003, 1.30, 0.0);
        assert!(
            post_cliff.lyapunov > CHAOS_LYAP_THRESHOLD,
            "expected chaos just past cliff, got λ={}",
            post_cliff.lyapunov
        );
        assert_eq!(post_cliff.period, 0);
        assert!(post_cliff.near_cliff);
    }

    #[test]
    fn half_beat_bridge_calm_at_1_30_and_fractures_above_sqrt_2() {
        // At (0.5, 1.30): exact calm unsplit period-2 bridge, λ = 0.5 ln(|1 - K²|).
        let bridge = probe_column(0.5, 1.30, 0.0);
        assert_eq!(bridge.period, 2);
        assert_eq!((bridge.winding_num, bridge.winding_den), (1, 2));
        let expected_lyap = 0.5 * (1.0_f64 - 1.30 * 1.30).abs().ln();
        assert!(
            (bridge.lyapunov - expected_lyap).abs() < 1e-3,
            "got λ={}, expected {}",
            bridge.lyapunov,
            expected_lyap
        );
        assert!(!bridge.near_cliff);

        // Just below K = √2 ≈ 1.41421356: still period-2.
        let pre_sqrt2 = probe_column(0.5, 1.40, 0.0);
        assert_eq!(pre_sqrt2.period, 2, "expected period-2 at (0.5, 1.40)");
        assert!(pre_sqrt2.lyapunov <= CHAOS_LYAP_THRESHOLD);

        // Above K = √2 ≈ 1.41421356: period-2 loses stability -> splits to period-4.
        let split_p4 = probe_column(0.5, 1.50, 0.0);
        assert_eq!(split_p4.period, 4, "expected period-4 at (0.5, 1.50)");
        assert_eq!((split_p4.winding_num, split_p4.winding_den), (1, 2));
        assert!(split_p4.lyapunov <= CHAOS_LYAP_THRESHOLD);

        // Further up in K: cascades into chaos at Ω = 0.5 (K = 2.05).
        let shattered = probe_column(0.5, 2.05, 0.0);
        assert!(
            shattered.lyapunov > 0.25,
            "expected strong chaos at (0.5, 2.05), got λ={}",
            shattered.lyapunov
        );
        assert_eq!(shattered.period, 0);
    }

    #[test]
    fn one_third_and_one_quarter_windows_at_k_1_30() {
        // 1/3 Split-Beat Eyes around Ω = 0.363: winding 1/3, period 3 or 6.
        let third_eye = probe_column(0.363, 1.30, 0.0);
        assert_eq!((third_eye.winding_num, third_eye.winding_den), (1, 3));
        assert!(
            third_eye.period == 3 || third_eye.period == 6,
            "expected period 3 or 6 at Ω=0.363, got {}",
            third_eye.period
        );
        assert!(third_eye.lyapunov <= CHAOS_LYAP_THRESHOLD);

        // Verify both period-3 neck and period-6 eye bubble exist inside [0.3342, 0.3915].
        let third_neck = probe_column(0.342, 1.30, 0.0);
        assert_eq!((third_neck.winding_num, third_neck.winding_den), (1, 3));
        assert_eq!(third_neck.period, 3);
        assert_eq!(third_eye.period, 6);

        // 1/4 Split-Diamond Island around Ω = 0.305 (specifically 0.2785..0.3202).
        let quarter_left = probe_column(0.285, 1.30, 0.0);
        assert_eq!((quarter_left.winding_num, quarter_left.winding_den), (1, 4));
        assert!(
            matches!(quarter_left.period, 4 | 8 | 16),
            "expected period 4/8/16 in 1/4 island at 0.285, got {}",
            quarter_left.period
        );

        let quarter_mid = probe_column(0.305, 1.30, 0.0);
        assert_eq!((quarter_mid.winding_num, quarter_mid.winding_den), (1, 4));
    }

    #[test]
    fn probe_monotonic_vs_folded_and_return_curve() {
        let gentle = probe_column(0.5, 0.65, 0.0);
        assert!(!gentle.has_fold);
        assert!((gentle.min_slope - 0.35).abs() < 1e-12);
        assert_eq!(gentle.orbit_points.len(), PROBE_ORBIT_SAMPLES);
        assert_eq!(gentle.return_curve.len(), RETURN_CURVE_SAMPLES * 3);

        let critical = probe_column(0.382, 1.0, 0.0);
        assert!(!critical.has_fold);
        assert!(critical.min_slope >= 0.0);

        let folded = probe_column(0.5, 1.30, 0.0);
        assert!(folded.has_fold);
        assert!((folded.min_slope - (-0.30)).abs() < 1e-12);
    }

    #[test]
    fn twin_walker_diverges_in_chaos_and_converges_in_lock() {
        // Locked 1/2 bridge: tiny perturbation shrinks toward 0.
        let mut locked = TwinCircleStepper::new();
        locked.reset(0.5, 1.30, 0.0, 1e-3);
        assert!((locked.separation - 1e-3).abs() < 1e-12);
        locked.step(80);
        assert_eq!(locked.kick_count, 80);
        assert!(
            locked.separation < 1e-6,
            "expected lock convergence < 1e-6, got {}",
            locked.separation
        );
        assert!(!locked.cobweb_a.is_empty());
        assert_eq!(locked.cobweb_a.len() % 4, 0);

        // Chaotic crimson band at Ω = 0.24, K = 1.30: tiny perturbation explodes!
        let mut chaotic = TwinCircleStepper::new();
        chaotic.reset(0.24, 1.30, 0.0, 1e-4);
        chaotic.step(120);
        assert_eq!(chaotic.kick_count, 120);
        assert!(
            chaotic.max_separation > 0.05,
            "expected chaotic divergence > 0.05, got max_sep={}",
            chaotic.max_separation
        );
    }

    #[test]
    fn cached_crimson_pixels_match_the_continuous_palette() {
        let bins = tapestry_crimson_bins();
        assert!(bins.contains(&UNCACHED_CRIMSON)); // Bins crossing a rounding boundary.
        assert!(bins.iter().any(|&pixel| pixel != UNCACHED_CRIMSON));

        let samples_per_unit = 16 * CRIMSON_BINS_PER_UNIT;
        let far_densities = [1e3, 1e12, f64::INFINITY];
        for relative_density in (0..=samples_per_unit * (CRIMSON_BIN_LIMIT + 1))
            .map(|i| i as f64 / samples_per_unit as f64)
            .chain(far_densities)
        {
            let packed = tapestry_crimson_pixel(relative_density, bins);
            if packed != UNCACHED_CRIMSON {
                let [r, g, b] = sample_crimson_ramp(tapestry_crimson_position(relative_density))
                    .map(|channel| channel.round() as u8);
                assert_eq!(packed.to_le_bytes(), [r, g, b, 255]);
            }
        }
        assert_ne!(
            tapestry_crimson_pixel(f64::INFINITY, bins),
            UNCACHED_CRIMSON
        );
        assert_eq!(tapestry_crimson_pixel(f64::NAN, bins), UNCACHED_CRIMSON);
    }

    #[test]
    fn cached_tapestry_cycle_matches_sequential_orbit() {
        const N_TRANS: usize = 407;
        const N_PLOT: usize = 1153;
        let mut state = TapestryState::new();
        for (omega, k, period) in [(0.0, 0.7, 1), (0.5, 0.0, 2)] {
            state.begin_tapestry(TapestryConfig {
                k,
                width: 1,
                height: 8,
                n_trans: N_TRANS,
                n_plot: N_PLOT,
                ..TapestryConfig::default()
            });

            let mut sequential = 0.0;
            for _ in 0..N_TRANS {
                sequential = step(sequential, omega, k, 0.0);
            }
            let (phase, exact_period) = settle_orbit(0.0, omega, k, 0.0, N_TRANS);
            assert_eq!(exact_period, period);
            assert_eq!(phase.to_bits(), sequential.to_bits());

            let cached = summarize_tapestry_cycle(phase, omega, k, 0.0, period, N_PLOT).unwrap();
            let regular = state.sample_orbit_histogram(sequential, omega, 7.0);
            assert_eq!(cached.lyap.to_bits(), regular.lyap.to_bits());
            assert_eq!(cached.winding.to_bits(), regular.winding.to_bits());
            assert_eq!(cached.period, regular.period);
            assert_eq!(
                cached.tail.map(f64::to_bits),
                regular.tail.map(f64::to_bits)
            );
        }

        let (phase, period) = settle_orbit(0.0, 0.0, 3.0, 0.0, N_TRANS);
        assert_eq!(period, 1);
        assert!(summarize_tapestry_cycle(phase, 0.0, 3.0, 0.0, period, N_PLOT).is_none());
    }

    #[test]
    fn steep_fixed_points_cover_their_rows_and_leave_coexisting_branches_separate() {
        let mut state = TapestryState::new();
        for a2 in [-0.12, 0.0, 0.12] {
            let cfg = TapestryConfig {
                k: 3.17,
                a2,
                om_min: 0.0,
                om_max: 1.0,
                width: 1101,
                height: 701,
                ..TapestryConfig::default()
            };
            // Render only the central strip, at the full view's pixel spacing.
            let first = 530;
            state.begin_tapestry_strip(cfg, first, 571);
            let width = state.config.width;
            state.step_tapestry(width);
            let rgb = |x, y| {
                let offset: usize = 4 * (y * width + (x - first));
                &state.rgba[offset..offset + 3]
            };
            let mut checked = 0;
            for y in 0..cfg.height {
                let phase = 1.0 - y as f64 / (cfg.height - 1) as f64;
                let angle = TAU * phase;
                let pace_slope = cfg.k * angle.cos() + 2.0 * a2 * (2.0 * angle).cos();
                if pace_slope <= 0.0 || pace_slope > 0.45 {
                    continue;
                }
                let omega =
                    ((cfg.k * angle.sin() + a2 * (2.0 * angle).sin()) / TAU).rem_euclid(1.0);
                let x = (omega * (cfg.width - 1) as f64).round() as usize;
                if (first..first + width).contains(&x) {
                    let pixel = rgb(x, y);
                    assert!(pixel[0] >= 100 && pixel[0].abs_diff(pixel[2]) < 20);
                    checked += 1;
                }
            }
            assert!(checked >= 28);
            for x in 549..=551 {
                for y in 250..=450 {
                    assert_eq!(rgb(x, y), BG_RGB);
                }
            }
        }
    }

    #[test]
    fn steep_two_cycle_adds_subpixel_coverage_in_a_single_worker_column() {
        let cfg = TapestryConfig {
            k: 3.17,
            om_min: 0.0,
            om_max: 1.0,
            width: 1101,
            height: 701,
            ..TapestryConfig::default()
        };
        let x = 259;
        // Independently iterate the two-cycle a quarter pixel left of the center.
        let omega = (x as f64 - 0.25) / (cfg.width - 1) as f64;
        let mut phase = 0.81;
        for _ in 0..1500 {
            phase = step(phase, omega, cfg.k, 0.0);
        }
        let other = step(phase, omega, cfg.k, 0.0);
        assert!(circle_dist(phase, other) > 0.01);
        assert!(circle_dist(phase, step(other, omega, cfg.k, 0.0)) < 1e-10);
        let mut state = TapestryState::new();
        state.begin_tapestry_strip(cfg, x, x + 1);
        state.step_tapestry(1);
        for point in [phase, other] {
            let row = ((1.0 - point) * (cfg.height - 1) as f64).round() as usize;
            let pixel = &state.rgba[4 * row..4 * row + 3];
            assert!(pixel[0] > 80 && pixel[0].abs_diff(pixel[2]) < 20);
        }
    }

    #[test]
    fn chunked_tapestry_matches_full_render_byte_for_byte() {
        let cfg = TapestryConfig {
            k: 1.30,
            a2: 0.0,
            om_min: 0.08781,
            om_max: 0.94264,
            th_min: 0.0,
            th_max: 1.0,
            width: 96,
            height: 64,
            n_trans: 400,
            n_plot: 500,
        };

        let mut full = TapestryState::new();
        full.compute_tapestry(cfg);

        let mut chunked = TapestryState::new();
        chunked.begin_tapestry(cfg);
        let mut calls = 0;
        loop {
            let rem = chunked.step_tapestry(13);
            calls += 1;
            if rem == 0 {
                break;
            }
        }
        assert!(calls > 1);
        assert_eq!(chunked.rgba, full.rgba);
        assert_eq!(chunked.lyap, full.lyap);
        assert_eq!(chunked.winding, full.winding);
        assert_eq!(chunked.winding_num, full.winding_num);
        assert_eq!(chunked.winding_den, full.winding_den);
        assert_eq!(chunked.period, full.period);
        assert_eq!(chunked.bistable, full.bistable);

        // Sanity check obsidian, ivory, and crimson pixels all appear in K=1.30 slice.
        let mut has_bg = false;
        let mut has_ivory = false;
        let mut has_crimson = false;
        for px in full.rgba.chunks_exact(4) {
            if px[0] == BG_RGB[0] && px[1] == BG_RGB[1] && px[2] == BG_RGB[2] {
                has_bg = true;
            } else if px[0] > 120 && (px[0] as i32 - px[2] as i32).abs() < 18 {
                has_ivory = true;
            } else if px[0] > 100 && (px[0] as i32 - px[2] as i32) > 40 {
                has_crimson = true;
            }
        }
        assert!(has_bg && has_ivory && has_crimson);
    }

    #[test]
    fn chunked_atlas_matches_full_render_byte_for_byte() {
        let mut full = AtlasState::new();
        full.compute_atlas(0.0, 64, 48, 0.0, 3.2);

        let mut chunked = AtlasState::new();
        chunked.begin_atlas(0.0, 64, 48, 0.0, 3.2);
        let mut calls = 0;
        loop {
            let rem = chunked.step_atlas(7);
            calls += 1;
            if rem == 0 {
                break;
            }
        }
        assert!(calls > 1);
        assert_eq!(chunked.rgba, full.rgba);
        assert_eq!(chunked.lyap, full.lyap);
        assert_eq!(chunked.winding_den, full.winding_den);
        assert_eq!(chunked.period, full.period);
    }
}
