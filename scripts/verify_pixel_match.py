#!/usr/bin/env python3
"""Pixel-level verification of Phase-Lock Universes against docs/reference_tapestry.jpg.

Usage:
    # Default: render 1024x451 via Node + web/public/wasm/circle_wasm.wasm
    uv run --with pillow --with numpy --with scipy python3 scripts/verify_pixel_match.py

    # Verify an existing rendered PNG (e.g. from web app or Playwright capture)
    uv run --with pillow --with numpy --with scipy python3 scripts/verify_pixel_match.py --wasm-png path/to/render.png

    # Compute pure-Python reference circle map directly (no WASM required)
    uv run --with pillow --with numpy --with scipy python3 scripts/verify_pixel_match.py --python-ref
"""

from __future__ import annotations

import argparse
import json
import math
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw
from scipy.ndimage import gaussian_filter

# Canonical Reference Tapestry parameters (docs/ARCHITECTURE_AND_ONTOLOGY.md)
REF_WIDTH = 1024
REF_HEIGHT = 451
REF_K = 1.3000
REF_A2 = 0.0
REF_OM_MIN = 0.08781
REF_OM_MAX = 0.94264
REF_TH_MIN = 0.0
REF_TH_MAX = 1.0
REF_N_TRANS = 1500
REF_N_PLOT = 3000

# Acceptance thresholds
MIN_RED_DENSITY_CORR = 0.84
MIN_CHAOS_MASK_CORR = 0.80
MIN_WHITE_CURVE_CORR = 0.58
MAX_BG_MEDIAN_ERR = 4.0

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_REF_PATH = REPO_ROOT / "docs" / "reference_tapestry.jpg"
DEFAULT_WASM_PATH = REPO_ROOT / "web" / "public" / "wasm" / "circle_wasm.wasm"
DEFAULT_OUT_PATH = REPO_ROOT / "docs" / "pixel_verification_compare.png"


@dataclass(frozen=True)
class VerificationMetrics:
    red_density_corr: float
    chaos_mask_corr: float
    white_curve_corr: float
    bg_median_l2_err: float
    bg_median_rgb_ref: tuple[float, float, float]
    bg_median_rgb_cand: tuple[float, float, float]
    raw_red_density_corr: float
    raw_log_red_corr: float
    raw_chaos_mask_corr: float
    sigma: float

    @property
    def passed(self) -> bool:
        return (
            self.red_density_corr >= MIN_RED_DENSITY_CORR
            and self.chaos_mask_corr >= MIN_CHAOS_MASK_CORR
            and self.white_curve_corr >= MIN_WHITE_CURVE_CORR
            and self.bg_median_l2_err < MAX_BG_MEDIAN_ERR
        )


