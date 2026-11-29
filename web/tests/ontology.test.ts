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
  TAPESTRY_LANDMARKS,
  UNIVERSE_PRESETS,
  describeMathLens,
  describePaceZone,
  describeProbe,
  describePullStage,
  getTapestryLandmark,
  getUniversePreset,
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
  return {
    omega: 0.5,
    k: 1.3,
    a2: 0,
    lyapunov: -0.22,
    winding: 0.5,
    windingNum: 1,
    windingDen: 2,
    period: 2,
    minSlope: -0.3,
    hasFold: true,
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
  it("keeps describePullStage completely free of forbidden jargon across all K values", () => {
    const ks = [
      -1,
      Number.NaN,
      0,
      0.01,
      0.049,
      0.05,
      0.5,
      0.65,
      0.94,
      0.95,
      1.0,
      1.05,
      1.06,
      1.3,
      1.65,
      1.94,
      1.95,
      2.4,
      3.5,
    ];
    for (const k of ks) {
      const info = describePullStage(k);
      assertZeroJargon(info.label, `describePullStage(${k}).label`);
      assertZeroJargon(info.summary, `describePullStage(${k}).summary`);
    }
  });

  it("keeps describePaceZone completely free of forbidden jargon across rational & drifting zones", () => {
    const ratios: Array<[number, number, number]> = [
      [0.12, 0, 1],
      [0.92, 1, 1],
      [0.5, 1, 2],
      [0.363, 1, 3],
      [0.637, 2, 3],
      [0.299, 1, 4],
      [0.701, 3, 4],
      [0.21, 1, 5],
      [0.41, 2, 7],
      [0.382, 5, 13],
      [0.382, 0, 0],
      [0.618, 13, 21],
    ];
    for (const k of [0, 0.65, 1.0, 1.3, 2.4]) {
      for (const [omega, num, den] of ratios) {
        const pace = describePaceZone(omega, k, num, den);
        const tag = `describePaceZone(${omega}, ${k}, ${num}, ${den})`;
        assertZeroJargon(pace.zoneName, `${tag}.zoneName`);
        assertZeroJargon(pace.ratioText, `${tag}.ratioText`);
        assertZeroJargon(pace.ratioBadge, `${tag}.ratioBadge`);
        assertZeroJargon(pace.paceNote, `${tag}.paceNote`);
      }
    }
  });

  it("keeps describeProbe completely free of forbidden jargon across every regime & flag", () => {
    const samples: ProbeSample[] = [
      makeProbe({ k: 0, omega: 0.38, lyapunov: 0, minSlope: 1, hasFold: false, period: 0, windingDen: 0 }),
      makeProbe({ k: 0.65, omega: 0.5, lyapunov: -0.18, minSlope: 0.35, hasFold: false, period: 2, windingNum: 1, windingDen: 2 }),
      makeProbe({ k: 1.0, omega: 0.382, lyapunov: 0, minSlope: 0, hasFold: false, period: 0, windingNum: 0, windingDen: 0 }),
      makeProbe({ k: 1.3, omega: 0.145, lyapunov: -0.45, period: 1, windingNum: 0, windingDen: 1 }),
      makeProbe({ k: 1.3, omega: 0.2055, lyapunov: -0.02, period: 1, windingNum: 0, windingDen: 1, nearCliff: true }),
      makeProbe({ k: 1.3, omega: 0.2085, lyapunov: 0.09, period: 0, windingNum: 0, windingDen: 0, nearCliff: true }),
      makeProbe({ k: 1.3, omega: 0.245, lyapunov: 0.21, period: 0, windingNum: 0, windingDen: 0, bistable: true }),
      makeProbe({ k: 1.3, omega: 0.363, lyapunov: -0.07, period: 6, windingNum: 1, windingDen: 3 }),
      makeProbe({ k: 1.3, omega: 0.299, lyapunov: -0.01, period: 0, windingNum: 1, windingDen: 4, hasFold: true }),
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
  it("classifies Pull Strength into all 5 named conceptual stages", () => {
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
  });

  it("produces expected friendly pace zone and ratio descriptions", () => {
    expect(describePaceZone(0.14, 1.3, 0, 1).ratioText).toBe("Steady Beat (0:1)");
    expect(describePaceZone(0.5, 1.3, 1, 2).ratioText).toBe(
      "1 turn every 2 kicks (Half-Beat Bridge)",
    );
    expect(describePaceZone(0.363, 1.3, 1, 3).ratioText).toBe(
      "1 turn every 3 kicks (Third-Beat Pocket)",
    );
    expect(describePaceZone(0.299, 1.3, 1, 4).ratioText).toBe(
      "1 turn every 4 kicks (Quarter-Turn Island)",
    );
    expect(describePaceZone(0.382, 1.0, 0, 0).ratioBadge).toBe("Drifting");
  });

  it("derives live regime cards accurately across all 5 regimes and reflects dynamic state changes", () => {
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
      makeProbe({ omega: 0.245, k: 1.3, lyapunov: 0.22, period: 0, windingDen: 0 }),
    );
    expect(torn.regimeId).toBe("torn");
    expect(torn.accentTone).toBe("crimson");

    const drifting = describeProbe(
      makeProbe({ omega: 0.382, k: 1.0, lyapunov: 0, period: 0, windingDen: 0, hasFold: false, minSlope: 0 }),
    );
    expect(drifting.regimeId).toBe("drifting");
    expect(drifting.accentTone).toBe("cyan");

    // Verify dynamic narration responds to bistability and pulse tilt (never static)
    const tiltedBistable = describeProbe(
      makeProbe({ omega: 0.245, k: 1.3, a2: 0.25, lyapunov: 0.22, period: 0, windingDen: 0, bistable: true }),
    );
    expect(tiltedBistable.story).not.toBe(torn.story);
    expect(tiltedBistable.story).toContain("rival tracks");
    expect(tiltedBistable.story).toContain("double-pulse tilt");
  });

  it("exports all 6 exact UNIVERSE_PRESETS and 6 TAPESTRY_LANDMARKS", () => {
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
    expect(getUniversePreset("critical")?.probeOmega).toBeCloseTo(0.382, 3);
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
    expect(TAPESTRY_LANDMARKS.map((l) => l.name)).toEqual(expectedNames);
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
      0.299,
      3,
    );
  });
});

