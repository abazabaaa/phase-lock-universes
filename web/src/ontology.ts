/**
 * Pure conceptual ontology & optional Calc 2/3 Math Lens for Phase-Lock Universes.
 *
 * Zero DOM or WASM dependencies.
 * Default conceptual surfaces use everyday physical language with zero raw Greek
 * symbols or dynamical-systems jargon; equations and derivatives live strictly
 * inside `describeMathLens`.
 */

export interface ProbeSample {
  /** Natural pace per external kick, normalized to [0, 1]. */
  omega: number;
  /** External pull strength (>= 0). */
  k: number;
  /** Second-harmonic pulse tilt (0 = symmetric pulse). */
  a2: number;
  /** Asymptotic stretch rate (> 0.002 = chaotic/torn, <= 0.002 = settled/locked). */
  lyapunov: number;
  /** Unwrapped average turns per kick. */
  winding: number;
  /** Nearest small-denominator rational numerator p. */
  windingNum: number;
  /** Nearest small-denominator rational denominator q (0 when unresolved). */
  windingDen: number;
  /** Detected repeating cycle length (1..32, or 0 when aperiodic/unresolved). */
  period: number;
  /** Minimum derivative slope around the circle. */
  minSlope: number;
  /** True when minSlope < 0 (the pulse folds the circle back on itself). */
  hasFold: boolean;
  /** True when a tiny pace shift (±0.004) flips between locked and torn regimes. */
  nearCliff: boolean;
  /** True when distinct critical-point tracks settle onto different behaviors. */
  bistable: boolean;
}

export type AccentTone = "ivory" | "amber" | "gold" | "crimson" | "cyan";

export type PullStageId =
  | "free-coasting"
  | "gentle-sync"
  | "critical-edge"
  | "overlapping-pulls"
  | "heavy-folding";

export interface PullStageInfo {
  id: PullStageId;
  label: string;
  summary: string;
  tone: AccentTone;
}

export interface PaceZoneInfo {
  zoneName: string;
  ratioText: string;
  ratioBadge: string;
  paceNote: string;
}

export type ProbeRegimeId = "locked" | "split" | "cliff" | "torn" | "drifting";

export interface ProbeDescription {
  regimeId: ProbeRegimeId;
  badge: string;
  headline: string;
  story: string;
  analogy: string;
  accentTone: AccentTone;
}

export interface MathLensSheet {
  equation: string;
  omegaLabel: string;
  kLabel: string;
  a2Label: string;
  stretchRateLabel: string;
  slopeLabel: string;
  windingLabel: string;
  foldExplanation: string;
}

export type UniversePresetId =
  | "reference"
  | "coasting"
  | "gentle"
  | "critical"
  | "broken-bridge"
  | "deep-storm";

export type CropMode = "reference" | "full";

export interface UniversePreset {
  id: UniversePresetId;
  name: string;
  tagline: string;
  description: string;
  k: number;
  a2: number;
  omMin: number;
  omMax: number;
  thMin: number;
  thMax: number;
  probeOmega: number;
  cropMode: CropMode;
}

export type TapestryLandmarkId =
  | "calm-home-lock"
  | "the-cliff-edge"
  | "crimson-fold"
  | "quarter-turn-spark-island"
  | "split-beat-eyes"
  | "half-beat-bridge";

export interface ZoomRange {
  omMin: number;
  omMax: number;
  thMin: number;
  thMax: number;
}

export interface TapestryLandmark {
  id: TapestryLandmarkId;
  name: string;
  omega: number;
  k: number;
  a2: number;
  zoomRange: ZoomRange;
  conceptualHint: string;
}

/** Shared threshold separating settled/locked columns from torn/chaotic columns. */
export const CHAOS_STRETCH_THRESHOLD = 0.002;

function sanitizeNonNegative(value: number): number {
  return Number.isFinite(value) ? Math.max(0, value) : 0;
}

function wrapUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const wrapped = value % 1;
  return wrapped < 0 ? wrapped + 1 : wrapped;
}

function formatTurns(turns: number): string {
  return turns === 1 ? "1 turn" : `${turns} turns`;
}

