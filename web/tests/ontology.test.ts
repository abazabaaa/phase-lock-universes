import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  BOOKMARKS_STORAGE_KEY,
  DogfoodStore,
  SIM_STATE_BOUNDS,
  decodeStateHash,
  encodeStateHash,
  type SimUrlState,
} from "../src/dogfoodStore";
import {
  FIELD_GUIDE_GOALS,
  FIELD_GUIDE_STORAGE_KEY,
  FieldGuide,
  type StorageLike,
} from "../src/fieldGuide";
import {
  A2_DIGITS,
  A2_STEP,
  GOLDEN_MEAN_OMEGA,
  K_DIGITS,
  K_STEP,
  TAPESTRY_LANDMARKS,
  UNIVERSE_PRESETS,
  computeMinSlope,
  criticalPullForTilt,
  describeMathLens,
  describePaceZone,
  describeProbe,
  describePullStage,
  getTapestryLandmark,
  getUniversePreset,
  type ProbeRegimeId,
  type ProbeSample,
} from "../src/ontology";

function createMemoryStorage(): StorageLike & { dump(): Record<string, string> } {
  const map = new Map<string, string>();
  return {
    getItem(key: string): string | null {
      return map.has(key) ? (map.get(key) ?? null) : null;
    },
    setItem(key: string, value: string): void {
      map.set(key, value);
    },
    removeItem(key: string): void {
      map.delete(key);
    },
    dump(): Record<string, string> {
      return Object.fromEntries(map.entries());
    },
  };
}

function makeProbe(overrides: Partial<ProbeSample> = {}): ProbeSample {
  const k = overrides.k ?? 1.3;
  const a2 = overrides.a2 ?? 0;
  const minSlope = overrides.minSlope ?? computeMinSlope(k, a2);
  const hasFold = overrides.hasFold ?? minSlope < -1e-4;
  return {
    omega: 0.5,
    k,
    a2,
    lyapunov: -0.22,
    winding: 0.5,
    windingNum: 1,
    windingDen: 2,
    period: 2,
    minSlope,
    hasFold,
    nearCliff: false,
    bistable: false,
    ...overrides,
  };
}

const FORBIDDEN_PATTERNS: ReadonlyArray<{ name: string; regex: RegExp }> = [
  { name: "lyapunov", regex: /lyapunov/i },
  { name: "bifurcation", regex: /bifurcation/i },
  { name: "saddle-node", regex: /saddle[- ]node/i },
  { name: "diffeomorphism", regex: /diffeomorphism/i },
  { name: "D_KY", regex: /d_ky/i },
  { name: "arnold", regex: /arnold/i },
  { name: "supercritical", regex: /supercritical/i },
  { name: "caustic", regex: /caustic/i },
  { name: "Greek λ", regex: /λ/ },
  { name: "Greek Ω/ω", regex: /[Ωω]/ },
  { name: "Greek θ", regex: /θ/ },
  { name: "Greek π", regex: /π/ },
  { name: "bare symbol K", regex: /\bK\b/ },
];

function assertZeroJargon(text: string, context: string): void {
  for (const rule of FORBIDDEN_PATTERNS) {
    expect(
      rule.regex.test(text),
      `Forbidden jargon/symbol (${rule.name}) leaked into ${context}: "${text}"`,
    ).toBe(false);
  }
}