def render_python_reference(
    width: int = REF_WIDTH,
    height: int = REF_HEIGHT,
    k: float = REF_K,
    a2: float = REF_A2,
    om_min: float = REF_OM_MIN,
    om_max: float = REF_OM_MAX,
    th_min: float = REF_TH_MIN,
    th_max: float = REF_TH_MAX,
    n_trans: int = REF_N_TRANS,
    n_plot: int = REF_N_PLOT,
) -> np.ndarray:
    """Pure-NumPy reference renderer for the Bimodal Supercritical Sine Circle Map."""
    two_pi = 2.0 * math.pi
    if abs(a2) < 1e-12 and k > 1.0:
        tc = math.acos(1.0 / k) / two_pi
        ics = [tc, 1.0 - tc]
    else:
        grid = np.linspace(0.0, 1.0, 4096, endpoint=False)
        deriv = 1.0 - k * np.cos(two_pi * grid) - 2.0 * a2 * np.cos(2.0 * two_pi * grid)
        crossings = np.where(deriv[:-1] * deriv[1:] <= 0.0)[0]
        ics = [0.5 * float(grid[i] + grid[i + 1]) for i in crossings[:4]]
        if not ics:
            ics = [0.15, 0.65]

    oms = np.linspace(om_min, om_max, width, dtype=np.float64)
    chaos_hist = np.zeros((height, width), dtype=np.float64)
    per_hist = np.zeros((height, width), dtype=np.float64)
    cols = np.arange(width, dtype=np.int32)

    inv_th_span = (height - 1) / (th_max - th_min)

    for th0 in ics:
        th = np.full(width, th0, dtype=np.float64)
        for _ in range(n_trans):
            th = (
                th
                + oms
                - (k / two_pi) * np.sin(two_pi * th)
                - (a2 / two_pi) * np.sin(2.0 * two_pi * th)
            ) % 1.0

        lyap_sum = np.zeros(width, dtype=np.float64)
        hist = np.zeros((height, width), dtype=np.float64)

        for _ in range(n_plot):
            d = np.abs(1.0 - k * np.cos(two_pi * th) - 2.0 * a2 * np.cos(2.0 * two_pi * th))
            lyap_sum += np.log(np.maximum(d, 1e-15))
            th = (
                th
                + oms
                - (k / two_pi) * np.sin(two_pi * th)
                - (a2 / two_pi) * np.sin(2.0 * two_pi * th)
            ) % 1.0
            yf = (th_max - th) * inv_th_span
            in_view = (yf >= 0.0) & (yf <= height - 1)
            y0 = np.floor(yf[in_view]).astype(np.int32)
            y1 = np.minimum(y0 + 1, height - 1)
            frac = yf[in_view] - y0
            c_m = cols[in_view]
            np.add.at(hist, (y0, c_m), 1.0 - frac)
            np.add.at(hist, (y1, c_m), frac)

        is_chaos = (lyap_sum / n_plot) > 0.002
        chaos_hist[:, is_chaos] += hist[:, is_chaos]
        per_hist[:, ~is_chaos] += hist[:, ~is_chaos]

    # Exact reference palette (docs/ARCHITECTURE_AND_ONTOLOGY.md)
    out = np.empty((height, width, 3), dtype=np.float64)
    out[:, :, 0] = 17.0
    out[:, :, 1] = 16.0
    out[:, :, 2] = 14.0

    c_nz = chaos_hist > 0.0
    if np.any(c_nz):
        log_c = np.log1p(chaos_hist * 0.45)
        scale = float(np.percentile(log_c[c_nz], 99.5))
        t = np.clip(log_c / max(scale, 1e-9), 0.0, 1.0)
        stops = np.array([0.0, 0.12, 0.55, 0.85, 1.0], dtype=np.float64)
        colors = np.array(
            [
                [17.0, 16.0, 14.0],
                [43.0, 17.0, 12.0],
                [174.0, 70.0, 59.0],
                [232.0, 102.0, 82.0],
                [255.0, 158.0, 132.0],
            ],
            dtype=np.float64,
        )
        for ch in range(3):
            out[:, :, ch] = np.where(c_nz, np.interp(t, stops, colors[:, ch]), out[:, :, ch])

    p_nz = per_hist > 0.0
    if np.any(p_nz):
        col_max = np.maximum(np.max(per_hist, axis=0, keepdims=True), 1.0)
        p_norm = np.clip(per_hist / col_max, 0.0, 1.0)
        alpha = np.power(p_norm, 0.45)
        ivory = (218.0, 214.0, 208.0)
        for ch in range(3):
            out[:, :, ch] = np.where(
                p_nz, out[:, :, ch] * (1.0 - alpha) + ivory[ch] * alpha, out[:, :, ch]
            )

    return np.clip(np.round(out), 0, 255).astype(np.uint8)