function describeNaturalBand(omega: number): string {
  const w = wrapUnit(omega);
  if (w < 0.21) return "Slow-Drift Edge";
  if (w < 0.34) return "Quarter-Turn Corridor";
  if (w < 0.44) return "Third-Beat Corridor";
  if (w <= 0.56) return "Mid-Ring Crossing";
  if (w <= 0.66) return "Two-Thirds Corridor";
  if (w <= 0.79) return "Three-Quarter Corridor";
  return "Full-Turn Return Edge";
}

function describeTiltPhrase(a2: number): string {
  if (!Number.isFinite(a2) || Math.abs(a2) < 0.02) {
    return "";
  }
  const direction = a2 > 0 ? "forward-leaning" : "backward-leaning";
  return ` A ${direction} double-pulse tilt breaks left-right symmetry across the ring.`;
}

function formatFixed(value: number, digits: number): string {
  return Number.isFinite(value) ? value.toFixed(digits) : "unresolved";
}

function formatSigned(value: number, digits: number): string {
  if (!Number.isFinite(value)) return "unresolved";
  const rounded = Object.is(value, -0) ? 0 : value;
  const sign = rounded >= 0 ? "+" : "";
  return `${sign}${rounded.toFixed(digits)}`;
}

/**
 * Classifies Pull Strength into 5 everyday conceptual stages.
 */
export function describePullStage(k: number): PullStageInfo {
  const pull = sanitizeNonNegative(k);

  if (pull < 0.05) {
    return {
      id: "free-coasting",
      label: "Free Coasting",
      summary:
        "No external tug holds the ring—every natural pace glides smoothly at its own steady speed without ever locking in.",
      tone: "cyan",
    };
  }

  if (pull < 0.95) {
    return {
      id: "gentle-sync",
      label: "Gentle Sync",
      summary:
        "A smooth, one-way pull captures nearby paces into clean steady pockets while leaving room to drift smoothly between them.",
      tone: "ivory",
    };
  }

  if (pull <= 1.05) {
    return {
      id: "critical-edge",
      label: "The Critical Edge",
      summary:
        "Sync pockets swell until they touch shoulder to shoulder—the exact threshold just before the pull starts folding the ring back on itself.",
      tone: "gold",
    };
  }

  if (pull < 1.95) {
    return {
      id: "overlapping-pulls",
      label: "Overlapping Pulls",
      summary:
        "The external tug is strong enough to fold the ring backward, causing rival sync pockets to collide and carve crimson storms around surviving calm islands.",
      tone: "amber",
    };
  }

  return {
    id: "heavy-folding",
    label: "Heavy Folding",
    summary:
      "Deep, repeated folding tears wide bridges apart, shrinking calm sync bands into narrow sparks suspended inside bright crimson fold ribbons.",
    tone: "crimson",
  };
}

/**
 * Translates natural pace and observed sync ratio into friendly everyday rhythm language.
 */
