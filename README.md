# Phase-Lock Universes

An interactive Rust/WebAssembly + WebGPU/Canvas2D dynamical-systems explorer built from a pixel-level forensic reconstruction of `docs/reference_tapestry.jpg`.

It lets teammates explore how coupled rhythms synchronize, split, and tear into overlapping storms across the **Bimodal Supercritical Sine Circle Map**, using an everyday **Conceptual Ontology Layer** by default with an optional **Math Lens (Calc 2/3)** toggle for underlying equations and derivative slopes.

---

## 1. Pixel-Reconstructed Dynamical System

Forensic curve fitting and 2D invariant-density verification (`docs/PIXEL_RECONSTRUCTION.md`) uniquely identified `docs/reference_tapestry.jpg` (`1024 × 451`) as the supercritical Sine Circle Map (generalized with optional second-harmonic pulse tilt `a2`):

```text
θ_{n+1} = (θ_n + Ω - (K / 2π) · sin(2π θ_n) - (a2 / 2π) · sin(4π θ_n)) mod 1
```

- **Default Reference Tapestry Slice:** `K = 1.3000`, `a2 = 0.0000`, horizontal crop `Ω ∈ [0.08781, 0.94264]`, vertical phase `θ ∈ [0, 1)` (`θ = 1` at top, `θ = 0` at bottom).
- **Dual Critical-Point Seeding:** Seeds both critical points `θ_c± = ±arccos(1/K) / (2π)` so bistable overlap shoulders and diagonal crimson caustic fold ridges match the reference image identically.
- **Verified Reference Windows at `K = 1.300`:**
  - `0:1` Calm Home Lock (`Ω ∈ [0, 0.2069]`) ending at the tipping cliff `Ω = K / (2π)`
  - `1:4` Quarter-Turn Spark Island (`Ω ∈ [0.2785, 0.3204]`)
  - `1:3` Split-Beat Eyes (`Ω ∈ [0.3302, 0.3915]`, period `3 → 6 → 3` oval bubbles)
  - `1:2` Half-Beat Bridge (`Ω ∈ [0.4401, 0.5600]`, intact period `2` below `K = √2 ≈ 1.4142`)
  - `2:3`, `3:4`, `1:1` exact `180°` rotational mirror twins.

---

## 2. Conceptual Ontology Layer (Team Dogfooding Experience)

By default, every readout, badge, landmark, and Field Guide prompt uses plain physical language suited for a college Calc 2/3 audience—zero bare Greek symbols or specialized dynamical-systems jargon on the main surface:

- **Natural Pace** (`Ω`) — how fast the beat drifts on its own per kick
- **Pull Strength** (`K`) — *Free Coasting → Gentle Sync → The Critical Edge → Overlapping Pulls → Heavy Folding*
- **Pulse Tilt** (`a2`) — symmetric pulse vs forward/backward-leaning double pulse
- **Live Regime Cards** — *Locked Rhythm*, *Split Beat*, *On the Cliff*, *Torn Rhythm*, and *Drifting Rhythm*, 100% live-derived from the active probe
- **Math Lens (`M`)** — opt-in toggle revealing `θ_{n+1}`, `f'(θ)`, winding ratio `W ≈ p/q`, and stretch rate `λ`

### Dogfooding & Exploration Tools

- **Tapestry Gestures:** Click/tap to pin the probe, drag to pan, scroll or two-finger pinch to zoom up to `2000×`, double-click or press `R` to reset view.
- **Compare Ref Curtain:** Toggle **Compare Ref** on the tapestry HUD to slide a live divider directly across the original `reference_tapestry.jpg`.
- **2D Universe Atlas:** Drag the luminous golden bar vertically across all `K ∈ [0, 3.2]` universes and horizontally across all `Ω ∈ [0, 1]` paces.
- **Live Beat Probes:** Watch twin walkers synchronize or tear apart on the **Beat Clock** and **Folding Curve** (`Space` Play/Pause, **Step**, **Nudge Twin**).
- **Field Guide (`G`):** Five interactive discovery milestones with *Jump Nearby* hints and `localStorage` persistence.
- **Team Field Notes (`N`):** Bookmark moments with optional notes, copy exact shareable URL hashes (`#u=...`), and export notes as JSON.

### Experiments

Select **Experiments** above the tapestry. All four modes use the same compiled circle map as the explorer. Closing the panel keeps the current settings.