def render_via_wasm_node(
    wasm_path: Path,
    width: int = REF_WIDTH,
    height: int = REF_HEIGHT,
    k: float = REF_K,
    a2: float = REF_A2,
    om_min: float = REF_OM_MIN,
    om_max: float = REF_OM_MAX,
    th_min: float = REF_TH_MIN,
    th_max: float = REF_TH_MAX,
    n_trans: int = REF_N_TRANS,
    n_plot: int = REF_N_PLOT,
) -> tuple[np.ndarray, float]:
    """Invoke Node.js to execute `circle_wasm.wasm` and return ((H, W, 3) uint8 RGB, render_ms)."""
    if not wasm_path.exists():
        raise FileNotFoundError(
            f"WASM binary not found at {wasm_path}. "
            "Build `crates/circle-wasm` first, or pass `--python-ref` / `--wasm-png <path>`."
        )

    # Inline Node harness wired to `crates/circle-wasm` exact C ABI exports:
    #   engine_create, engine_destroy, tapestry_compute, tapestry_rgba_ptr, tapestry_rgba_len, memory
    node_script = r"""
const fs = require('fs');
const { performance } = require('perf_hooks');

(async () => {
  const cfg = JSON.parse(process.argv[1]);
  const bytes = fs.readFileSync(cfg.wasmPath);
  const { instance } = await WebAssembly.instantiate(bytes, {});
  const ex = instance.exports;

  const required = [
    'memory',
    'engine_create',
    'engine_destroy',
    'tapestry_compute',
    'tapestry_rgba_ptr',
    'tapestry_rgba_len',
  ];
  for (const name of required) {
    if (!ex[name]) {
      console.error(`Missing WASM export '${name}'. Available:`, Object.keys(ex).join(', '));
      process.exit(2);
    }
  }

  const handle = ex.engine_create();
  try {
    const t0 = performance.now();
    ex.tapestry_compute(
      handle,
      cfg.k,
      cfg.a2,
      cfg.omMin,
      cfg.omMax,
      cfg.thMin,
      cfg.thMax,
      cfg.width,
      cfg.height,
      cfg.nTrans,
      cfg.nPlot
    );
    const elapsedMs = performance.now() - t0;

    // Re-acquire memory.buffer view AFTER tapestry_compute in case linear memory grew.
    const ptr = ex.tapestry_rgba_ptr(handle) >>> 0;
    const byteLen = ex.tapestry_rgba_len(handle) >>> 0;
    const expectedBytes = cfg.width * cfg.height * 4;
    if (byteLen !== expectedBytes) {
      console.error(`WASM rgba_len mismatch: got ${byteLen}, expected ${expectedBytes}`);
      process.exit(3);
    }
    const view = new Uint8Array(ex.memory.buffer, ptr, byteLen);
    fs.writeFileSync(cfg.outRawPath, view);
    process.stdout.write(JSON.stringify({ elapsedMs }));
  } finally {
    ex.engine_destroy(handle);
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
"""

    with tempfile.NamedTemporaryFile(suffix=".rgba", delete=False) as tmp:
        raw_path = Path(tmp.name)

    try:
        cfg = {
            "wasmPath": str(wasm_path),
            "outRawPath": str(raw_path),
            "width": width,
            "height": height,
            "k": k,
            "a2": a2,
            "omMin": om_min,
            "omMax": om_max,
            "thMin": th_min,
            "thMax": th_max,
            "nTrans": n_trans,
            "nPlot": n_plot,
        }
        proc = subprocess.run(
            ["node", "-e", node_script, json.dumps(cfg)],
            capture_output=True,
            text=True,
            check=False,
        )
        if proc.returncode != 0:
            raise RuntimeError(
                f"Node WASM runner failed (exit {proc.returncode}):\n"
                f"STDOUT: {proc.stdout}\nSTDERR: {proc.stderr}"
            )
        meta = json.loads(proc.stdout.strip())
        elapsed_ms = float(meta["elapsedMs"])
        raw = raw_path.read_bytes()
        expected = width * height * 4
        if len(raw) != expected:
            raise RuntimeError(f"Expected {expected} RGBA bytes from WASM, got {len(raw)}")
        rgba = np.frombuffer(raw, dtype=np.uint8).reshape((height, width, 4))
        return rgba[:, :, :3].copy(), elapsed_ms
    finally:
        raw_path.unlink(missing_ok=True)


