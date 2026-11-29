import { beforeEach, describe, expect, it, vi } from "vitest";
import { createAtlasScrubber } from "../src/referenceAtlas";
import { loadRasterAsset } from "../src/referenceRaster";

vi.mock("../src/referenceRaster", () => ({ loadRasterAsset: vi.fn() }));

const load = vi.mocked(loadRasterAsset);

function raster(red: number): Uint8ClampedArray<ArrayBuffer> {
  return new Uint8ClampedArray([red, 15, 20, 255]);
}

function pendingRaster() {
  let resolve!: (frame: Uint8ClampedArray<ArrayBuffer>) => void;
  const promise = new Promise<Uint8ClampedArray<ArrayBuffer>>((done) => { resolve = done; });
  return { promise, resolve };
}

describe("fine Atlas slider preview", () => {
  beforeEach(() => load.mockReset());

  it("fills a fine step from coalesced .01 anchors and suppresses older results", async () => {
    const low = pendingRaster();
    const high = pendingRaster();
    load.mockReturnValueOnce(low.promise).mockReturnValueOnce(high.promise);
    const atlas = createAtlasScrubber("/app/");

    const older = atlas.preview(0.351);
    const latest = atlas.preview(0.355);
    expect(load.mock.calls.map(([path]) => path)).toEqual([
      "/app/wasm/reference-atlas-80.bin",
      "/app/wasm/reference-atlas-81.bin",
    ]);

    low.resolve(raster(20));
    high.resolve(raster(100));
    expect(await older).toBeNull();
    expect((await latest)?.rgba).toEqual(raster(60));
    expect((await atlas.preview(0.359))?.rgba).toEqual(raster(92));
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("uses exact anchors directly and keeps a cached neighbor while fetching the other", async () => {
    const high = pendingRaster();
    load.mockResolvedValueOnce(raster(20)).mockReturnValueOnce(high.promise);
    const atlas = createAtlasScrubber("/");

    expect((await atlas.preview(0.29))?.rgba).toEqual(raster(20));
    expect(load.mock.calls.map(([path]) => path)).toEqual(["/wasm/reference-atlas-74.bin"]);
    expect((await atlas.preview(0.291))?.rgba).toEqual(raster(20));

    const anchor = atlas.preview(0.30);
    high.resolve(raster(100));
    expect((await anchor)?.rgba).toEqual(raster(100));
    expect((await atlas.preview(0.293))?.rgba).toEqual(raster(44));
  });

  it("aborts outstanding preview loads on release and misses safely", async () => {
    const low = pendingRaster();
    const high = pendingRaster();
    load.mockReturnValueOnce(low.promise).mockReturnValueOnce(high.promise).mockResolvedValue(null);
    const atlas = createAtlasScrubber("/");

    const preview = atlas.preview(-0.001);
    atlas.cancel();
    expect(load.mock.calls.every(([, , signal]) => signal?.aborted)).toBe(true);
    low.resolve(raster(20));
    high.resolve(raster(100));
    expect(await preview).toBeNull();
    expect(await atlas.preview(-0.001)).toBeNull();
    expect(load).toHaveBeenCalledTimes(4);
  });
});