describe("Zero-jargon conceptual ontology guardrail", () => {
  it("keeps describePullStage completely free of forbidden jargon across K and tilt values", () => {
    const ks = [
      -1,
      Number.NaN,
      0,
      0.01,
      0.049,
      0.05,
      0.5,
      0.65,
      0.8,
      0.94,
      0.95,
      1.0,
      1.05,
      1.06,
      1.2,
      1.3,
      1.65,
      1.94,
      1.95,
      2.4,
      3.2,
    ];
    for (const a2 of [-0.45, -0.25, 0, 0.25, 0.45]) {
      for (const k of ks) {
        const info = describePullStage(k, a2);
        assertZeroJargon(info.label, `describePullStage(${k}, ${a2}).label`);
        assertZeroJargon(info.summary, `describePullStage(${k}, ${a2}).summary`);
      }
    }
  });

  it("keeps describePaceZone completely free of forbidden jargon across regimes, ratios, and tilts", () => {
    const ratios: Array<[number, number, number]> = [
      [0.12, 0, 1],
      [0.92, 1, 1],
      [0.5, 1, 2],
      [0.363, 1, 3],
      [0.637, 2, 3],
      [0.312, 1, 4],
      [0.701, 3, 4],
      [0.21, 1, 5],
      [0.41, 2, 7],
      [0.38, 5, 13],
      [0.382, 4, 11],
      [0.382, 0, 0],
      [0.618, 13, 21],
    ];
    const regimes: Array<ProbeRegimeId | undefined> = [
      undefined,
      "locked",
      "split",
      "cliff",
      "torn",
      "drifting",
    ];
    for (const k of [0, 0.65, 1.0, 1.3, 1.65, 2.4]) {
      for (const regimeId of regimes) {
        for (const [omega, num, den] of ratios) {
          const pace = describePaceZone(omega, k, num, den, {
            a2: k === 0 ? 0 : 0.2,
            period: regimeId === "split" ? Math.max(4, den * 2) : regimeId === "drifting" ? 0 : den,
            lyapunov: regimeId === "torn" ? 0.18 : regimeId === "drifting" ? 0 : -0.1,
            regimeId,
          });
          const tag = `describePaceZone(${omega}, ${k}, ${num}, ${den}, ${String(regimeId)})`;
          assertZeroJargon(pace.zoneName, `${tag}.zoneName`);
          assertZeroJargon(pace.ratioText, `${tag}.ratioText`);
          assertZeroJargon(pace.ratioBadge, `${tag}.ratioBadge`);
          assertZeroJargon(pace.paceNote, `${tag}.paceNote`);
        }
      }
    }
  });

  it("keeps describeProbe completely free of forbidden jargon across every regime & flag", () => {
    const samples: ProbeSample[] = [
      makeProbe({ k: 0, a2: 0, omega: 0.38, lyapunov: 0, minSlope: 1, hasFold: false, period: 0, windingNum: 5, windingDen: 13 }),
      makeProbe({ k: 0, a2: 0.45, omega: 0.5, lyapunov: -2.3026, minSlope: 0.1, hasFold: false, period: 2, windingNum: 1, windingDen: 2 }),
      makeProbe({ k: 0.65, omega: 0.5, lyapunov: -0.18, minSlope: 0.35, hasFold: false, period: 2, windingNum: 1, windingDen: 2 }),
      makeProbe({ k: 1.0, omega: GOLDEN_MEAN_OMEGA, lyapunov: 0.0008, minSlope: 0, hasFold: false, period: 0, windingNum: 4, windingDen: 11 }),
      makeProbe({ k: 1.0, omega: 0.382, lyapunov: -0.0515, minSlope: 0, hasFold: false, period: 0, windingNum: 4, windingDen: 11 }),
      makeProbe({ k: 1.2, a2: -0.25, omega: 0.5, lyapunov: -0.105, minSlope: 0.14, hasFold: false, period: 2, windingNum: 1, windingDen: 2 }),
      makeProbe({ k: 0.8, a2: 0.45, omega: 0.5, lyapunov: -0.231, minSlope: -0.7, hasFold: true, period: 2, windingNum: 1, windingDen: 2 }),
      makeProbe({ k: 1.3, omega: 0.145, lyapunov: -0.45, period: 1, windingNum: 0, windingDen: 1 }),
      makeProbe({ k: 1.3, omega: 0.2055, lyapunov: -0.02, period: 1, windingNum: 0, windingDen: 1, nearCliff: true }),
      makeProbe({ k: 1.3, omega: 0.2085, lyapunov: 0.09, period: 0, windingNum: 0, windingDen: 0, nearCliff: true }),
      makeProbe({ k: 1.3, omega: 0.242, lyapunov: 0.17, period: 0, windingNum: 2, windingDen: 13, bistable: true }),
      makeProbe({ k: 1.3, omega: 0.363, lyapunov: -0.07, period: 6, windingNum: 1, windingDen: 3 }),
      makeProbe({ k: 1.3, omega: 0.312, lyapunov: -0.528, period: 8, windingNum: 1, windingDen: 4, hasFold: true }),
      makeProbe({ k: 1.3, omega: 0.305, lyapunov: -0.004, period: 0, windingNum: 1, windingDen: 4, hasFold: true }),
      makeProbe({ k: 2.4, omega: 0.34, a2: 0.25, lyapunov: 0.42, period: 0, windingDen: 0, bistable: true }),
      makeProbe({ k: 1.65, omega: 0.5, a2: -0.2, lyapunov: -0.05, period: 4, windingNum: 1, windingDen: 2 }),
    ];

    for (const [idx, sample] of samples.entries()) {
      const desc = describeProbe(sample);
      const tag = `describeProbe(sample[${idx}])`;
      assertZeroJargon(desc.badge, `${tag}.badge`);
      assertZeroJargon(desc.headline, `${tag}.headline`);
      assertZeroJargon(desc.story, `${tag}.story`);
      assertZeroJargon(desc.analogy, `${tag}.analogy`);
    }
  });

  it("keeps UNIVERSE_PRESETS, TAPESTRY_LANDMARKS, and FIELD_GUIDE_GOALS completely jargon-free", () => {
    for (const preset of UNIVERSE_PRESETS) {
      assertZeroJargon(preset.name, `preset[${preset.id}].name`);
      assertZeroJargon(preset.tagline, `preset[${preset.id}].tagline`);
      assertZeroJargon(preset.description, `preset[${preset.id}].description`);
    }
    for (const landmark of TAPESTRY_LANDMARKS) {
      assertZeroJargon(landmark.name, `landmark[${landmark.id}].name`);
      assertZeroJargon(landmark.shortLabel, `landmark[${landmark.id}].shortLabel`);
      assertZeroJargon(
        landmark.conceptualHint,
        `landmark[${landmark.id}].conceptualHint`,
      );
    }
    const guide = new FieldGuide(createMemoryStorage());
    for (const goal of FIELD_GUIDE_GOALS) {
      assertZeroJargon(goal.title, `fieldGuide[${goal.id}].title`);
      assertZeroJargon(goal.prompt, `fieldGuide[${goal.id}].prompt`);
      assertZeroJargon(goal.hint, `fieldGuide[${goal.id}].hint`);
    }
    for (const item of guide.items) {
      assertZeroJargon(item.title, `fieldGuideItem[${item.id}].title`);
      assertZeroJargon(item.prompt, `fieldGuideItem[${item.id}].prompt`);
      assertZeroJargon(item.hint, `fieldGuideItem[${item.id}].hint`);
    }
  });
});