export function describePaceZone(
  omega: number,
  k: number,
  windingNum: number,
  windingDen: number,
): PaceZoneInfo {
  const pull = sanitizeNonNegative(k);
  const coasting = pull < 0.05;
  const validRatio =
    Number.isFinite(windingNum) &&
    Number.isFinite(windingDen) &&
    Math.round(windingDen) >= 1;

  if (!validRatio) {
    const zoneName = describeNaturalBand(omega);
    return {
      zoneName,
      ratioText: coasting
        ? "Free Glide (No Pull Lock)"
        : "Unsettled Rhythm (No Simple Ratio)",
      ratioBadge: coasting ? "Coasting" : "Drifting",
      paceNote: coasting
        ? "Coasting without an external pull—the beat advances evenly around the ring at its own natural pace."
        : "The beat wanders around the circle without settling onto a short repeating ratio.",
    };
  }

  const num = Math.round(windingNum);
  const den = Math.round(windingDen);

  if (den === 1) {
    if (num === 0) {
      return {
        zoneName: "Calm Home Lock",
        ratioText: "Steady Beat (0:1)",
        ratioBadge: "0:1",
        paceNote: coasting
          ? "Nearly stationary on the ring with almost zero drift per kick."
          : "Pinned to a single resting spot on the circle—zero net turns per kick.",
      };
    }
    if (num === 1) {
      return {
        zoneName: "Full-Turn Home Lock",
        ratioText: "Steady Beat (1:1)",
        ratioBadge: "1:1",
        paceNote: coasting
          ? "Glides one full revolution per kick without needing an external pull."
          : "Completes exactly one clean turn on every external kick.",
      };
    }
    return {
      zoneName: "Multi-Turn Steady Lock",
      ratioText: `${formatTurns(num)} every kick (${num}:1)`,
      ratioBadge: `${num}:1`,
      paceNote: `Wraps ${num} full turns around the circle on every single kick.`,
    };
  }

  if (den === 2 && num === 1) {
    return {
      zoneName: "Half-Beat Bridge",
      ratioText: "1 turn every 2 kicks (Half-Beat Bridge)",
      ratioBadge: "1:2",
      paceNote: coasting
        ? "Alternates cleanly across opposite sides of the ring every two kicks."
        : "The central two-beat rhythm spanning opposite sides of the ring every two kicks.",
    };
  }

  if (den === 3 && num === 1) {
    return {
      zoneName: "Third-Beat Pocket",
      ratioText: "1 turn every 3 kicks (Third-Beat Pocket)",
      ratioBadge: "1:3",
      paceNote: coasting
        ? "Advances one-third of a turn on each kick in a loose three-step glide."
        : "Steps around the circle in a three-beat cadence—home to the famous split-beat oval eyes.",
    };
  }

  if (den === 3 && num === 2) {
    return {
      zoneName: "Two-Thirds Pocket",
      ratioText: "2 turns every 3 kicks (Two-Thirds Pocket)",
      ratioBadge: "2:3",
      paceNote: coasting
        ? "Advances two-thirds of a turn per kick in a loose three-step glide."
        : "Mirror twin of the third-beat pocket on the faster side of the tapestry.",
    };
  }

  if (den === 4 && num === 1) {
    return {
      zoneName: "Quarter-Turn Island",
      ratioText: "1 turn every 4 kicks (Quarter-Turn Island)",
      ratioBadge: "1:4",
      paceNote: coasting
        ? "Advances one quarter-turn per kick without being captured."
        : "A four-beat pocket forming the crisp diamond-spark island inside the overlap zone.",
    };
  }

  if (den === 4 && num === 3) {
    return {
      zoneName: "Three-Quarter Island",
      ratioText: "3 turns every 4 kicks (Three-Quarter Island)",
      ratioBadge: "3:4",
      paceNote: coasting
        ? "Advances three quarter-turns per kick without being captured."
        : "Mirror twin of the quarter-turn island on the upper half of the tapestry.",
    };
  }

  if (den === 5) {
    return {
      zoneName: "Fifth-Beat Alcove",
      ratioText: `${formatTurns(num)} every 5 kicks (Fifth-Beat Alcove)`,
      ratioBadge: `${num}:5`,
      paceNote: coasting
        ? "Glides through a five-kick pace with zero pull."
        : "A narrow five-beat sync channel tucked between wider rhythm bands.",
    };
  }

  if (den <= 16) {
    return {
      zoneName: `Fine ${den}-Kick Sync Pocket`,
      ratioText: `${formatTurns(num)} every ${den} kicks (${num}:${den})`,
      ratioBadge: `${num}:${den}`,
      paceNote: coasting
        ? `Glides near a ${num}:${den} cadence without locking in.`
        : `A delicate ${den}-beat harmony squeezed between neighboring rhythm zones.`,
    };
  }

  const band = describeNaturalBand(omega);
  return {
    zoneName: band,
    ratioText: "Wandering Cadence (No Simple Lock)",
    ratioBadge: "Wandering",
    paceNote: coasting
      ? "Coasting evenly around the circle with an intricate non-repeating stride."
      : "Wanders cleanly around the ring without locking into a short repeating ratio.",
  };
}

/**
 * Generates a 100% live-derived, zero-jargon narrative for the current probe column.
 */
