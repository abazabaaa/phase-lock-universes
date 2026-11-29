# Phase-Lock Universes — Exact Pixel Reconstruction & Conceptual Ontology Spec

## 1. Pixel-Verified Dynamical System (Reconstructed from `docs/reference_tapestry.jpg`)

Exact system identified from sub-pixel curve & 2D density fitting (`corr = 0.878` on raw 2D log-density):

**Bimodal Supercritical Sine Circle Map (with optional harmonic wave-shape distortion `a2`):**
```
θ_{n+1} = (θ_n + Ω - (K / 2π) * sin(2π θ_n) - (a2 / 2π) * sin(4π θ_n)) mod 1
```
- **Default Reference Tapestry Slice (matches `docs/reference_tapestry.jpg`):**
  - `K = 1.3000` (Pull Strength — supercritical overlap zone `1 < K < √2`)
  - `a2 = 0.0000` (pure symmetric sine pulse; 180° rotational symmetry `(Ω, θ) ↔ (1 - Ω, 1 - θ)`)
  - Default Reference Crop: `Ω ∈ [0.0878, 0.9426]`, `θ ∈ [0.0, 1.0)` (vertical axis: `θ = 1` at top, `θ = 0` at bottom, wrapping continuously!)
  - Full Universe View toggle: `Ω ∈ [0.0, 1.0]`, `θ ∈ [0.0, 1.0)`
  - Initial conditions: **both critical points** `θ_c± = ±arccos(1/K)/(2π)` (for `K > 1`, else `[0.15, 0.65]`) so bistable windows & diagonal critical-point caustic folds match the reference image identically.
  - Transient settle: `>= 1500` iterations (ultra-HD) / `>= 400` (interactive drag preview) so zero stray transient speckles float in black gaps.
  - Exact Reference Palette:
    - Obsidian Charcoal Background: `RGB(17, 16, 14)` (`#11100e`)
    - Rhythm-Locked / Periodic (`λ <= 0.002`): Crisp Ivory-Silver `RGB(172, 169, 164)` → `RGB(232, 228, 222)`
    - Torn Rhythm / Chaotic (`λ > 0.002`): HDR Log-Density Ember-Crimson `RGB(43, 17, 12)` → `RGB(174, 70, 59)` → `RGB(232, 102, 82)` → `RGB(255, 162, 134)` on dense caustic folds.

## 2. Exact Verified Windows at `K = 1.300`
- `0/1` Calm Lock: `Ω ∈ [0.0000, 0.2069]` (Period 1, ends at Saddle-Node Cliff `Ω = K/(2π)`)
- `1/4` Split-Diamond Island: `Ω ∈ [0.2785, 0.3202]` (Winding `1/4`, period `4→8→16→tiny spark→16→8→4`)
- `1/3` Split-Beat Eyes: `Ω ∈ [0.3342, 0.3915]` (Winding `1/3`, period `3→6→3` oval eye-bubbles)
- `1/2` Bridge Across the Storm: `Ω ∈ [0.4403, 0.5597]` (Winding `1/2`, calm unsplit Period 2 because `K < √2 ≈ 1.4142`)
- `2/3`, `3/4`, `1/1`: Exact 180° rotational mirror twins on `Ω ∈ [0.6085, 1.0000]`.

## 3. Conceptual Ontology Layer (College Calc 2/3 Friendly — Zero Default Jargon!)
- **Default UI Abstraction:** Everyday physical/conceptual language ONLY — zero bare Greek floats (`Ω`, `K`, `λ`, `D_KY`) on the primary conceptual surface!
- **Optional "Math Lens (Calc 2/3)" Toggle:** Cleanly reveals underlying equations, `Ω`, `K`, `λ`, winding ratio `p/q`, and derivative slope `f'(θ)` for learners who want to peek under the hood.
- **Conceptual Vocabulary Mapping:**
  - `Ω` → **Natural Pace** (how fast the beat drifts on its own per external kick; e.g., *"Slow Drift"*, *"Quarter-Turn Rhythm"*, *"Half-Beat Bridge"*)
  - `K` → **Pull Strength** (how hard the external pulse tugs the cycle; 5 named conceptual regimes: *Free Coasting*, *Gentle Sync*, *Critical Edge*, *Overlapping Pulls*, *Heavy Folding*)
  - `a2` → **Pulse Tilt** (symmetric wave vs lopsided double-pulse kick)
  - `λ <= 0, period = q` → **Locked Rhythm** (*"Steady Sync — 1 full turn every q kicks"*)
  - `λ <= 0, period = 2q, 4q...` → **Split Beat** (*"Rhythm Doubled — alternating high/low loop before tearing"*)
  - `λ > 0` → **Torn Rhythm (Overlap)** (*"Competing locks pull at once — tiny nudges stretch and fold around the circle"*)
  - Near saddle-node boundary → **On the Cliff** (*"One hair away from spilling into crimson turbulence"*)

## 4. Mandatory QA Hardening Rules (From 3x Blind Astra 6.2 Smoke Test)
1. **Inline SVG favicon** in `index.html` — zero `/favicon.ico` 404 console errors.
2. **100% Live-Derived Captions & Regime Cards** — NEVER leave a stale static narration banner after changing universe, probing, zooming, or resetting.
3. **Distinct Accessible Names & ARIA** — every button, slider, universe tab, and canvas has a clear unique `aria-label` / associated `<label for>` / `aria-pressed` / `title`. Never two identical `"Reset"` buttons (use `"Reset View"` vs `"Reset Universe"`).
4. **Responsive Layout Down to 390×844 & 844×390** — below `960px` width, sidebar stacks cleanly beneath the main viewport (or collapses via a clean toggle) so the primary tapestry ALWAYS gets full usable width and ZERO controls overlap or clip off-screen.
5. **Persistent State (`localStorage` + URL Hash)** — Field Guide discovery progress and Dogfood Bookmarks/Notes persist across page reloads, AND shareable URL hashes restore exact `(K, a2, viewΩ, viewθ, probeΩ, universeId)` on open!
6. **Honest Probe Readouts** — never display fake `0.000` for unresolved/unmeasured states; update Field Guide discoveries immediately even while paused!
