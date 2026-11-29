import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CircleWasmBridge, type TapestryParams } from "../src/wasmBridge";

const THIS_DIR = fileURLToPath(new URL(".", import.meta.url));
const WASM_PATH = resolve(THIS_DIR, "../public/wasm/circle_wasm.wasm");

describe("CircleWasmBridge (real compiled circle_wasm.wasm)", () => {
  let wasmBytes: Uint8Array<ArrayBuffer>;
  let bridge: CircleWasmBridge;

  beforeAll(async () => {
    wasmBytes = new Uint8Array(readFileSync(WASM_PATH));
    bridge = await CircleWasmBridge.fromBytes(wasmBytes);
  });

  afterAll(() => {
    bridge.dispose();
  });

  it("loads compiled WASM and exposes all required FFI exports", async () => {
    const { instance } = await WebAssembly.instantiate(wasmBytes);
    const exportNames = Object.keys(instance.exports);

    const expected = [
      "memory",
      "engine_create",
      "engine_destroy",
      "circle_step",
      "circle_deriv",
      "circle_min_deriv",
      "tapestry_begin",
      "tapestry_step",
      "tapestry_compute",
      "tapestry_rgba_ptr",
      "tapestry_rgba_len",
      "tapestry_lyap_ptr",
      "tapestry_winding_ptr",
      "tapestry_winding_num_ptr",
      "tapestry_winding_den_ptr",
      "tapestry_period_ptr",
      "tapestry_bistable_ptr",
      "atlas_begin",
      "atlas_step",
      "atlas_compute",
      "atlas_rgba_ptr",
      "atlas_rgba_len",
      "atlas_lyap_ptr",
      "atlas_winding_den_ptr",
      "atlas_period_ptr",
      "probe_column",
      "probe_scalars_ptr",
      "probe_orbit_ptr",
      "probe_orbit_len",
      "probe_return_curve_ptr",
      "probe_return_curve_len",
      "twin_reset",
      "twin_step",
      "twin_telemetry_ptr",
      "twin_cobweb_ptr",
      "twin_cobweb_len",
    ];

    for (const name of expected) {
      expect(exportNames, `missing export ${name}`).toContain(name);
    }

    // Verify pure scalar helpers match exact analytical circle map.
    expect(bridge.stepMap(0.0, 0.5, 1.3, 0.0)).toBeCloseTo(0.5, 12);
    expect(bridge.stepMap(0.5, 0.5, 1.3, 0.0)).toBeCloseTo(0.0, 12);
    expect(bridge.derivMap(0.0, 1.3, 0.0)).toBeCloseTo(-0.3, 12);
    expect(bridge.minDerivMap(0.65, 0.0)).toBeCloseTo(0.35, 12);
    expect(bridge.minDerivMap(1.3, 0.0)).toBeCloseTo(-0.3, 12);
  });

  it("renders tapestry RGBA matching obsidian, ivory, and ember-crimson palette and chunked byte-equality", () => {
    const params: TapestryParams = {
      k: 1.3,
      a2: 0.0,
      omMin: 0.08781,
      omMax: 0.94264,
      thMin: 0.0,
      thMax: 1.0,
      width: 160,
      height: 90,
      nTrans: 500,
      nPlot: 800,
    };

    const full = bridge.computeTapestry(params);
    expect(full.width).toBe(160);
    expect(full.height).toBe(90);
    expect(full.doneCols).toBe(160);
    expect(full.rgba).toBeInstanceOf(Uint8ClampedArray);
    expect(full.rgba.length).toBe(160 * 90 * 4);
    expect(full.lyap).toBeInstanceOf(Float32Array);
    expect(full.winding).toBeInstanceOf(Float32Array);
    expect(full.period).toBeInstanceOf(Int32Array);

    // Copy full bytes before running chunked render into the same handle.
    const fullRgbaCopy = new Uint8ClampedArray(full.rgba);
    const fullLyapCopy = new Float32Array(full.lyap);

    let obsidianCount = 0;
    let ivoryCount = 0;
    let crimsonCount = 0;
    for (let i = 0; i < fullRgbaCopy.length; i += 4) {
      const r = fullRgbaCopy[i]!;
      const g = fullRgbaCopy[i + 1]!;
      const b = fullRgbaCopy[i + 2]!;
      const a = fullRgbaCopy[i + 3]!;
      expect(a).toBe(255);

      if (r === 17 && g === 16 && b === 14) {
        obsidianCount++;
      } else if (r >= 130 && Math.abs(r - b) <= 18) {
        ivoryCount++;
      } else if (r >= 80 && r - b >= 35) {
        crimsonCount++;
      }
    }

    expect(obsidianCount).toBeGreaterThan(4000);
    expect(ivoryCount).toBeGreaterThan(80);
    expect(crimsonCount).toBeGreaterThan(1000);

    // Chunked render must match full render byte-for-byte.
    bridge.beginTapestry(params);
    let steps = 0;
    let remaining = params.width;
    while (remaining > 0) {
      remaining = bridge.stepTapestry(23);
      steps++;
    }
    expect(steps).toBeGreaterThan(1);

    const chunked = bridge.getTapestryBuffers();
    expect(chunked.doneCols).toBe(params.width);
    expect(Array.from(chunked.rgba)).toEqual(Array.from(fullRgbaCopy));
    expect(Array.from(chunked.lyap)).toEqual(Array.from(fullLyapCopy));
  });

  it("renders 2D Arnold-tongues Universe Atlas with tongues, crimson chaos, and K=1 gold hairline", () => {
    bridge.beginAtlas({ a2: 0.0, width: 80, height: 64, kMin: 0.0, kMax: 3.2 });
    let rem = 64;
    let chunks = 0;
    while (rem > 0) {
      rem = bridge.stepAtlas(13);
      chunks++;
    }
    expect(chunks).toBeGreaterThan(1);

    const atlas = bridge.getAtlasBuffers();
    expect(atlas.width).toBe(80);
    expect(atlas.height).toBe(64);
    expect(atlas.doneRows).toBe(64);
    expect(atlas.rgba).toBeInstanceOf(Uint8ClampedArray);
    expect(atlas.rgba.length).toBe(80 * 64 * 4);

    // Verify 1/2 tongue at (omega=0.5, K≈1.0), crimson chaos at high K, and gold hairline at K=1.
    let tongueCells = 0;
    let chaosCells = 0;
    for (let i = 0; i < atlas.lyap.length; i++) {
      if (atlas.lyap[i]! > 0.004) chaosCells++;
      if (atlas.period[i]! > 0) tongueCells++;
    }
    expect(tongueCells).toBeGreaterThan(500);
    expect(chaosCells).toBeGreaterThan(500);

    // Check subtle warm-gold blend along the K = 1.0 row (y ≈ (3.2 - 1.0)/3.2 * 63 ≈ 43).
    const yCrit = Math.round(((3.2 - 1.0) / 3.2) * 63);
    let goldRowRedSum = 0;
    for (let x = 0; x < 80; x++) {
      const off = (yCrit * 80 + x) * 4;
      goldRowRedSum += atlas.rgba[off]!;
    }
    expect(goldRowRedSum / 80).toBeGreaterThan(80);
  });

  it("reports accurate live ProbeTelemetry across locks, cliffs, windows, and folds", () => {
    // 1/2 calm bridge at (0.5, 1.30)
    const bridgeProbe = bridge.probeColumn(0.5, 1.3, 0.0);
    expect(bridgeProbe.omega).toBeCloseTo(0.5, 10);
    expect(bridgeProbe.k).toBeCloseTo(1.3, 10);
    expect(bridgeProbe.period).toBe(2);
    expect(bridgeProbe.windingNum).toBe(1);
    expect(bridgeProbe.windingDen).toBe(2);
    expect(bridgeProbe.lyapunov).toBeLessThan(0);
    expect(bridgeProbe.minSlope).toBeCloseTo(-0.3, 10);
    expect(bridgeProbe.hasFold).toBe(true);
    expect(bridgeProbe.nearCliff).toBe(false);
    expect(bridgeProbe.orbitPoints.length).toBe(128);
    expect(bridgeProbe.returnCurve.length).toBe(256 * 3);

    // Saddle-node cliff right near K / (2π) ≈ 0.2069
    const cliffProbe = bridge.probeColumn(0.2055, 1.3, 0.0);
    expect(cliffProbe.period).toBe(1);
    expect(cliffProbe.windingNum).toBe(0);
    expect(cliffProbe.windingDen).toBe(1);
    expect(cliffProbe.nearCliff).toBe(true);

    // 1/3 split-beat eye at (0.363, 1.30)
    const eyeProbe = bridge.probeColumn(0.363, 1.3, 0.0);
    expect(eyeProbe.windingNum).toBe(1);
    expect(eyeProbe.windingDen).toBe(3);
    expect([3, 6]).toContain(eyeProbe.period);

    // Monotonic gentle regime K = 0.65 -> hasFold = false, minSlope > 0
    const gentleProbe = bridge.probeColumn(0.5, 0.65, 0.0);
    expect(gentleProbe.hasFold).toBe(false);
    expect(gentleProbe.minSlope).toBeCloseTo(0.35, 10);
    expect(gentleProbe.nearCliff).toBe(false);
  });

  it("tracks TwinCircleStepper divergence in chaos and convergence in lock", () => {
    // Locked convergence at (0.5, 1.30)
    const lockStart = bridge.resetTwin(0.5, 1.3, 0.0, 1e-3);
    expect(lockStart.kickCount).toBe(0);
    expect(lockStart.separation).toBeCloseTo(1e-3, 9);
    const lockEnd = bridge.stepTwin(80);
    expect(lockEnd.kickCount).toBe(80);
    expect(lockEnd.separation).toBeLessThan(1e-6);
    expect(lockEnd.cobweb.length).toBeGreaterThan(0);
    expect(lockEnd.cobweb.length % 4).toBe(0);

    // Chaotic divergence at (0.24, 1.30)
    const chaosStart = bridge.resetTwin(0.24, 1.3, 0.0, 1e-4);
    expect(chaosStart.kickCount).toBe(0);
    const chaosEnd = bridge.stepTwin(120);
    expect(chaosEnd.kickCount).toBe(120);
    expect(chaosEnd.maxSeparation).toBeGreaterThan(0.05);
    expect(chaosEnd.cobweb.length).toBe(64 * 4);
  });

  it("re-acquires fresh views cleanly after memory-growing allocations and handles dispose", async () => {
    const temp = await CircleWasmBridge.fromBytes(wasmBytes);
    // Start small, then allocate a large 1024x451 tapestry that forces WASM memory.grow.
    const small = temp.computeTapestry({
      k: 1.3,
      a2: 0.0,
      omMin: 0.08781,
      omMax: 0.94264,
      thMin: 0.0,
      thMax: 1.0,
      width: 32,
      height: 32,
      nTrans: 100,
      nPlot: 100,
    });
    expect(small.rgba.length).toBe(32 * 32 * 4);

    const large = temp.computeTapestry({
      k: 1.3,
      a2: 0.0,
      omMin: 0.08781,
      omMax: 0.94264,
      thMin: 0.0,
      thMax: 1.0,
      width: 1024,
      height: 451,
      nTrans: 200,
      nPlot: 200,
    });
    expect(large.rgba.length).toBe(1024 * 451 * 4);
    expect(large.rgba.byteLength).toBe(1024 * 451 * 4);
    expect(large.rgba[3]).toBe(255);

    temp.dispose();
    expect(temp.isDisposed).toBe(true);
    expect(() => temp.getTapestryBuffers()).toThrow(/disposed/i);
  });

  it("keeps probeColumn() and getTwinSnapshot() arrays intact after subsequent WASM memory growth", async () => {
    // Fresh instance starts with minimal linear memory; large tapestry+atlas allocations force memory.grow.
    const fresh = await CircleWasmBridge.fromBytes(wasmBytes);
    try {
      const initialProbe = fresh.probeColumn(0.5, 1.3, 0.0);
      const initialTwin = fresh.resetTwin(0.242, 1.3, 0.0, 1e-4);
      const steppedTwin = fresh.stepTwin(24);

      expect(initialProbe.returnCurve.length).toBe(768);
      expect(initialProbe.orbitPoints.length).toBe(128);
      expect(steppedTwin.cobweb.length).toBeGreaterThan(0);
      expect(steppedTwin.cobwebB.length).toBeGreaterThan(0);

      const expectedCurveHead = Array.from(initialProbe.returnCurve.slice(0, 12));
      const expectedOrbitHead = Array.from(initialProbe.orbitPoints.slice(0, 12));
      const expectedCobwebHead = Array.from(steppedTwin.cobweb.slice(0, 12));
      const expectedCobwebBHead = Array.from(steppedTwin.cobwebB.slice(0, 12));

      // Allocate a huge tapestry and a large atlas to force multiple WASM memory.grow() events.
      fresh.beginTapestry({
        k: 1.3,
        a2: 0.0,
        omMin: 0.08781,
        omMax: 0.94264,
        thMin: 0.0,
        thMax: 1.0,
        width: 1200,
        height: 600,
        nTrans: 100,
        nPlot: 100,
      });
      fresh.stepTapestry(8);
      fresh.beginAtlas({ a2: 0.0, width: 320, height: 240, kMin: 0.0, kMax: 3.2 });
      fresh.stepAtlas(8);

      // Also probe & step at a totally different point to verify earlier snapshots are truly owned copies.
      fresh.probeColumn(0.242, 1.3, 0.0);
      fresh.stepTwin(16);

      // Previously captured probe & twin arrays must remain non-detached, exact length, finite, and unchanged.
      expect(initialProbe.returnCurve.length).toBe(768);
      expect(initialProbe.returnCurve.byteLength).toBe(768 * 4);
      expect(initialProbe.orbitPoints.length).toBe(128);
      expect(initialProbe.orbitPoints.byteLength).toBe(128 * 4);
      for (let i = 0; i < initialProbe.returnCurve.length; i++) {
        expect(Number.isFinite(initialProbe.returnCurve[i])).toBe(true);
      }
      for (let i = 0; i < initialProbe.orbitPoints.length; i++) {
        expect(Number.isFinite(initialProbe.orbitPoints[i])).toBe(true);
      }
      expect(Array.from(initialProbe.returnCurve.slice(0, 12))).toEqual(expectedCurveHead);
      expect(Array.from(initialProbe.orbitPoints.slice(0, 12))).toEqual(expectedOrbitHead);

      expect(initialTwin.kickCount).toBe(0);
      expect(steppedTwin.cobweb.length).toBeGreaterThan(0);
      expect(steppedTwin.cobwebB.length).toBeGreaterThan(0);
      expect(Array.from(steppedTwin.cobweb.slice(0, 12))).toEqual(expectedCobwebHead);
      expect(Array.from(steppedTwin.cobwebB.slice(0, 12))).toEqual(expectedCobwebBHead);
    } finally {
      fresh.dispose();
    }
  });

  it("confirms tuned Wave 3 landmarks, golden-mean critical edge, and tilted slope physics via live WASM", () => {
    // 1:4 Island tuned cleanly inside the 1/4 pocket (NOT on a cliff edge)
    const island = bridge.probeColumn(0.312, 1.3, 0.0);
    expect(island.nearCliff).toBe(false);
    expect(island.windingNum).toBe(1);
    expect(island.windingDen).toBe(4);
    expect(island.period).toBe(8);
    expect(island.lyapunov).toBeLessThan(-0.05);
    expect(island.hasFold).toBe(true);

    // Crimson Fold tuned cleanly inside chaotic overlap (NOT on a cliff edge)
    const crimson = bridge.probeColumn(0.242, 1.3, 0.0);
    expect(crimson.nearCliff).toBe(false);
    expect(crimson.lyapunov).toBeGreaterThan(0.05);
    expect(crimson.period).toBe(0);

    // The Critical Edge at true golden mean (3 - sqrt(5))/2 has |lyap| <= 0.005 and period === 0
    const goldenOmega = (3 - Math.sqrt(5)) / 2;
    const critical = bridge.probeColumn(goldenOmega, 1.0, 0.0);
    expect(critical.period).toBe(0);
    expect(Math.abs(critical.lyapunov)).toBeLessThanOrEqual(0.005);
    expect(critical.hasFold).toBe(false);
    expect(critical.minSlope).toBeCloseTo(0, 5);

    // Tilted smooth vs folded physics
    const tiltedSmooth = bridge.probeColumn(0.5, 1.2, -0.25);
    expect(tiltedSmooth.minSlope).toBeCloseTo(0.14, 4);
    expect(tiltedSmooth.hasFold).toBe(false);

    const tiltedFolded = bridge.probeColumn(0.5, 0.8, 0.45);
    expect(tiltedFolded.minSlope).toBeCloseTo(-0.7, 4);
    expect(tiltedFolded.hasFold).toBe(true);

    const zeroPullTilted = bridge.probeColumn(0.5, 0.0, 0.45);
    expect(zeroPullTilted.minSlope).toBeCloseTo(0.1, 4);
    expect(zeroPullTilted.hasFold).toBe(false);
    expect(zeroPullTilted.lyapunov).toBeLessThan(-1.0);
    expect(zeroPullTilted.period).toBe(2);
  });
});