export function describeProbe(sample: ProbeSample): ProbeDescription {
  const pull = sanitizeNonNegative(sample.k);
  const stage = describePullStage(pull);
  const pace = describePaceZone(
    sample.omega,
    pull,
    sample.windingNum,
    sample.windingDen,
  );
  const tiltPhrase = describeTiltPhrase(sample.a2);
  const hasFiniteStretch = Number.isFinite(sample.lyapunov);
  const isTorn = hasFiniteStretch && sample.lyapunov > CHAOS_STRETCH_THRESHOLD;
  const period =
    Number.isFinite(sample.period) && sample.period > 0
      ? Math.round(sample.period)
      : 0;
  const den =
    Number.isFinite(sample.windingDen) && sample.windingDen > 0
      ? Math.round(sample.windingDen)
      : 0;
  const bistablePhrase = sample.bistable
    ? " Two distinct starting spots settle into rival tracks at this exact pace."
    : "";

  // 1. Free Coasting (zero/negligible pull)
  if (pull < 0.02) {
    return {
      regimeId: "drifting",
      badge: "Free Coasting",
      headline: `Gliding freely through ${pace.zoneName}`,
      story: `With pull strength turned down to zero, the beat simply coasts around the ring (${pace.ratioText}). Nearby starting points keep their exact spacing kick after kick—neither snapping together nor tearing apart.${tiltPhrase}`,
      analogy:
        "Like two joggers pacing each other around a flat circular track with no hills or tailwinds—their gap stays frozen lap after lap.",
      accentTone: "cyan",
    };
  }

  // 2. On the Cliff (regime flip within a hair's breadth in natural pace)
  if (sample.nearCliff) {
    if (isTorn) {
      return {
        regimeId: "cliff",
        badge: "On the Cliff",
        headline: `Just spilled off the edge near ${pace.zoneName}`,
        story: `You are perched right on the turbulent side of a tipping cliff during ${stage.label}. A tiny pace step back snaps the rhythm into a crisp ivory lock, while here competing pulls have already broken it loose into crimson turbulence.${bistablePhrase}${tiltPhrase}`,
        analogy:
          "Like a bicycle wheel slipping just past the rim of a rut—one whisper to the side drops back into a clean groove, while here the handlebars wobble free.",
        accentTone: "gold",
      };
    }

    const cycleNote =
      period > 0
        ? `holding a ${period}-step locked beat`
        : "clinging to a calm rhythm";
    return {
      regimeId: "cliff",
      badge: "On the Cliff",
      headline: `Balanced on a tipping cliff at ${pace.zoneName}`,
      story: `The ring is still ${cycleNote} (${pace.ratioText}), yet sits one hair away from spilling straight into crimson turbulence. Nudging natural pace by a tiny fraction collapses this calm grip.${bistablePhrase}${tiltPhrase}`,
      analogy:
        "Like leaning a chair back to its exact balance point—steady for now, but one fingertip nudge tips it suddenly over the edge.",
      accentTone: "gold",
    };
  }

  // 3. Torn Rhythm (chaotic overlap)
  if (isTorn) {
    const foldDetail =
      stage.id === "heavy-folding"
        ? "Heavy folding repeatedly stretches and creases the ring, creating dense bright ember arcs where scrambled paths pile up."
        : "Neighboring sync pockets overlap and tug against each other, stretching tiny differences wide around the circle before folding them back.";
    return {
      regimeId: "torn",
      badge: "Torn Rhythm",
      headline: `Competing pulls tear the beat near ${pace.zoneName}`,
      story: `${foldDetail} Two nearly identical starting beats separate rapidly even though they feel the exact same kicks.${bistablePhrase}${tiltPhrase}`,
      analogy:
        "Like folding warm taffy again and again—two sprinkles placed side by side end up stretched to opposite ends of the loop within a few pulls.",
      accentTone: "crimson",
    };
  }

  // 4. Drifting Rhythm (non-chaotic, non-repeating smooth glide)
  if (period === 0 && (!sample.hasFold || den === 0 || den > 12)) {
    const stageContext =
      stage.id === "critical-edge"
        ? "Right along the Critical Edge, the pace threads a razor-thin gap between neighboring locked pockets."
        : `Under ${stage.label}, the pull nudges the beat slightly each kick without ever trapping it into a short repeating loop.`;
    return {
      regimeId: "drifting",
      badge: "Drifting Rhythm",
      headline: `Smooth non-repeating drift in ${pace.zoneName}`,
      story: `${stageContext} The track winds densely around the whole circle in clean order, never tearing apart and never repeating exactly.${bistablePhrase}${tiltPhrase}`,
      analogy:
        "Like wrapping thread neatly around a spool when the loop length never divides evenly—every pass lands in a fresh spot without tangling.",
      accentTone: "cyan",
    };
  }

  // 5. Split Beat (period-doubled / subdivided loop before tearing)
  const isSubdivided =
    (den > 0 && period > den) ||
    (period === 0 && sample.hasFold && den > 0 && den <= 12);

  if (isSubdivided) {
    const splitSummary =
      period > 0 && den > 0 && period % den === 0
        ? `Its basic ${den}-kick rhythm has split ${period / den}x into an alternating ${period}-step loop.`
        : period > 0
          ? `The beat has fractured into a high-low ${period}-step repeating loop instead of a single simple track.`
          : `The beat has split through rapid doublings into an intricate multi-step ribbon right on the doorway to tearing.`;

    return {
      regimeId: "split",
      badge: "Split Beat",
      headline: `Rhythm split inside ${pace.zoneName}`,
      story: `Still locked to ${pace.ratioText}, but the pull is strong enough to fork the steady path. ${splitSummary} Nearby beats still converge onto these alternating tracks rather than scattering.${bistablePhrase}${tiltPhrase}`,
      analogy:
        "Like pushing a playground swing slightly too hard—instead of matching every arc identically, it alternates between a higher swing and a lower swing in a steady two-part rhythm.",
      accentTone: "amber",
    };
  }

  // 6. Locked Rhythm (clean steady sync)
  const lockDetail =
    period === 1
      ? "Every kick pulls the cycle straight back to one steady landing spot."
      : `Every kick guides the cycle through a crisp ${period}-step repeating track (${pace.ratioText}).`;
  const islandNote = sample.hasFold
    ? ` Even amidst ${stage.label}, this pocket forms a calm ivory sanctuary where nearby beats lock together tightly.`
    : ` Under ${stage.label}, nearby starting beats quickly snap onto the same steady groove.`;

  return {
    regimeId: "locked",
    badge: "Locked Rhythm",
    headline: `Steady sync on ${pace.zoneName}`,
    story: `${lockDetail}${islandNote}${bistablePhrase}${tiltPhrase}`,
    analogy:
      "Like two grandfather clocks hanging on the same wooden wall—tiny vibrations nudge them until their pendulums tick in crisp lockstep.",
    accentTone: "ivory",
  };
}