def extract_feature_channels(rgb_u8: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Extract (red_density, chaos_mask, white_curve) 2D feature maps from an RGB image."""
    arr = rgb_u8.astype(np.float64)
    r, g, b = arr[:, :, 0], arr[:, :, 1], arr[:, :, 2]

    # Chaotic crimson-vermilion excess above neutral luminance
    red_density = np.maximum(0.0, r - 0.5 * (g + b) - 4.0)
    chaos_mask = (red_density > 10.0).astype(np.float64)

    # Neutral ivory periodic curves above obsidian backdrop, suppressing chaotic red pixels
    neutral_lum = np.maximum(0.0, np.minimum(r, np.minimum(g, b)) - 18.0)
    not_red = np.clip(1.0 - np.maximum(0.0, (r - b) - 18.0) / 30.0, 0.0, 1.0)
    white_curve = neutral_lum * not_red
    return red_density, chaos_mask, white_curve


def _pearson(a: np.ndarray, b: np.ndarray) -> float:
    af = a.ravel()
    bf = b.ravel()
    sa = float(np.std(af))
    sb = float(np.std(bf))
    if sa < 1e-12 or sb < 1e-12:
        return 0.0
    return float(np.corrcoef(af, bf)[0, 1])


def evaluate_match(
    ref_rgb: np.ndarray, cand_rgb: np.ndarray, sigma: float = 1.5
) -> VerificationMetrics:
    """Compute all quantitative pixel-match metrics between reference and candidate RGB arrays."""
    if ref_rgb.shape != cand_rgb.shape:
        raise ValueError(f"Shape mismatch: ref {ref_rgb.shape} vs candidate {cand_rgb.shape}")

    r_red, r_mask, r_white = extract_feature_channels(ref_rgb)
    c_red, c_mask, c_white = extract_feature_channels(cand_rgb)

    raw_red_corr = _pearson(r_red, c_red)
    raw_log_red_corr = _pearson(np.log1p(r_red), np.log1p(c_red))
    raw_mask_corr = _pearson(r_mask, c_mask)

    if sigma > 0.0:
        sr_red, sc_red = gaussian_filter(r_red, sigma), gaussian_filter(c_red, sigma)
        sr_mask, sc_mask = gaussian_filter(r_mask, sigma), gaussian_filter(c_mask, sigma)
        sr_white, sc_white = gaussian_filter(r_white, sigma), gaussian_filter(c_white, sigma)
    else:
        sr_red, sc_red = r_red, c_red
        sr_mask, sc_mask = r_mask, c_mask
        sr_white, sc_white = r_white, c_white

    red_corr = _pearson(sr_red, sc_red)
    mask_corr = _pearson(sr_mask, sc_mask)
    white_corr = _pearson(sr_white, sc_white)

    # Background accuracy on reference dark obsidian mask
    ref_f = ref_rgb.astype(np.float64)
    cand_f = cand_rgb.astype(np.float64)
    bg_mask = (ref_f[:, :, 0] < 24.0) & (ref_f[:, :, 1] < 24.0) & (ref_f[:, :, 2] < 24.0)
    bg_l2 = np.linalg.norm(cand_f[bg_mask] - ref_f[bg_mask], axis=1)
    bg_median_l2_err = float(np.median(bg_l2))
    bg_ref_med = tuple(float(v) for v in np.median(ref_f[bg_mask], axis=0))
    bg_cand_med = tuple(float(v) for v in np.median(cand_f[bg_mask], axis=0))

    return VerificationMetrics(
        red_density_corr=red_corr,
        chaos_mask_corr=mask_corr,
        white_curve_corr=white_corr,
        bg_median_l2_err=bg_median_l2_err,
        bg_median_rgb_ref=bg_ref_med,  # type: ignore[arg-type]
        bg_median_rgb_cand=bg_cand_med,  # type: ignore[arg-type]
        raw_red_density_corr=raw_red_corr,
        raw_log_red_corr=raw_log_red_corr,
        raw_chaos_mask_corr=raw_mask_corr,
        sigma=sigma,
    )


def save_comparison_image(
    ref_rgb: np.ndarray,
    cand_rgb: np.ndarray,
    metrics: VerificationMetrics,
    source_label: str,
    out_path: Path,
) -> None:
    """Save a column-aligned 3-panel verification PNG (Reference / Rendered / 3x Residual)."""
    h, w, _ = ref_rgb.shape
    banner_h = 26
    total_h = (h + banner_h) * 3
    canvas = np.full((total_h, w, 3), 24, dtype=np.uint8)

    diff = np.clip(
        np.abs(cand_rgb.astype(np.float64) - ref_rgb.astype(np.float64)) * 3.0, 0, 255
    ).astype(np.uint8)

    panels = [
        (
            f"REFERENCE: docs/reference_tapestry.jpg ({w}x{h}) | K={REF_K:.4f}, a2={REF_A2:.1f}, Om=[{REF_OM_MIN}, {REF_OM_MAX}]",
            ref_rgb,
        ),
        (
            f"RENDERED ({source_label}) | red_corr={metrics.red_density_corr:.4f} (>={MIN_RED_DENSITY_CORR}) | "
            f"mask_corr={metrics.chaos_mask_corr:.4f} (>={MIN_CHAOS_MASK_CORR}) | "
            f"white_corr={metrics.white_curve_corr:.4f} (>={MIN_WHITE_CURVE_CORR}) | "
            f"bg_err={metrics.bg_median_l2_err:.2f} (<{MAX_BG_MEDIAN_ERR})",
            cand_rgb,
        ),
        (
            f"3x AMPLIFIED |RENDERED - REFERENCE| RESIDUAL | STATUS: {'PASS' if metrics.passed else 'FAIL'}",
            diff,
        ),
    ]

    for idx, (_, img_arr) in enumerate(panels):
        y_img = idx * (h + banner_h) + banner_h
        canvas[y_img : y_img + h, :, :] = img_arr

    pil_img = Image.fromarray(canvas, mode="RGB")
    draw = ImageDraw.Draw(pil_img)
    for idx, (label, _) in enumerate(panels):
        y_txt = idx * (h + banner_h) + 6
        color = (232, 228, 222) if idx < 2 else ((130, 230, 150) if metrics.passed else (255, 110, 95))
        draw.text((10, y_txt), label, fill=color)

    out_path.parent.mkdir(parents=True, exist_ok=True)
    pil_img.save(out_path)


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Verify pixel-level tapestry reconstruction against docs/reference_tapestry.jpg."
    )
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument(
        "--wasm-png",
        type=Path,
        default=None,
        help="Path to an already-rendered WASM/app PNG image to compare against the reference.",
    )
    mode.add_argument(
        "--python-ref",
        action="store_true",
        help="Compute the pure-Python reference circle map directly instead of invoking Node+WASM.",
    )
    parser.add_argument(
        "--ref",
        type=Path,
        default=DEFAULT_REF_PATH,
        help=f"Path to reference tapestry image (default: {DEFAULT_REF_PATH}).",
    )
    parser.add_argument(
        "--wasm",
        type=Path,
        default=DEFAULT_WASM_PATH,
        help=f"Path to compiled circle_wasm.wasm (default: {DEFAULT_WASM_PATH}).",
    )
    parser.add_argument(
        "--out",
        type=Path,
        default=DEFAULT_OUT_PATH,
        help=f"Output comparison PNG path (default: {DEFAULT_OUT_PATH}).",
    )
    parser.add_argument(
        "--sigma",
        type=float,
        default=1.5,
        help="Gaussian match kernel sigma in pixels (default: 1.5).",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)

    if not args.ref.exists():
        print(f"ERROR: Reference image not found: {args.ref}", file=sys.stderr)
        return 2

    ref_rgb = np.asarray(Image.open(args.ref).convert("RGB"), dtype=np.uint8)
    h, w, _ = ref_rgb.shape
    if (w, h) != (REF_WIDTH, REF_HEIGHT):
        print(
            f"WARNING: Reference image size is {w}x{h} (expected {REF_WIDTH}x{REF_HEIGHT})",
            file=sys.stderr,
        )

    if args.wasm_png is not None:
        if not args.wasm_png.exists():
            print(f"ERROR: --wasm-png file not found: {args.wasm_png}", file=sys.stderr)
            return 2
        cand_img = Image.open(args.wasm_png).convert("RGB")
        if cand_img.size != (w, h):
            cand_img = cand_img.resize((w, h), Image.Resampling.BILINEAR)
        cand_rgb = np.asarray(cand_img, dtype=np.uint8)
        source_label = f"PNG:{args.wasm_png.name}"
    elif args.python_ref:
        cand_rgb = render_python_reference(width=w, height=h)
        source_label = "python-ref"
    else:
        cand_rgb, elapsed_ms = render_via_wasm_node(args.wasm, width=w, height=h)
        source_label = f"WASM:{args.wasm.name} ({elapsed_ms:.0f}ms)"

    metrics = evaluate_match(ref_rgb, cand_rgb, sigma=args.sigma)
    save_comparison_image(ref_rgb, cand_rgb, metrics, source_label, args.out)

    checks = [
        ("2D chaotic red-density corr", metrics.red_density_corr, f">= {MIN_RED_DENSITY_CORR:.2f}", metrics.red_density_corr >= MIN_RED_DENSITY_CORR),
        ("2D chaos-mask corr         ", metrics.chaos_mask_corr, f">= {MIN_CHAOS_MASK_CORR:.2f}", metrics.chaos_mask_corr >= MIN_CHAOS_MASK_CORR),
        ("2D periodic white-curve    ", metrics.white_curve_corr, f">= {MIN_WHITE_CURVE_CORR:.2f}", metrics.white_curve_corr >= MIN_WHITE_CURVE_CORR),
        ("Background RGB median err  ", metrics.bg_median_l2_err, f"<  {MAX_BG_MEDIAN_ERR:.2f}", metrics.bg_median_l2_err < MAX_BG_MEDIAN_ERR),
    ]

    print(f"=== Phase-Lock Universes Pixel Verification ({source_label}) ===")
    print(f"Reference : {args.ref} ({w}x{h})")
    print(f"Match σ   : {metrics.sigma:.2f} px")
    print(
        f"Bg median : ref=RGB({metrics.bg_median_rgb_ref[0]:.0f},{metrics.bg_median_rgb_ref[1]:.0f},{metrics.bg_median_rgb_ref[2]:.0f}) "
        f"cand=RGB({metrics.bg_median_rgb_cand[0]:.0f},{metrics.bg_median_rgb_cand[1]:.0f},{metrics.bg_median_rgb_cand[2]:.0f})"
    )
    print(
        f"Raw (σ=0) : red_corr={metrics.raw_red_density_corr:.4f}, "
        f"log_red_corr={metrics.raw_log_red_corr:.4f}, chaos_mask_corr={metrics.raw_chaos_mask_corr:.4f}"
    )
    print("-" * 72)
    for name, val, req, ok in checks:
        status = "PASS" if ok else "FAIL"
        print(f"  [{status}] {name} : {val:8.4f}   (threshold {req})")
    print("-" * 72)
    print(f"Comparison PNG saved to: {args.out}")
    print(f"OVERALL: {'PASS' if metrics.passed else 'FAIL'}")

    return 0 if metrics.passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