- **Build** follows a settled orbit at the pin. Step through individual landings or play through 4,096 kicks. Brightness records repeat visits in a screen row. Moving gold dots then sample neighboring columns as the full multi-start rendering is revealed.
- **Many starts** tracks 256 evenly spaced initial phases at one pace. Color identifies the origin. The connecting curves link start and current positions, with no intermediate history. Try the center at Pull 1.30 and 3.17. Press **+100 kicks**, then **Step** repeatedly. The highlighted point alternates in the first case and settles in the second. Positions 0 and 1 coincide around the circle.
- **Sweep** interpolates both Pull and Tilt. Adjust the main sliders and press **Set start**, then repeat for **Set end**. Play, reverse or scrub. Blue ticks jump to selected changes in the pinned rhythm sampled at 81 positions. Narrow transitions can be missed. **Trace previous** overlays a faint earlier raster. **Copy sweep** shares the endpoints, duration, view, pin and playback position. Links open paused.
- **Predict** also opens from the Field Guide. Choose an outcome before the simulator moves to the target settings. The five rounds use probe and twin measurements. The score lasts for this page session and is independent of saved discoveries.

---

## 3. Running Locally

### Prerequisites

- **Rust toolchain** with the `wasm32-unknown-unknown` target (`rustup target add wasm32-unknown-unknown`)
- **Node.js + `pnpm`**
- **`uv`** (optional, for running the Python pixel-match verifier)

### Start the Dev Server

```bash
cd web
pnpm install
pnpm run dev
```

The dev and production build scripts compile `circle-wasm` and generate lossless rasters for the default 1600 × 900 tapestry and the Atlas at 0.01 Pulse Tilt intervals. The finer 0.001 tilt control previews the Atlas between those rasters during a drag. Other tapestry views and off-grid Atlas values are computed on demand in Web Workers, with a main-thread fallback when workers are unavailable. Vite serves the dev app at `http://127.0.0.1:5174`.

### Production Build & Preview

```bash
cd web
pnpm run build
pnpm run preview
```

---

## 4. Running Tests & Pixel-Match Verification

### Rust Core + WASM Workspace Tests

```bash
cargo test --workspace
```

### TypeScript Typecheck & Vitest Suite (Real WASM + Ontology + Gestures)

```bash
cd web
pnpm test
pnpm run typecheck
```

### Automated Pixel-Level Reconstruction Check

Compares the compiled `web/public/wasm/circle_wasm.wasm` output at `1024 × 451` against `docs/reference_tapestry.jpg` and writes a 3-panel comparison sheet (`docs/pixel_verification_compare.png`):

```bash
uv run --with pillow --with numpy --with scipy python3 scripts/verify_pixel_match.py
```

Additional modes:

```bash
# Verify an exported PNG screenshot directly
uv run --with pillow --with numpy --with scipy python3 scripts/verify_pixel_match.py --wasm-png /path/to/capture.png

# Pure-Python reference computation (no Node/WASM required)
uv run --with pillow --with numpy --with scipy python3 scripts/verify_pixel_match.py --python-ref --out /tmp/pixel_verify.png
```

---

## 5. Architecture Overview

```text
crates/
  circle-core/     Pure f64 Rust Bimodal Sine Circle Map, tapestry, atlas, probe & twin stepper
  circle-wasm/     Zero-dependency wasm32-unknown-unknown C ABI exports
web/
  src/
    wasmBridge.ts          Zero-copy WASM linear-memory bridge
    ontology.ts            Zero-jargon conceptual translations + opt-in Calc 2/3 Math Lens
    fieldGuide.ts          5 interactive discovery goals with persistent storage
    dogfoodStore.ts        Team bookmarks + bounds-clamped URL hash codec
    gestureController.ts   Multi-touch pinch/pan/tap/wheel pointer controller
    tapestryRenderer.ts    WebGPU / Canvas2D tapestry presentation, frame cache, and overlays
    tapestryWorkerPool.ts  Parallel WASM rasterization of the current view
    atlasWorkerClient.ts   Background computation of the 2D Universe Atlas
    panels/                BeatClockPanel, FoldingCurvePanel, UniverseAtlasPanel
    main.ts                Application shell, responsive HUD, drawers & keyboard wiring
docs/
  ARCHITECTURE_AND_ONTOLOGY.md   Shared spec & QA hardening contract
  PIXEL_RECONSTRUCTION.md        Forensic pixel identification & window table
scripts/
  verify_pixel_match.py          Automated pixel-correlation verifier
```
