import { afterEach, describe, expect, it, vi } from "vitest";
import { TapestryRenderer } from "../src/tapestryRenderer";
import type { TapestryWorkerPool } from "../src/tapestryWorkerPool";
import type { CircleWasmBridge, TapestryParams } from "../src/wasmBridge";

const view = { omMin: 0, omMax: 1, thMin: 0, thMax: 1 };
const pixels = new Uint8ClampedArray(128 * 128 * 4);
function setup() {
  const canvas = { width: 128, height: 128 } as HTMLCanvasElement;
  const renderer = new TapestryRenderer(canvas, canvas);
  const beginTapestry = vi.fn<(params: TapestryParams) => void>();
  const wasm = {
    computeTapestry: vi.fn(), beginTapestry, copyTapestryRgba: () => pixels, stepTapestry: () => 0,
  } as unknown as CircleWasmBridge;
  const drag = (k: number) => renderer.scheduleMotion(wasm, k, 0, view, "slider");
  return { renderer, beginTapestry, wasm, drag };
}

describe("tapestry variation while a slider is held", () => {
  afterEach(() => vi.restoreAllMocks());

  it("recovers the finer full-resolution samples after a slow frame and sustained headroom", () => {
    const { renderer, drag } = setup();
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const render = vi.fn<TapestryWorkerPool["render"]>(() => true);
    renderer.setWorkers({ isAvailable: true, render } as unknown as TapestryWorkerPool);
    for (const [index, duration] of [27, 9, 16, 9, 9, 9, 9].entries()) {
      drag(1 + index / 100);
      now += duration;
      render.mock.lastCall![1].onFrame(pixels);
    }
    expect(render.mock.calls.map(([p]) => p.nPlot)).toEqual([320, 240, 240, 240, 240, 240, 320]);
    expect(render.mock.calls.every(([p]) => p.width === 128 && p.height === 128)).toBe(true);
  });

  it("finishes a main-thread frame and follows the latest slider value before release", () => {
    const { renderer, beginTapestry, wasm, drag } = setup();
    drag(1.1);
    drag(1.2);
    drag(1.3);
    renderer.tickRefinement(wasm);
    renderer.tickRefinement(wasm);
    expect(beginTapestry.mock.calls.map(([p]) => p.k)).toEqual([1.1, 1.3]);
    expect(renderer.isRefining()).toBe(false);
  });

  it("takes over the latest value when a worker fails mid-drag without another input", () => {
    const { renderer, beginTapestry, wasm, drag } = setup();
    const render = vi.fn<TapestryWorkerPool["render"]>(() => true);
    const workers = { isAvailable: true, render };
    renderer.setWorkers(workers as unknown as TapestryWorkerPool);
    drag(1.1);
    drag(1.3);
    workers.isAvailable = false;
    render.mockReturnValue(false);
    render.mock.calls[0]![1].onError();
    expect(beginTapestry.mock.calls.map(([p]) => p.k)).toEqual([1.3]);
    expect(renderer.tickRefinement(wasm)).toBe(true);
    expect(renderer.isRefining()).toBe(false);
  });
});