describe("Conceptual ontology stages, pace zones, probes, presets, and landmarks", () => {
  it("places the Critical Edge at the onset of folding across the tilt slider", () => {
    for (const tilt of [-0.45, -0.25, -1 / 6, -0.15, 0, 0.12, 0.45]) {
      const edge = criticalPullForTilt(tilt);
      expect(computeMinSlope(edge, tilt)).toBeCloseTo(0, 12);
      expect(computeMinSlope(edge - K_STEP, tilt)).toBeGreaterThan(0);
      expect(computeMinSlope(edge + K_STEP, tilt)).toBeLessThan(0);
    }
  });

  it("classifies Pull Strength into all 5 named conceptual stages and respects tilt-aware folding", () => {
    expect(describePullStage(0.0).label).toBe("Free Coasting");
    expect(describePullStage(0.0).tone).toBe("cyan");

    expect(describePullStage(0.65).label).toBe("Gentle Sync");
    expect(describePullStage(0.65).tone).toBe("ivory");

    expect(describePullStage(1.0).label).toBe("The Critical Edge");
    expect(describePullStage(1.0).tone).toBe("gold");

    expect(describePullStage(1.3).label).toBe("Overlapping Pulls");
    expect(describePullStage(1.3).tone).toBe("amber");
    expect(describePullStage(1.65).label).toBe("Overlapping Pulls");

    expect(describePullStage(2.4).label).toBe("Heavy Folding");
    expect(describePullStage(2.4).tone).toBe("crimson");

    // Tilt-aware folding regression checks (QA2 #8, QA3):
    // K = 1.2, a2 = -0.25 -> exact minSlope = +0.14 (smooth, NOT folded!)
    expect(computeMinSlope(1.2, -0.25)).toBeCloseTo(0.14, 10);
    expect(describePullStage(1.2, -0.25).id).toBe("gentle-sync");
    expect(describePullStage(1.2, -0.25, 0.14).label).toBe("Gentle Sync");

    // K = 0.8, a2 = +0.45 -> exact minSlope = -0.70 (folded!)
    expect(computeMinSlope(0.8, 0.45)).toBeCloseTo(-0.7, 10);
    expect(describePullStage(0.8, 0.45).id).toBe("overlapping-pulls");
    expect(describePullStage(0.8, 0.45, -0.7).label).toBe("Overlapping Pulls");

    // K = 0.65, a2 = +0.45 -> exact minSlope = -0.55 (folded!)
    expect(computeMinSlope(0.65, 0.45)).toBeCloseTo(-0.55, 10);
    expect(describePullStage(0.65, 0.45).id).toBe("overlapping-pulls");

    // K = 0, a2 = +0.45 -> active tilt is NOT Free Coasting (minSlope = +0.10 -> Gentle Sync)
    expect(computeMinSlope(0, 0.45)).toBeCloseTo(0.1, 10);
    expect(describePullStage(0, 0.45).id).toBe("gentle-sync");
  });

  it("produces coherent pace zone and ratio descriptions across locks, splits, chaos, and coasting", () => {
    expect(describePaceZone(0.14, 1.3, 0, 1).ratioText).toBe("Steady Beat (0:1)");
    expect(describePaceZone(0.5, 1.3, 1, 2).ratioText).toBe(
      "1 turn every 2 kicks (Half-Beat Bridge)",
    );
    expect(describePaceZone(0.363, 1.3, 1, 3).ratioText).toBe(
      "1 turn every 3 kicks (Third-Beat Pocket)",
    );
    expect(describePaceZone(0.312, 1.3, 1, 4).ratioText).toBe(
      "1 turn every 4 kicks (Quarter-Turn Island)",
    );
    expect(describePaceZone(GOLDEN_MEAN_OMEGA, 1.0, 0, 0).ratioBadge).toBe("Drifting");

    // QA1/QA3: Neutral Free Coasting (K=0, a2=0) NEVER reports a fake 5:13 sync pocket
    const coastingPace = describePaceZone(0.38, 0, 5, 13, { a2: 0, period: 0, lyapunov: 0 });
    expect(coastingPace.ratioBadge).toBe("Free Drift");
    expect(coastingPace.ratioText).not.toContain("5:13");
    expect(coastingPace.zoneName).not.toContain("13-Kick");
    expect(coastingPace.paceNote).not.toContain("5:13");

    // QA1: Torn chaos (e.g. Crimson Fold) NEVER calls it "A delicate 13-beat harmony" or badge "2:13"
    const tornPace = describePaceZone(0.242, 1.3, 2, 13, {
      a2: 0,
      period: 0,
      lyapunov: 0.1704,
      regimeId: "torn",
    });
    expect(tornPace.ratioBadge).toBe("Torn");
    expect(tornPace.paceNote).toContain("Torn overlap zone");
    expect(tornPace.paceNote).not.toContain("13-beat");

    // Turbulent side of cliff (nearCliff && lyapunov > 0.002) also avoids fake harmony text
    const cliffTornPace = describePaceZone(0.245, 1.3, 2, 13, {
      a2: 0,
      period: 0,
      lyapunov: 0.1405,
      regimeId: "cliff",
    });
    expect(cliffTornPace.ratioBadge).toBe("Torn");
    expect(cliffTornPace.paceNote).toContain("Torn overlap zone");

    // QA1: Split Fractured Bridge (1:2 period-4) explicitly explains the 4-beat doubled loop
    const splitBridgePace = describePaceZone(0.5, 1.65, 1, 2, {
      a2: 0,
      period: 4,
      lyapunov: -0.5846,
      regimeId: "split",
    });
    expect(splitBridgePace.ratioBadge).toBe("1:2");
    expect(splitBridgePace.paceNote).toContain("4-beat doubled loop");
    expect(splitBridgePace.paceNote).not.toContain("every two kicks");

    // QA1: Split 1:4 Island (1:4 period-8) explicitly explains the 8-beat doubled loop
    const splitIslandPace = describePaceZone(0.312, 1.3, 1, 4, {
      a2: 0,
      period: 8,
      lyapunov: -0.528,
      regimeId: "split",
    });
    expect(splitIslandPace.ratioBadge).toBe("1:4");
    expect(splitIslandPace.paceNote).toContain("an 8-beat loop");

    // QA1: Smooth non-repeating drift at Critical Edge NEVER claims a fake 4:11 harmony
    const criticalDriftPace = describePaceZone(GOLDEN_MEAN_OMEGA, 1.0, 4, 11, {
      a2: 0,
      period: 0,
      lyapunov: 0.00082,
      regimeId: "drifting",
    });
    expect(criticalDriftPace.ratioBadge).toBe("Drifting");
    expect(criticalDriftPace.paceNote).not.toContain("11-beat");
  });

  it("derives live regime cards accurately across all regimes, including Long-Cycle Lock and Zero-Pull+Tilt", () => {
    const locked = describeProbe(
      makeProbe({ omega: 0.5, k: 1.3, lyapunov: -0.2, period: 2, windingNum: 1, windingDen: 2 }),
    );
    expect(locked.regimeId).toBe("locked");
    expect(locked.accentTone).toBe("ivory");
    expect(locked.headline).toContain("Half-Beat Bridge");

    const split = describeProbe(
      makeProbe({ omega: 0.363, k: 1.3, lyapunov: -0.06, period: 6, windingNum: 1, windingDen: 3 }),
    );
    expect(split.regimeId).toBe("split");
    expect(split.accentTone).toBe("amber");
    expect(split.story).toContain("2x");
    expect(split.story).toContain("6-step");

    const cliffCalm = describeProbe(
      makeProbe({ omega: 0.2055, k: 1.3, lyapunov: -0.02, period: 1, windingNum: 0, windingDen: 1, nearCliff: true }),
    );
    const cliffTorn = describeProbe(
      makeProbe({ omega: 0.2085, k: 1.3, lyapunov: 0.08, period: 0, windingNum: 0, windingDen: 0, nearCliff: true }),
    );
    expect(cliffCalm.regimeId).toBe("cliff");
    expect(cliffCalm.accentTone).toBe("gold");
    expect(cliffTorn.regimeId).toBe("cliff");
    expect(cliffTorn.accentTone).toBe("gold");
    expect(cliffCalm.story).not.toBe(cliffTorn.story);

    const torn = describeProbe(
      makeProbe({ omega: 0.242, k: 1.3, lyapunov: 0.17, period: 0, windingNum: 2, windingDen: 13 }),
    );
    expect(torn.regimeId).toBe("torn");
    expect(torn.accentTone).toBe("crimson");
    expect(torn.headline).not.toContain("13-Kick");

    // QA3: period === 0 AND lyapunov < -0.005 (e.g. old 0.382 15/41 cycle) MUST be "Long-Cycle Lock", NEVER "never repeats"!
    const longCycle = describeProbe(
      makeProbe({
        omega: 0.382,
        k: 1.0,
        a2: 0,
        lyapunov: -0.0515,
        period: 0,
        windingNum: 4,
        windingDen: 11,
        hasFold: false,
        minSlope: 0,
      }),
    );
    expect(longCycle.regimeId).toBe("locked");
    expect(longCycle.badge).toBe("Long-Cycle Lock");
    expect(longCycle.headline.toLowerCase()).toContain("long repeating rhythm");
    expect(longCycle.story.toLowerCase()).not.toContain("never repeat");

    // Smooth non-repeating drift ONLY when period === 0 AND |lyapunov| <= 0.005
    const drifting = describeProbe(
      makeProbe({
        omega: GOLDEN_MEAN_OMEGA,
        k: 1.0,
        a2: 0,
        lyapunov: 0.00082,
        period: 0,
        windingNum: 4,
        windingDen: 11,
        hasFold: false,
        minSlope: 0,
      }),
    );
    expect(drifting.regimeId).toBe("drifting");
    expect(drifting.accentTone).toBe("cyan");
    expect(drifting.headline).not.toContain("11-Kick");

    // QA2 #9 & QA3: Zero pull (K=0) with active tilt (a2=+0.45) is NOT neutral Free Coasting!
    const zeroPullTilted = describeProbe(
      makeProbe({
        omega: 0.5,
        k: 0,
        a2: 0.45,
        lyapunov: -2.3026,
        period: 2,
        windingNum: 1,
        windingDen: 2,
        minSlope: 0.1,
        hasFold: false,
      }),
    );
    expect(zeroPullTilted.regimeId).toBe("locked");
    expect(zeroPullTilted.badge).toBe("Locked Rhythm");
    expect(zeroPullTilted.story).not.toContain("exact spacing");

    const zeroPullTilted5 = describeProbe(
      makeProbe({
        omega: 0.38,
        k: 0,
        a2: 0.45,
        lyapunov: -0.1725,
        period: 5,
        windingNum: 2,
        windingDen: 5,
        minSlope: 0.1,
        hasFold: false,
      }),
    );
    expect(zeroPullTilted5.regimeId).toBe("locked");
    expect(zeroPullTilted5.story).not.toContain("exact spacing");

    // Neutral Free Coasting (K=0, a2=0) never reports fake 5:13 pocket
    const neutralCoast = describeProbe(
      makeProbe({
        omega: 0.38,
        k: 0,
        a2: 0,
        lyapunov: 0,
        period: 0,
        windingNum: 5,
        windingDen: 13,
        minSlope: 1,
        hasFold: false,
      }),
    );
    expect(neutralCoast.badge).toBe("Free Coasting");
    expect(neutralCoast.headline).not.toContain("13-Kick");
    expect(neutralCoast.story).not.toContain("5:13");
    expect(neutralCoast.story).not.toContain("5 turns every 13 kicks");

    // Verify dynamic narration responds to bistability and pulse tilt (never static)
    const tiltedBistable = describeProbe(
      makeProbe({ omega: 0.242, k: 1.3, a2: 0.25, lyapunov: 0.22, period: 0, windingDen: 0, bistable: true }),
    );
    expect(tiltedBistable.story).not.toBe(torn.story);
    expect(tiltedBistable.story).toContain("rival tracks");
    expect(tiltedBistable.story).toContain("double-pulse tilt");
  });

  it("exports all 6 exact UNIVERSE_PRESETS and 6 TAPESTRY_LANDMARKS with consistent shortLabels", () => {
    expect(UNIVERSE_PRESETS).toHaveLength(6);
    const ref = getUniversePreset("reference");
    expect(ref).toBeDefined();
    expect(ref?.name).toBe("Reference Tapestry");
    expect(ref?.k).toBe(1.3);
    expect(ref?.a2).toBe(0);
    expect(ref?.omMin).toBeCloseTo(0.08781, 5);
    expect(ref?.omMax).toBeCloseTo(0.94264, 5);
    expect(ref?.thMin).toBe(0);
    expect(ref?.thMax).toBe(1);
    expect(ref?.probeOmega).toBe(0.5);
    expect(ref?.cropMode).toBe("reference");

    expect(getUniversePreset("coasting")?.k).toBe(0);
    expect(getUniversePreset("gentle")?.k).toBe(0.65);
    expect(getUniversePreset("critical")?.k).toBe(1.0);
    // True golden mean (3 - sqrt(5))/2, NOT 0.382 periodic tongue!
    expect(getUniversePreset("critical")?.probeOmega).toBeCloseTo(
      (3 - Math.sqrt(5)) / 2,
      12,
    );
    expect(getUniversePreset("broken-bridge")?.k).toBe(1.65);
    expect(getUniversePreset("deep-storm")?.k).toBe(2.4);

    expect(TAPESTRY_LANDMARKS).toHaveLength(6);
    const expectedNames = [
      "Calm Home Lock",
      "The Cliff Edge",
      "Crimson Fold",
      "Quarter-Turn Spark Island",
      "Split-Beat Eyes",
      "Half-Beat Bridge",
    ];
    const expectedShortLabels = [
      "Calm Lock",
      "Cliff Edge",
      "Crimson Fold",
      "1:4 Island",
      "1:3 Eyes",
      "1:2 Bridge",
    ];
    expect(TAPESTRY_LANDMARKS.map((l) => l.name)).toEqual(expectedNames);
    expect(TAPESTRY_LANDMARKS.map((l) => l.shortLabel)).toEqual(expectedShortLabels);
    for (const lm of TAPESTRY_LANDMARKS) {
      expect(lm.k).toBe(1.3);
      expect(lm.omega).toBeGreaterThanOrEqual(0.08781);
      expect(lm.omega).toBeLessThanOrEqual(0.94264);
      expect(lm.zoomRange.omMin).toBeLessThan(lm.omega);
      expect(lm.zoomRange.omMax).toBeGreaterThan(lm.omega);
      expect(lm.zoomRange.thMin).toBeGreaterThanOrEqual(0);
      expect(lm.zoomRange.thMax).toBeLessThanOrEqual(1);
    }
    expect(getTapestryLandmark("quarter-turn-spark-island")?.omega).toBeCloseTo(
      0.312,
      3,
    );
    expect(getTapestryLandmark("crimson-fold")?.omega).toBeCloseTo(0.242, 3);

    // Every Field Guide hint referencing waypoints matches exact visible short labels
    const allGuideHints = FIELD_GUIDE_GOALS.map((g) => g.hint).join(" ");
    for (const shortLabel of expectedShortLabels) {
      expect(allGuideHints).toContain(shortLabel);
    }
  });
});