/**
 * Optional opt-in Calc 2/3 Math Lens exposing equations, derivative slopes, and exponents.
 * Render ONLY when the learner explicitly enables the Math Lens toggle.
 */
export function describeMathLens(sample: ProbeSample): MathLensSheet {
  const hasTilt = Number.isFinite(sample.a2) && Math.abs(sample.a2) >= 1e-4;
  const equation = hasTilt
    ? "θ_{n+1} = (θ_n + Ω − (K / 2π) sin(2π θ_n) − (a2 / 2π) sin(4π θ_n)) mod 1"
    : "θ_{n+1} = (θ_n + Ω − (K / 2π) sin(2π θ_n)) mod 1";

  const omegaLabel = `Ω = ${formatFixed(sample.omega, 4)} (bare rotation / natural pace per kick)`;

  let kRegime = "critical, K = 1";
  if (!Number.isFinite(sample.k)) {
    kRegime = "unresolved";
  } else if (sample.k < 0.999) {
    kRegime = "subcritical, K < 1";
  } else if (sample.k > 1.001) {
    kRegime = "supercritical, K > 1";
  }
  const kLabel = `K = ${formatFixed(sample.k, 3)} (${kRegime})`;

  const a2Label = hasTilt
    ? `a2 = ${formatSigned(sample.a2, 3)} (2nd-harmonic symmetry-breaking wave tilt)`
    : `a2 = ${formatSigned(Number.isFinite(sample.a2) ? sample.a2 : 0, 3)} (symmetric pure sine pulse)`;

  let stretchRateLabel: string;
  if (!Number.isFinite(sample.lyapunov)) {
    stretchRateLabel = "λ = unresolved (Lyapunov exponent unavailable)";
  } else if (sample.lyapunov > CHAOS_STRETCH_THRESHOLD) {
    stretchRateLabel = `λ = ${formatSigned(sample.lyapunov, 4)} (positive Lyapunov exponent: nearby orbits diverge exponentially)`;
  } else if (sample.lyapunov < -CHAOS_STRETCH_THRESHOLD) {
    stretchRateLabel = `λ = ${formatSigned(sample.lyapunov, 4)} (negative Lyapunov exponent: perturbations contract exponentially into a cycle)`;
  } else {
    stretchRateLabel = `λ = ${formatSigned(sample.lyapunov, 4)} (marginal Lyapunov exponent ≈ 0: quasiperiodic drift or bifurcation boundary)`;
  }

  const derivFormula = hasTilt
    ? "f'(θ) = 1 − K cos(2π θ) − 2 a2 cos(4π θ)"
    : "f'(θ) = 1 − K cos(2π θ)";
  const slopeLabel = `min f'(θ) = ${formatSigned(sample.minSlope, 3)} for ${derivFormula}`;

  const periodText =
    Number.isFinite(sample.period) && sample.period > 0
      ? `period ${Math.round(sample.period)}`
      : "aperiodic / unresolved period";
  let windingLabel: string;
  if (!Number.isFinite(sample.winding)) {
    windingLabel = `W = unresolved (${periodText})`;
  } else if (Number.isFinite(sample.windingDen) && sample.windingDen >= 1) {
    windingLabel = `W = ${sample.winding.toFixed(5)} ≈ ${Math.round(sample.windingNum)}/${Math.round(sample.windingDen)} (${periodText})`;
  } else {
    windingLabel = `W = ${sample.winding.toFixed(5)} (unresolved rational; ${periodText})`;
  }

  let foldExplanation: string;
  if (sample.hasFold || (Number.isFinite(sample.minSlope) && sample.minSlope < 0)) {
    foldExplanation =
      "Since min f'(θ) < 0, the circle map reverses slope on an interval and is no longer invertible (not a diffeomorphism). Critical points where f'(θ) = 0 fold phase intervals onto themselves, letting Arnold tongues overlap and triggering period-doubling and chaos.";
  } else if (Number.isFinite(sample.minSlope) && sample.minSlope <= 0.05) {
    foldExplanation =
      "Since min f'(θ) ≈ 0, the return curve flattens into a horizontal cubic inflection point (at K = 1, a2 = 0, both f'(0) = 0 and f''(0) = 0). Order is still preserved, right on the critical threshold before folding begins.";
  } else {
    foldExplanation =
      "Since f'(θ) > 0 everywhere on [0, 1), the return map is strictly increasing and invertible (a smooth circle diffeomorphism). Circular order is preserved, so Arnold tongues stay disjoint and chaos cannot occur.";
  }

  return {
    equation,
    omegaLabel,
    kLabel,
    a2Label,
    stretchRateLabel,
    slopeLabel,
    windingLabel,
    foldExplanation,
  };
}