describe("Optional Calc 2/3 Math Lens (describeMathLens)", () => {
  it("exposes accurate equations, derivative slopes, and explicit signs", () => {
    const superSample = makeProbe({
      omega: 0.245,
      k: 1.3,
      a2: 0,
      lyapunov: 0.2145,
      winding: 0.23142,
      windingNum: 0,
      windingDen: 0,
      period: 0,
      minSlope: -0.3,
      hasFold: true,
    });
    const sheet = describeMathLens(superSample);
    expect(sheet.equation).toContain("sin(2π θ_n)");
    expect(sheet.equation).not.toContain("sin(4π θ_n)");
    expect(sheet.omegaLabel).toContain("Ω = 0.2450");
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
      minSlope: 0.05 + 0.2,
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

    const criticalSheet = describeMathLens(
      makeProbe({ k: 1.0, a2: 0, minSlope: 0, hasFold: false, lyapunov: 0 }),
    );
    expect(criticalSheet.kLabel).toContain("critical, K = 1");
    expect(criticalSheet.foldExplanation).toContain("cubic inflection");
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

describe("FieldGuide milestones & persistence", () => {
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
      probe: makeProbe({ k: 1.3, omega: 0.299, lyapunov: -0.08, windingNum: 1, windingDen: 4, period: 4, hasFold: true }),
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
      probe: makeProbe({ k: 1.3, omega: 0.245, lyapunov: 0.19, windingNum: 1, windingDen: 4, period: 0, hasFold: true }),
      zoom: 5,
      paused: true,
    });
    expect(guide.isCompleted("hidden-island")).toBe(false);
    // Note: above visited both k=1.3 (>1.15) and k=0.65 (<0.95), unlocking critical-crossing!
    expect(guide.isCompleted("critical-crossing")).toBe(true);

    // Positive hidden-island at zoom >= 3 inside crimson storm
    const r3 = guide.evaluate({
      probe: makeProbe({ k: 1.3, omega: 0.299, lyapunov: -0.05, windingNum: 1, windingDen: 4, period: 8, hasFold: true }),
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

    // Reload after only visiting Gentle Sync, then visit Overlapping Pulls
    const second = new FieldGuide(storage);
    expect(second.isCompleted("critical-crossing")).toBe(false);
    second.evaluate({
      probe: makeProbe({ k: 1.0, omega: 0.382, lyapunov: 0, period: 0, hasFold: false }),
      zoom: 1,
    });
    expect(second.isCompleted("critical-crossing")).toBe(false);

    const unlocked = second.evaluate({
      probe: makeProbe({ k: 1.3, omega: 0.245, lyapunov: 0.18, period: 0, hasFold: true }),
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

describe("DogfoodStore bookmarks & bidirectional URL hash codec", () => {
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
      note: "Tiny central spark visible at 12x zoom",
      conceptualSummary: "Split Beat — Quarter-Turn Island",
      state: {
        ...refState,
        universeId: "custom",
        omMin: 0.268,
        omMax: 0.33,
        probeOmega: 0.299,
        cropMode: "full",
        mathLens: true,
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

    // Persistence across reload
    const reloaded = new DogfoodStore(storage, () => "2026-11-28T20:15:00.000Z");
    expect(reloaded.list()).toHaveLength(2);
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

  it("round-trips valid simulation state through URL hash cleanly", () => {
    const hash = encodeStateHash(refState);
    expect(hash.startsWith("#")).toBe(true);
    const decoded = decodeStateHash(hash);
    expect(decoded).toEqual(refState);

    const customState: SimUrlState = {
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
    };
    expect(decodeStateHash(encodeStateHash(customState))).toEqual(customState);
  });

  it("sanitizes and clamps malformed, out-of-bounds, and inverted URL hashes without throwing", () => {
    expect(decodeStateHash("")).toBeNull();
    expect(decodeStateHash("#")).toBeNull();
    expect(decodeStateHash("#just-garbage")).toBeNull();
    expect(decodeStateHash("#foo=bar&baz=123")).toBeNull();
    expect(decodeStateHash("#k=NaN&a2=Infinity&p=oops")).toBeNull();
    expect(decodeStateHash("#k=%E0%A4%A")).toBeNull();

    // Out-of-bounds clamping + unknown universe/crop ignored
    const clamped = decodeStateHash(
      "#u=evil&k=-99&a2=5.5&p=2.3&crop=hacked&math=1",
    );
    expect(clamped).toEqual({
      k: SIM_STATE_BOUNDS.kMin,
      a2: SIM_STATE_BOUNDS.a2Max,
      probeOmega: SIM_STATE_BOUNDS.omegaMax,
      mathLens: true,
    });

    const upperK = decodeStateHash("#k=999&a2=-99&p=-0.5&math=false");
    expect(upperK).toEqual({
      k: SIM_STATE_BOUNDS.kMax,
      a2: SIM_STATE_BOUNDS.a2Min,
      probeOmega: SIM_STATE_BOUNDS.omegaMin,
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

    // Zero-width degenerate range safely expanded to >= minSpan
    const degenerate = decodeStateHash("#om0=0.5&om1=0.5&th0=1.0&th1=1.0");
    expect(degenerate).not.toBeNull();
    expect(degenerate!.omMax! - degenerate!.omMin!).toBeGreaterThanOrEqual(
      SIM_STATE_BOUNDS.minSpan - 1e-9,
    );
    expect(degenerate!.thMax! - degenerate!.thMin!).toBeGreaterThanOrEqual(
      SIM_STATE_BOUNDS.minSpan - 1e-9,
    );
    expect(degenerate!.thMax!).toBeLessThanOrEqual(1);
    expect(degenerate!.thMin!).toBeGreaterThanOrEqual(0);
  });
});