describe("Optional Calc 2/3 Math Lens (describeMathLens)", () => {
  it("exposes accurate equations, derivative slopes, tilt-aware criticality, and explicit signs", () => {
    const superSample = makeProbe({
      omega: 0.242,
      k: 1.3,
      a2: 0,
      lyapunov: 0.2145,
      winding: 0.23142,
      windingNum: 2,
      windingDen: 13,
      period: 0,
      minSlope: -0.3,
      hasFold: true,
    });
    const sheet = describeMathLens(superSample);
    expect(sheet.equation).toContain("sin(2π θ_n)");
    expect(sheet.equation).not.toContain("sin(4π θ_n)");
    expect(sheet.omegaLabel).toContain("Ω = 0.2420");
    expect(sheet.kLabel).toContain("K = 1.300");
    expect(sheet.kLabel).toContain("supercritical");
    expect(sheet.stretchRateLabel).toContain("λ = +0.2145");
    expect(sheet.stretchRateLabel).toContain("Lyapunov");
    expect(sheet.slopeLabel).toContain("min f'(θ) = -0.300");
    expect(sheet.foldExplanation).toContain("min f'(θ) < 0");
    expect(sheet.foldExplanation).toContain("Arnold tongues");

    const tiltedSub = makeProbe({
      omega: 0.5,
      k: 0.65,
      a2: -0.15,
      lyapunov: -0.3125,
      winding: 0.5,
      windingNum: 1,
      windingDen: 2,
      period: 2,
      minSlope: 0.25,
      hasFold: false,
    });
    const subSheet = describeMathLens(tiltedSub);
    expect(subSheet.equation).toContain("sin(4π θ_n)");
    expect(subSheet.a2Label).toContain("a2 = -0.150");
    expect(subSheet.kLabel).toContain("subcritical");
    expect(subSheet.stretchRateLabel).toContain("λ = -0.3125");
    expect(subSheet.slopeLabel).toContain("min f'(θ) = +0.250");
    expect(subSheet.slopeLabel).toContain("2 a2 cos(4π θ)");
    expect(subSheet.windingLabel).toContain("1/2");
    expect(subSheet.windingLabel).toContain("period 2");
    expect(subSheet.foldExplanation).toContain("diffeomorphism");

    // QA2 #8: K=1.2, a2=-0.25, minSlope=+0.14 is SMOOTH -> subcritical, NEVER supercritical!
    const tiltedSmoothAboveOne = describeMathLens(
      makeProbe({
        omega: 0.5,
        k: 1.2,
        a2: -0.25,
        lyapunov: -0.105,
        minSlope: 0.14,
        hasFold: false,
      }),
    );
    expect(tiltedSmoothAboveOne.kLabel).toContain("subcritical");
    expect(tiltedSmoothAboveOne.kLabel).not.toContain("supercritical");
    expect(tiltedSmoothAboveOne.foldExplanation).toContain("diffeomorphism");

    // QA2 #8 & QA3: K=0.8, a2=+0.45, minSlope=-0.70 and K=0.65, a2=+0.45, minSlope=-0.55 are FOLDED -> supercritical, NEVER subcritical!
    const tiltedFoldedBelowOne = describeMathLens(
      makeProbe({
        omega: 0.5,
        k: 0.8,
        a2: 0.45,
        lyapunov: -0.231,
        minSlope: -0.7,
        hasFold: true,
      }),
    );
    expect(tiltedFoldedBelowOne.kLabel).toContain("supercritical");
    expect(tiltedFoldedBelowOne.kLabel).not.toContain("subcritical");
    expect(tiltedFoldedBelowOne.foldExplanation).toContain("min f'(θ) < 0");

    const gentleTiltedFolded = describeMathLens(
      makeProbe({
        omega: 0.5,
        k: 0.65,
        a2: 0.45,
        lyapunov: -0.443,
        minSlope: -0.55,
        hasFold: true,
      }),
    );
    expect(gentleTiltedFolded.kLabel).toContain("supercritical");
    expect(gentleTiltedFolded.kLabel).not.toContain("subcritical");

    // Free Coasting K=0, a2=0 reports pure W = Ω without fake 5/13
    const coastSheet = describeMathLens(
      makeProbe({
        omega: 0.38,
        k: 0,
        a2: 0,
        lyapunov: 0,
        winding: 0.38,
        windingNum: 5,
        windingDen: 13,
        period: 0,
        minSlope: 1,
        hasFold: false,
      }),
    );
    expect(coastSheet.windingLabel).toContain("0.38000");
    expect(coastSheet.windingLabel).not.toContain("5/13");

    const criticalSheet = describeMathLens(
      makeProbe({ k: 1.0, a2: 0, minSlope: 0, hasFold: false, lyapunov: 0 }),
    );
    expect(criticalSheet.kLabel).toContain("critical, K = 1");
    expect(criticalSheet.foldExplanation).toContain("cubic inflection");
  });

  it("distinguishes the untilted slider steps immediately above and below the critical pull", () => {
    const label = (k: number) => describeMathLens(makeProbe({ k, a2: 0, minSlope: 1 - k, hasFold: k > 1 }));
    expect(label(1 - K_STEP).kLabel).toContain("subcritical, K < 1");
    expect(label(1 - K_STEP).foldExplanation).toContain("strictly increasing");
    expect(label(1 + K_STEP).kLabel).toContain("supercritical, K > 1");
  });

  it("reports unresolved metrics honestly without fabricating 0.000", () => {
    const unresolved = describeMathLens(
      makeProbe({
        lyapunov: Number.NaN,
        winding: Number.NaN,
        minSlope: Number.NaN,
        period: 0,
        windingDen: 0,
      }),
    );
    expect(unresolved.stretchRateLabel).toContain("unresolved");
    expect(unresolved.windingLabel).toContain("unresolved");
    expect(unresolved.slopeLabel).toContain("unresolved");
  });
});