/**
 * Six curated explore-each-universe presets spanning free coasting to deep folding.
 */
export const UNIVERSE_PRESETS: readonly UniversePreset[] = [
  {
    id: "reference",
    name: "Reference Tapestry",
    tagline: "Crimson overlap storm with intact central half-beat bridge",
    description:
      "The signature overlapping-pull slice: crisp ivory rhythm arches, oval third-beat eyes, and quarter-turn diamond islands suspended inside glowing crimson fold ribbons.",
    k: 1.3,
    a2: 0,
    omMin: 0.08781,
    omMax: 0.94264,
    thMin: 0,
    thMax: 1,
    probeOmega: 0.5,
    cropMode: "reference",
  },
  {
    id: "coasting",
    name: "Free Coasting",
    tagline: "Zero external pull—every pace glides undisturbed",
    description:
      "Turn pull strength completely off to see a quiet, uncaptured ring where every natural pace advances evenly around the circle with zero sync pockets or storms.",
    k: 0.0,
    a2: 0,
    omMin: 0,
    omMax: 1,
    thMin: 0,
    thMax: 1,
    probeOmega: 0.38,
    cropMode: "full",
  },
  {
    id: "gentle",
    name: "Gentle Sync",
    tagline: "Clean rhythm locks separated by smooth drifting paths",
    description:
      "A moderate external tug carves crisp ivory sync windows without folding the circle—no crimson storms can form yet because rival locks never collide.",
    k: 0.65,
    a2: 0,
    omMin: 0,
    omMax: 1,
    thMin: 0,
    thMax: 1,
    probeOmega: 0.5,
    cropMode: "full",
  },
  {
    id: "critical",
    name: "The Critical Edge",
    tagline: "Sync pockets expand until they touch shoulder to shoulder",
    description:
      "Right at the tipping boundary before folding begins: locked ivory plateaus pack almost the entire spectrum while smooth drifting gaps thin into hairline threads.",
    k: 1.0,
    a2: 0,
    omMin: 0,
    omMax: 1,
    thMin: 0,
    thMax: 1,
    probeOmega: 0.382,
    cropMode: "full",
  },
  {
    id: "broken-bridge",
    name: "Fractured Bridge",
    tagline: "Pull strength breaks the central half-beat bridge apart",
    description:
      "Push past the bridge breaking threshold and watch the once-calm twin central arches split, cascade, and shatter into crimson turbulence right down the middle.",
    k: 1.65,
    a2: 0,
    omMin: 0,
    omMax: 1,
    thMin: 0,
    thMax: 1,
    probeOmega: 0.5,
    cropMode: "full",
  },
  {
    id: "deep-storm",
    name: "Deep Overlap Storm",
    tagline: "Heavy folding weaves intense layered ember ribbons",
    description:
      "Extreme external pull folds the ring deeply over itself, shredding wide calm bands into narrow sparkling slivers across a dense crimson storm.",
    k: 2.4,
    a2: 0,
    omMin: 0,
    omMax: 1,
    thMin: 0,
    thMax: 1,
    probeOmega: 0.34,
    cropMode: "full",
  },
] as const;

