import { beforeEach, describe, expect, it, vi } from "vitest";
import { setImmediate } from "node:timers/promises";
import { createAtlasScrubber } from "../src/referenceAtlas";
import { loadRasterAsset } from "../src/referenceRaster";

vi.mock("../src/referenceRaster", () => ({ loadRasterAsset: vi.fn() }));
const load = vi.mocked(loadRasterAsset);
const raster = (red: number) => new Uint8ClampedArray([red, 15, 20, 255]);

function pendingRaster() {
  let resolve!: (frame: Uint8ClampedArray<ArrayBuffer> | null) => void;
  const promise = new Promise<Uint8ClampedArray<ArrayBuffer> | null>((done) => { resolve = done; });
  load.mockReturnValueOnce(promise);
  return resolve;
}

function setup() {
  const shown: number[] = [];
  const tilts: number[] = [];
  const atlas = createAtlasScrubber("/app/", (frame, tilt) => {
    shown.push(frame.rgba[0]!);
    tilts.push(tilt);
  });
  return { atlas, shown, tilts };
}

describe("fine Atlas slider preview", () => {
  beforeEach(() => load.mockReset());

  it("blends just the latest fine position when both anchors arrive", async () => {
    const low = pendingRaster();
    const high = pendingRaster();
    const { atlas, shown } = setup();
    atlas.preview(0.351);
    atlas.preview(0.355);
    expect(load.mock.calls.map(([url]) => url)).toEqual([
      "/app/wasm/reference-atlas-80.bin", "/app/wasm/reference-atlas-81.bin",
    ]);
    low(raster(20));
    high(raster(100));
    await setImmediate();
    atlas.preview(0.359);
    expect(shown).toEqual([60, 92]);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("presents only the near anchor, then fills in the held position without another input", async () => {
    const { atlas, shown, tilts } = setup();
    load.mockResolvedValueOnce(raster(20));
    await atlas.exact(0.29);
    const upper = pendingRaster();
    atlas.preview(0.291);
    atlas.preview(0.298);
    expect(shown).toEqual([20]);
    upper(raster(100));
    await setImmediate();
    expect(shown).toEqual([20, 84]);
    expect(tilts).toEqual([0.29, 0.298]);
    expect((await atlas.exact(0.30))?.rgba).toEqual(raster(100));
    expect(await atlas.exact(0.298)).toBeNull();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("finishes one pair during a fast sweep, skips intervening downloads and catches up", async () => {
    const { atlas, shown } = setup();
    const low = pendingRaster();
    const high = pendingRaster();
    atlas.preview(0.051);
    for (const a2 of [0.082, 0.122, 0.174, 0.225]) atlas.preview(a2);
    expect(load).toHaveBeenCalledTimes(2);
    expect(load.mock.calls.every(([, , signal]) => !signal?.aborted)).toBe(true);
    const nextLow = pendingRaster();
    const nextHigh = pendingRaster();
    low(raster(20));
    high(raster(100));
    await setImmediate();
    expect(shown).toEqual([28]);
    expect(load.mock.calls.slice(2).map(([path]) => path)).toEqual([
      "/app/wasm/reference-atlas-67.bin", "/app/wasm/reference-atlas-68.bin",
    ]);
    nextLow(raster(40));
    nextHigh(raster(80));
    await setImmediate();
    expect(shown).toEqual([28, 60]);
  });

  it("drops an outdated pair on reversal and suppresses previews after release", async () => {
    const { atlas, shown } = setup();
    const low = pendingRaster();
    const high = pendingRaster();
    atlas.preview(0.051);
    atlas.preview(0.2);
    atlas.preview(0.15);
    const release = pendingRaster();
    low(raster(20));
    high(raster(100));
    await setImmediate();
    expect(shown).toEqual([]);
    atlas.cancel(0.15);
    const exact = atlas.exact(0.15);
    release(raster(32));
    expect((await exact)?.rgba).toEqual(raster(32));
    await setImmediate();
    expect(shown).toEqual([]);
    expect(load).toHaveBeenCalledTimes(3);
  });

  it("remembers genuine misses, rejects farther lone anchors, and retries aborted loads", async () => {
    const { atlas, shown } = setup();
    const first = pendingRaster();
    atlas.preview(0.35);
    atlas.cancel();
    expect(load.mock.calls[0]![2]?.aborted).toBe(true);
    const retry = pendingRaster();
    const missing = pendingRaster();
    atlas.preview(0.359);
    first(null);
    retry(raster(20));
    missing(null);
    await setImmediate();
    atlas.preview(0.359);
    expect(shown).toEqual([]);
    atlas.preview(0.351);
    expect(shown).toEqual([20]);
    expect(await atlas.exact(0.36)).toBeNull();
    expect(load).toHaveBeenCalledTimes(3);
  });
});