describe("FieldGuide milestones, false-positive guard & cross-tab persistence", () => {
  it("unlocks all 5 milestones strictly when physical conditions hold, even while paused", () => {
    const storage = createMemoryStorage();
    const guide = new FieldGuide(storage, () => "2026-11-28T20:00:00.000Z");

    expect(guide.completedCount).toBe(0);
    expect(guide.totalCount).toBe(5);

    // 1. calm-bridge: negative checks (k=0 coasting, 1:3 lock, split period=4)
    guide.evaluate({
      probe: makeProbe({ k: 0, lyapunov: 0, windingNum: 1, windingDen: 2, period: 2, hasFold: false }),
      zoom: 1,
      paused: true,
    });
    guide.evaluate({
      probe: makeProbe({ k: 1.3, omega: 0.363, lyapunov: -0.1, windingNum: 1, windingDen: 3, period: 3 }),
      zoom: 1,
      paused: true,
    });
    guide.evaluate({
      probe: makeProbe({ k: 1.45, omega: 0.5, lyapunov: -0.04, windingNum: 1, windingDen: 2, period: 4 }),
      zoom: 1,
      paused: true,
    });
    expect(guide.isCompleted("calm-bridge")).toBe(false);

    // Positive calm-bridge while paused
    const r1 = guide.evaluate({
      probe: makeProbe({ k: 1.3, omega: 0.5, lyapunov: -0.22, windingNum: 1, windingDen: 2, period: 2 }),
      zoom: 1,
      paused: true,
    });
    expect(r1.newlyCompleted).toContain("calm-bridge");
    expect(guide.isCompleted("calm-bridge")).toBe(true);

    // 2. cliff-edge via nearCliff
    const r2 = guide.evaluate({
      probe: makeProbe({ k: 1.3, omega: 0.2055, lyapunov: -0.02, windingNum: 0, windingDen: 1, period: 1, nearCliff: true }),
      zoom: 1,
      paused: true,
    });
    expect(r2.newlyCompleted).toEqual(["cliff-edge"]);

    // 3. hidden-island: negative checks (zoom < 3, windingDen < 3, subcritical, chaotic)
    guide.evaluate({
      probe: makeProbe({ k: 1.3, omega: 0.312, lyapunov: -0.08, windingNum: 1, windingDen: 4, period: 8, hasFold: true }),
      zoom: 2.5,
      paused: true,
    });
    guide.evaluate({
      probe: makeProbe({ k: 1.3, omega: 0.5, lyapunov: -0.2, windingNum: 1, windingDen: 2, period: 2, hasFold: true }),
      zoom: 5,
      paused: true,
    });
    guide.evaluate({
      probe: makeProbe({ k: 0.65, omega: 0.333, lyapunov: -0.1, windingNum: 1, windingDen: 3, period: 3, hasFold: false }),
      zoom: 5,
      paused: true,
    });
    guide.evaluate({
      probe: makeProbe({ k: 1.3, omega: 0.242, lyapunov: 0.19, windingNum: 1, windingDen: 4, period: 0, hasFold: true }),
      zoom: 5,
      paused: true,
    });
    expect(guide.isCompleted("hidden-island")).toBe(false);
    // Above visited both k=1.3 (folded) and k=0.65 (non-zero smooth subcritical), unlocking critical-crossing!
    expect(guide.isCompleted("critical-crossing")).toBe(true);

    // Positive hidden-island at zoom >= 3 inside crimson storm
    const r3 = guide.evaluate({
      probe: makeProbe({ k: 1.3, omega: 0.312, lyapunov: -0.528, windingNum: 1, windingDen: 4, period: 8, hasFold: true }),
      zoom: 3.2,
      paused: true,
    });
    expect(r3.newlyCompleted).toEqual(["hidden-island"]);

    // 5. shatter-bridge: negative checks (k < 1.5, omega outside 0.44..0.56, unbroken period=2)
    guide.evaluate({
      probe: makeProbe({ k: 1.48, omega: 0.5, lyapunov: 0.1, period: 0, windingDen: 0 }),
      zoom: 1,
      paused: true,
    });
    guide.evaluate({
      probe: makeProbe({ k: 1.65, omega: 0.35, lyapunov: 0.2, period: 0, windingDen: 0 }),
      zoom: 1,
      paused: true,
    });
    guide.evaluate({
      probe: makeProbe({ k: 1.55, omega: 0.5, lyapunov: -0.1, period: 2, windingNum: 1, windingDen: 2 }),
      zoom: 1,
      paused: true,
    });
    expect(guide.isCompleted("shatter-bridge")).toBe(false);

    // Positive shatter-bridge (split center at K >= 1.50)
    const r5 = guide.evaluate({
      probe: makeProbe({ k: 1.55, omega: 0.5, lyapunov: -0.03, period: 4, windingNum: 1, windingDen: 2 }),
      zoom: 1,
      paused: true,
    });
    expect(r5.newlyCompleted).toEqual(["shatter-bridge"]);
    expect(r5.completedCount).toBe(5);
    expect(r5.allCompleted).toBe(true);

    // Reload persistence check
    expect(storage.getItem(FIELD_GUIDE_STORAGE_KEY)).not.toBeNull();
    const reloaded = new FieldGuide(storage);
    expect(reloaded.completedCount).toBe(5);
    expect(reloaded.items.every((item) => item.completed)).toBe(true);

    // Reset clears memory and storage
    const afterReset = reloaded.reset();
    expect(afterReset.completedCount).toBe(0);
    expect(storage.getItem(FIELD_GUIDE_STORAGE_KEY)).toBeNull();
  });

  it("does NOT falsely unlock critical-crossing on Reference Tapestry -> Free Coasting without visiting Gentle Sync (QA1)", () => {
    const guide = new FieldGuide(createMemoryStorage());

    // Start on 1:2 Bridge (K = 1.30, folded)
    guide.evaluate({
      probe: makeProbe({ k: 1.3, a2: 0, omega: 0.5, lyapunov: -0.185, period: 2, windingNum: 1, windingDen: 2, hasFold: true }),
      zoom: 1,
      paused: true,
    });
    // Jump directly to Free Coasting (K = 0, a2 = 0)
    guide.evaluate({
      probe: makeProbe({ k: 0, a2: 0, omega: 0.38, lyapunov: 0, period: 0, windingNum: 5, windingDen: 13, minSlope: 1, hasFold: false }),
      zoom: 1,
      paused: true,
    });
    expect(guide.isCompleted("critical-crossing")).toBe(false);

    // Visiting Gentle Sync (non-zero smooth subcritical K = 0.65) NOW unlocks critical-crossing!
    const res = guide.evaluate({
      probe: makeProbe({ k: 0.65, a2: 0, omega: 0.5, lyapunov: -0.2, period: 2, windingNum: 1, windingDen: 2, minSlope: 0.35, hasFold: false }),
      zoom: 1,
      paused: true,
    });
    expect(res.newlyCompleted).toContain("critical-crossing");
    expect(guide.isCompleted("critical-crossing")).toBe(true);
  });

  it("supports tilt-driven critical-crossing from smooth tilted to folded tilted regime", () => {
    const guide = new FieldGuide(createMemoryStorage());
    guide.evaluate({
      probe: makeProbe({ k: 1.2, a2: -0.25, omega: 0.5, lyapunov: -0.105, period: 2, minSlope: 0.14, hasFold: false }),
      zoom: 1,
    });
    expect(guide.isCompleted("critical-crossing")).toBe(false);

    const res = guide.evaluate({
      probe: makeProbe({ k: 0.8, a2: 0.45, omega: 0.5, lyapunov: -0.231, period: 2, minSlope: -0.7, hasFold: true }),
      zoom: 1,
    });
    expect(res.newlyCompleted).toContain("critical-crossing");
  });

  it("preserves sibling-tab completions via cross-tab storage union and syncFromStorage (QA3)", () => {
    const sharedStorage = createMemoryStorage();
    const tabA = new FieldGuide(sharedStorage, () => "2026-11-28T20:01:00.000Z");
    const tabB = new FieldGuide(sharedStorage, () => "2026-11-28T20:02:00.000Z");

    // Tab A discovers hidden-island
    tabA.evaluate({
      probe: makeProbe({ k: 1.3, omega: 0.312, lyapunov: -0.528, period: 8, windingNum: 1, windingDen: 4, hasFold: true }),
      zoom: 14,
    });
    expect(tabA.isCompleted("hidden-island")).toBe(true);

    // Tab B (stale in memory) discovers shatter-bridge; MUST NOT wipe Tab A's hidden-island!
    const bResult = tabB.evaluate({
      probe: makeProbe({ k: 1.65, omega: 0.5, lyapunov: -0.58, period: 4, windingNum: 1, windingDen: 2, hasFold: true }),
      zoom: 1,
    });
    expect(bResult.newlyCompleted).toEqual(["shatter-bridge"]);
    expect(tabB.isCompleted("hidden-island")).toBe(true);
    expect(tabB.isCompleted("shatter-bridge")).toBe(true);
    expect(tabB.completedCount).toBe(2);

    // Tab A syncs on storage event and immediately sees both discoveries
    const syncedA = tabA.syncFromStorage();
    expect(syncedA.completedCount).toBe(2);
    expect(tabA.isCompleted("hidden-island")).toBe(true);
    expect(tabA.isCompleted("shatter-bridge")).toBe(true);

    // Fresh reload sees both
    const reloaded = new FieldGuide(sharedStorage);
    expect(reloaded.completedCount).toBe(2);

    // Reset in Tab A propagates cleanly to Tab B via syncFromStorage()
    tabA.reset();
    const syncedB = tabB.syncFromStorage();
    expect(syncedB.completedCount).toBe(0);
    expect(tabB.isCompleted("shatter-bridge")).toBe(false);
  });

  it("unlocks cliff-edge on direct locked-to-crimson step and ignores cross-universe jumps", () => {
    const guide = new FieldGuide(createMemoryStorage());

    // Jumping from gentle (k=0.65) to deep storm (k=2.40) must NOT falsely unlock cliff-edge
    guide.evaluate({
      probe: makeProbe({ k: 0.65, omega: 0.5, lyapunov: -0.2, period: 2, hasFold: false }),
      zoom: 1,
    });
    guide.evaluate({
      probe: makeProbe({ k: 2.4, omega: 0.34, lyapunov: 0.45, period: 0, nearCliff: false }),
      zoom: 1,
    });
    expect(guide.isCompleted("cliff-edge")).toBe(false);

    // Direct step at same K from locked ivory band into crimson turbulence unlocks cliff-edge
    guide.evaluate({
      probe: makeProbe({ k: 1.3, omega: 0.19, lyapunov: -0.25, period: 1, windingNum: 0, windingDen: 1, nearCliff: false }),
      zoom: 1,
    });
    const res = guide.evaluate({
      probe: makeProbe({ k: 1.3, omega: 0.22, lyapunov: 0.14, period: 0, windingDen: 0, nearCliff: false }),
      zoom: 1,
    });
    expect(res.newlyCompleted).toContain("cliff-edge");
  });

  it("persists partial critical-crossing sweep across reloads and handles corrupted storage", () => {
    const storage = createMemoryStorage();
    const first = new FieldGuide(storage);
    first.evaluate({
      probe: makeProbe({ k: 0.65, omega: 0.5, lyapunov: -0.15, period: 2, hasFold: false }),
      zoom: 1,
    });
    expect(first.isCompleted("critical-crossing")).toBe(false);

    // Reload after only visiting Gentle Sync, then visit Critical Edge (should NOT unlock yet), then Overlapping Pulls
    const second = new FieldGuide(storage);
    expect(second.isCompleted("critical-crossing")).toBe(false);
    second.evaluate({
      probe: makeProbe({ k: 1.0, omega: GOLDEN_MEAN_OMEGA, lyapunov: 0, period: 0, hasFold: false }),
      zoom: 1,
    });
    expect(second.isCompleted("critical-crossing")).toBe(false);

    const unlocked = second.evaluate({
      probe: makeProbe({ k: 1.3, omega: 0.242, lyapunov: 0.18, period: 0, hasFold: true }),
      zoom: 1,
    });
    expect(unlocked.newlyCompleted).toContain("critical-crossing");

    // Corrupted JSON never throws
    storage.setItem(FIELD_GUIDE_STORAGE_KEY, "{not valid json");
    const recovered = new FieldGuide(storage);
    expect(recovered.completedCount).toBe(0);
  });

  it("also unlocks shatter-bridge when center is torn (chaotic) at K >= 1.50", () => {
    const guide = new FieldGuide(createMemoryStorage());
    const res = guide.evaluate({
      probe: makeProbe({ k: 1.65, omega: 0.5, lyapunov: 0.18, period: 0, windingDen: 0 }),
      zoom: 1,
    });
    expect(res.newlyCompleted).toContain("shatter-bridge");
  });
});