export function getUniversePreset(id: string): UniversePreset | undefined {
  return UNIVERSE_PRESETS.find((preset) => preset.id === id);
}

/**
 * Six guided waypoints inside the Reference Tapestry slice.
 */
export const TAPESTRY_LANDMARKS: readonly TapestryLandmark[] = [
  {
    id: "calm-home-lock",
    name: "Calm Home Lock",
    omega: 0.145,
    k: 1.3,
    a2: 0,
    zoomRange: { omMin: 0.08781, omMax: 0.24, thMin: 0, thMax: 1 },
    conceptualHint:
      "A single crisp ivory curve pinned to one resting beat—every kick pulls the ring cleanly back home.",
  },
  {
    id: "the-cliff-edge",
    name: "The Cliff Edge",
    omega: 0.2055,
    k: 1.3,
    a2: 0,
    zoomRange: { omMin: 0.175, omMax: 0.245, thMin: 0, thMax: 1 },
    conceptualHint:
      "Balanced a hair inside the calm home lock—nudging natural pace slightly faster drops straight off the ledge into crimson turbulence.",
  },
  {
    id: "crimson-fold",
    name: "Crimson Fold",
    omega: 0.245,
    k: 1.3,
    a2: 0,
    zoomRange: { omMin: 0.205, omMax: 0.285, thMin: 0, thMax: 1 },
    conceptualHint:
      "Competing pulls fold the circle over itself; glowing diagonal ember ridges trace where folded tracks bunch together.",
  },
  {
    id: "quarter-turn-spark-island",
    name: "Quarter-Turn Spark Island",
    omega: 0.299,
    k: 1.3,
    a2: 0,
    zoomRange: { omMin: 0.268, omMax: 0.33, thMin: 0, thMax: 1 },
    conceptualHint:
      "A four-beat calm island floating inside the crimson storm—zooming in reveals its threads splitting down toward a tiny central spark.",
  },
  {
    id: "split-beat-eyes",
    name: "Split-Beat Eyes",
    omega: 0.363,
    k: 1.3,
    a2: 0,
    zoomRange: { omMin: 0.325, omMax: 0.402, thMin: 0, thMax: 1 },
    conceptualHint:
      "A three-beat sanctuary whose smooth ivory paths open into twin oval eye bubbles—an alternating six-step loop that closes back together.",
  },
  {
    id: "half-beat-bridge",
    name: "Half-Beat Bridge",
    omega: 0.5,
    k: 1.3,
    a2: 0,
    zoomRange: { omMin: 0.42, omMax: 0.58, thMin: 0, thMax: 1 },
    conceptualHint:
      "The broad twin-arch bridge spanning the exact center of the storm—still unbroken here, alternating cleanly across the ring every two kicks.",
  },
] as const;

export function getTapestryLandmark(id: string): TapestryLandmark | undefined {
  return TAPESTRY_LANDMARKS.find((landmark) => landmark.id === id);
}