describe("DogfoodStore bookmarks, cross-tab safety & bidirectional URL hash codec", () => {
  const refState: SimUrlState = {
    universeId: "reference",
    k: 1.3,
    a2: 0,
    omMin: 0.08781,
    omMax: 0.94264,
    thMin: 0,
    thMax: 1,
    probeOmega: 0.5,
    cropMode: "reference",
    mathLens: false,
  };

  it("matches slider and wheel-zoom bounds exactly in SIM_STATE_BOUNDS", () => {
    expect(SIM_STATE_BOUNDS.kMin).toBe(0);
    expect(SIM_STATE_BOUNDS.kMax).toBe(3.2);
    expect(SIM_STATE_BOUNDS.a2Min).toBe(-0.45);
    expect(SIM_STATE_BOUNDS.a2Max).toBe(0.45);
    expect(SIM_STATE_BOUNDS.minSpan).toBe(0.0005); // exact 2000x zoom cap
  });

  it("keeps slider steps and readout digits in step with index.html", () => {
    const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
    const step = (id: string) => Number(html.match(new RegExp(`id="${id}"[^>]*?step="([^"]+)"`))?.[1]);
    expect(step("slider-pull")).toBe(K_STEP);
    expect(step("slider-tilt")).toBe(A2_STEP);
    expect([K_STEP, K_DIGITS, A2_STEP, A2_DIGITS]).toEqual([0.0005, 4, 0.001, 3]);
  });

  it("supports bookmarks CRUD, persistence across reload, and structured JSON export", () => {
    const storage = createMemoryStorage();
    const store = new DogfoodStore(storage, () => "2026-11-28T20:10:00.000Z");

    expect(store.list()).toEqual([]);

    const b1 = store.add({
      title: "  Half-Beat Bridge  ",
      note: "Clean twin arch in Reference Tapestry",
      conceptualSummary: "Locked Rhythm — 1 turn every 2 kicks",
      state: refState,
    });
    const b2 = store.add({
      title: "Quarter-Turn Island Zoom",
      note: "Doubled 8-beat loop at 14x zoom",
      conceptualSummary: "Split Beat — Quarter-Turn Island",
      state: {
        ...refState,
        universeId: "custom",
        omMin: 0.278,
        omMax: 0.34,
        probeOmega: 0.312,
        cropMode: "full",
        mathLens: true,
        compareSplit: 0.95,
        paused: true,
        pinLocked: false,
      },
    });

    expect(b1.title).toBe("Half-Beat Bridge");
    expect(store.list()).toHaveLength(2);
    expect(store.list()[0].id).toBe(b2.id); // newest first
    expect(storage.getItem(BOOKMARKS_STORAGE_KEY)).not.toBeNull();

    // Defensive copy check
    const listed = store.list();
    listed[0].title = "Mutated";
    expect(store.list()[0].title).toBe("Quarter-Turn Island Zoom");

    // Persistence across reload (including compareSplit, paused, pinLocked)
    const reloaded = new DogfoodStore(storage, () => "2026-11-28T20:15:00.000Z");
    expect(reloaded.list()).toHaveLength(2);
    expect(reloaded.list()[0].state.compareSplit).toBe(0.95);
    expect(reloaded.list()[0].state.paused).toBe(true);
    expect(reloaded.list()[0].state.pinLocked).toBe(false);
    expect(reloaded.list()[1].state.omMin).toBeCloseTo(0.08781, 5);

    // JSON export check
    const exported = JSON.parse(reloaded.exportJson()) as {
      schema: string;
      exportedAt: string;
      count: number;
      bookmarks: Array<{ id: string; state: SimUrlState }>;
    };
    expect(exported.schema).toBe(BOOKMARKS_STORAGE_KEY);
    expect(exported.count).toBe(2);
    expect(exported.bookmarks[0].id).toBe(b2.id);

    // Remove check
    expect(reloaded.remove("missing-id")).toBe(false);
    expect(reloaded.remove(b1.id)).toBe(true);
    expect(reloaded.list()).toHaveLength(1);

    const reloadedAfterRemove = new DogfoodStore(storage);
    expect(reloadedAfterRemove.list()).toHaveLength(1);
    expect(reloadedAfterRemove.list()[0].id).toBe(b2.id);

    // Corrupted storage resilience
    storage.setItem(BOOKMARKS_STORAGE_KEY, "not-json!!!");
    expect(new DogfoodStore(storage).list()).toEqual([]);
  });

  it("prevents cross-tab bookmark overwrites and deleted-note resurrection (QA3)", () => {
    const sharedStorage = createMemoryStorage();
    const tabA = new DogfoodStore(sharedStorage, () => "2026-11-28T20:20:00.000Z");
    const tabB = new DogfoodStore(sharedStorage, () => "2026-11-28T20:21:00.000Z");

    // Scenario 1: Concurrent adds in Tab A and Tab B preserve BOTH notes
    const aNote = tabA.add({
      title: "1:4 Island",
      note: "worker A",
      conceptualSummary: "Split Beat",
      state: refState,
    });
    const bNote = tabB.add({
      title: "1:3 Eyes",
      note: "worker B",
      conceptualSummary: "Split Beat",
      state: refState,
    });

    expect(aNote.id).not.toBe(bNote.id);
    expect(tabB.list().map((bm) => bm.note)).toEqual(["worker B", "worker A"]);

    // Tab A syncs on storage event and sees both notes
    const syncedA = tabA.syncFromStorage();
    expect(syncedA.map((bm) => bm.note)).toEqual(["worker B", "worker A"]);

    // Fresh reload sees both notes
    expect(new DogfoodStore(sharedStorage).list().map((bm) => bm.note)).toEqual([
      "worker B",
      "worker A",
    ]);

    // Scenario 2: Delete in Tab A, then add in stale Tab B MUST NOT resurrect deleted note!
    expect(tabA.remove(aNote.id)).toBe(true);
    tabB.add({
      title: "Crimson Fold",
      note: "worker C",
      conceptualSummary: "Torn Rhythm",
      state: refState,
    });

    const finalList = new DogfoodStore(sharedStorage).list();
    expect(finalList.map((bm) => bm.note)).toEqual(["worker C", "worker B"]);
    expect(finalList.some((bm) => bm.id === aNote.id)).toBe(false);

    // Scenario 3: Tab A adds a note, then Tab B deletes bNote — Tab A's new note stays intact!
    tabA.add({
      title: "Cliff Edge",
      note: "worker D",
      conceptualSummary: "On the Cliff",
      state: refState,
    });
    expect(tabB.remove(bNote.id)).toBe(true);
    expect(new DogfoodStore(sharedStorage).list().map((bm) => bm.note)).toEqual([
      "worker D",
      "worker C",
    ]);
  });

  it("round-trips full simulation state including compareSplit, paused, and pinLocked through URL hash", () => {
    const hash = encodeStateHash(refState);
    expect(hash.startsWith("#")).toBe(true);
    const decoded = decodeStateHash(hash);
    expect(decoded).toEqual(refState);

    const fullCompareState: SimUrlState = {
      universeId: "broken-bridge",
      k: 1.65,
      a2: -0.225,
      omMin: 0.42,
      omMax: 0.58,
      thMin: 0.125,
      thMax: 0.875,
      probeOmega: 0.5012,
      cropMode: "full",
      mathLens: true,
      compareSplit: 0.95,
      paused: true,
      pinLocked: false,
    };
    const fullHash = encodeStateHash(fullCompareState);
    expect(decodeStateHash(fullHash)).toEqual(fullCompareState);

    // Explicit off/clamped comparison values
    expect(decodeStateHash("#cmp=off&pause=0&pin=1")).toEqual({
      compareSplit: null,
      paused: false,
      pinLocked: true,
    });
    expect(decodeStateHash("#cmp=9&pause=true&pin=false")).toEqual({
      compareSplit: SIM_STATE_BOUNDS.compareSplitMax,
      paused: true,
      pinLocked: false,
    });
    expect(decodeStateHash("#cmp=0.001")).toEqual({
      compareSplit: SIM_STATE_BOUNDS.compareSplitMin,
    });
  });

  it("sanitizes and clamps malformed, out-of-bounds, and zero-width URL hashes to exact slider & 2000x bounds (QA3)", () => {
    expect(decodeStateHash("")).toBeNull();
    expect(decodeStateHash("#")).toBeNull();
    expect(decodeStateHash("#just-garbage")).toBeNull();
    expect(decodeStateHash("#foo=bar&baz=123")).toBeNull();
    expect(decodeStateHash("#k=NaN&a2=Infinity&p=oops")).toBeNull();
    expect(decodeStateHash("#k=%E0%A4%A")).toBeNull();

    // Out-of-bounds clamping matches slider max/min exactly (k: 0..3.2, a2: -0.45..0.45)
    const clamped = decodeStateHash(
      "#u=evil&k=-99&a2=5.5&p=2.3&crop=hacked&math=1",
    );
    expect(clamped).toEqual({
      k: 0,
      a2: 0.45,
      probeOmega: 1,
      mathLens: true,
    });

    const upperK = decodeStateHash("#k=999&a2=-99&p=-0.5&math=false");
    expect(upperK).toEqual({
      k: 3.2,
      a2: -0.45,
      probeOmega: 0,
      mathLens: false,
    });

    // Inverted viewport range swapped cleanly
    const swapped = decodeStateHash("#om0=0.8&om1=0.2&th0=0.9&th1=0.1");
    expect(swapped).toEqual({
      omMin: 0.2,
      omMax: 0.8,
      thMin: 0.1,
      thMax: 0.9,
    });

    // QA3 exact repro: zero-width degenerate range caps at 2000x (minSpan = 0.0005), NEVER 100000x!
    const degenerate = decodeStateHash("#om0=0.5&om1=0.5&th0=1&th1=-1&math=1");
    expect(degenerate).not.toBeNull();
    expect(degenerate!.omMax! - degenerate!.omMin!).toBeCloseTo(0.0005, 8);
    expect(1 / (degenerate!.omMax! - degenerate!.omMin!)).toBeCloseTo(2000, 4);
    expect(degenerate!.thMin).toBe(0);
    expect(degenerate!.thMax).toBe(1);
    expect(degenerate!.mathLens).toBe(true);
  });
});
