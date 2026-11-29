import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SurfaceGestureController,
  normalizeWheelDeltas,
  type DragMoveInfo,
  type WheelGestureInfo,
} from "../src/gestureController";
import {
  TapestryRenderer,
  type TapestryOverlayOptions,
  type TapestryView,
} from "../src/tapestryRenderer";
import type { TapestryWorkerPool } from "../src/tapestryWorkerPool";
import { BeatClockPanel } from "../src/panels/beatClockPanel";
import { FoldingCurvePanel } from "../src/panels/foldingCurvePanel";
import { UniverseAtlasPanel } from "../src/panels/universeAtlasPanel";
import {
  CircleWasmBridge,
  type AtlasBuffers,
  type ProbeTelemetry,
  type TwinSnapshot,
} from "../src/wasmBridge";

type ListenerFn = (event: unknown) => void;

class MockEventTarget {
  private readonly listeners = new Map<string, Set<ListenerFn>>();

  addEventListener(type: string, fn: ListenerFn): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: ListenerFn): void {
    const set = this.listeners.get(type);
    if (!set) return;
    set.delete(fn);
    if (set.size === 0) {
      this.listeners.delete(type);
    }
  }

  dispatch(type: string, event: Record<string, unknown>): void {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const fn of Array.from(set)) {
      fn(event);
    }
  }

  listenerCount(type?: string): number {
    if (type !== undefined) {
      return this.listeners.get(type)?.size ?? 0;
    }
    let total = 0;
    for (const set of this.listeners.values()) {
      total += set.size;
    }
    return total;
  }
}

class MockClassList {
  private readonly classes = new Set<string>();

  add(name: string): void {
    this.classes.add(name);
  }

  remove(name: string): void {
    this.classes.delete(name);
  }

  contains(name: string): boolean {
    return this.classes.has(name);
  }
}

class MockWindow extends MockEventTarget {
  innerHeight = 900;
}

class MockDocument extends MockEventTarget {
  visibilityState: "visible" | "hidden" = "visible";
  hidden = false;
  readonly defaultView: MockWindow;

  constructor(win: MockWindow) {
    super();
    this.defaultView = win;
  }
}

class MockElement extends MockEventTarget {
  readonly classList = new MockClassList();
  readonly ownerDocument: MockDocument;
  readonly captured = new Set<number>();

  constructor(doc: MockDocument) {
    super();
    this.ownerDocument = doc;
  }

  setPointerCapture(pointerId: number): void {
    this.captured.add(pointerId);
  }

  releasePointerCapture(pointerId: number): void {
    this.captured.delete(pointerId);
  }

  hasPointerCapture(pointerId: number): boolean {
    return this.captured.has(pointerId);
  }
}

function createHarness() {
  const win = new MockWindow();
  const doc = new MockDocument(win);
  const el = new MockElement(doc);
  return { win, doc, el };
}

function ptrEvent(overrides: Partial<PointerEvent> = {}): Record<string, unknown> {
  return {
    pointerId: 1,
    pointerType: "mouse",
    button: 0,
    buttons: 1,
    clientX: 100,
    clientY: 100,
    shiftKey: false,
    metaKey: false,
    altKey: false,
    ctrlKey: false,
    target: null,
    ...overrides,
  };
}

function wheelEvent(overrides: Partial<WheelEvent> = {}) {
  let defaultPrevented = false;
  return {
    deltaX: 0,
    deltaY: -120,
    deltaMode: 0,
    ctrlKey: false,
    metaKey: false,
    clientX: 250,
    clientY: 180,
    target: null,
    preventDefault() {
      defaultPrevented = true;
    },
    get defaultPrevented() {
      return defaultPrevented;
    },
    ...overrides,
  };
}

function makeMockCanvas(width = 800, height = 450): HTMLCanvasElement {
  return {
    width,
    height,
    clientWidth: width,
    clientHeight: height,
    getContext: () => null,
  } as unknown as HTMLCanvasElement;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("normalizeWheelDeltas", () => {
  it("normalizes pixel, line, and page deltaModes accurately", () => {
    expect(normalizeWheelDeltas(12, -36, 0, 900)).toEqual([12, -36]);
    expect(normalizeWheelDeltas(2, -3, 1, 900)).toEqual([32, -48]);
    expect(normalizeWheelDeltas(0.5, -1, 2, 720)).toEqual([360, -720]);
    expect(normalizeWheelDeltas(0, 1, 2)).toEqual([0, 800]);
  });

  it("sanitizes non-finite inputs to zero", () => {
    expect(normalizeWheelDeltas(Number.NaN, Number.POSITIVE_INFINITY, 0)).toEqual([0, 0]);
    expect(normalizeWheelDeltas(Number.NEGATIVE_INFINITY, 2, 1)).toEqual([0, 32]);
  });
});

describe("SurfaceGestureController", () => {
  it("enforces single-primary pointer ownership and ignores stray pointers & right-click", () => {
    const { el } = createHarness();
    const starts: Array<[number, number, boolean]> = [];
    const drags: DragMoveInfo[] = [];
    let ends = 0;

    const ctrl = new SurfaceGestureController(el as unknown as HTMLElement, {
      onStart: (x, y, pan) => starts.push([x, y, pan]),
      onDrag: (info) => drags.push(info),
      onEnd: () => {
        ends += 1;
      },
    });

    // Right click should be ignored
    el.dispatch("pointerdown", ptrEvent({ pointerId: 1, button: 2 }));
    expect(ctrl.isDragging()).toBe(false);
    expect(starts).toHaveLength(0);

    // Primary left-click with Shift => panMode = true
    el.dispatch("pointerdown", ptrEvent({ pointerId: 1, clientX: 50, clientY: 60, shiftKey: true }));
    expect(ctrl.isDragging()).toBe(true);
    expect(el.classList.contains("is-grabbing")).toBe(true);
    expect(el.captured.has(1)).toBe(true);
    expect(starts).toEqual([[50, 60, true]]);

    // Stray pointer IDs must be ignored completely
    el.dispatch("pointermove", ptrEvent({ pointerId: 99, clientX: 500, clientY: 500 }));
    el.dispatch("pointerup", ptrEvent({ pointerId: 99, clientX: 500, clientY: 500 }));
    expect(drags).toHaveLength(0);
    expect(ctrl.isDragging()).toBe(true);

    // Primary drag works cleanly
    el.dispatch("pointermove", ptrEvent({ pointerId: 1, clientX: 70, clientY: 85 }));
    expect(drags).toHaveLength(1);
    expect(drags[0]!.dx).toBe(20);
    expect(drags[0]!.dy).toBe(25);
    expect(drags[0]!.panMode).toBe(true);

    el.dispatch("pointerup", ptrEvent({ pointerId: 1, clientX: 70, clientY: 85 }));
    expect(ctrl.isDragging()).toBe(false);
    expect(el.classList.contains("is-grabbing")).toBe(false);
    expect(el.captured.size).toBe(0);
    expect(ends).toBe(1);

    ctrl.destroy();
  });

  it("cancels idempotently on mouse pointermove with buttons === 0 without firing onTap or onDrag", () => {
    const { el } = createHarness();
    const drags: DragMoveInfo[] = [];
    const taps: Array<[number, number]> = [];
    let ends = 0;

    const ctrl = new SurfaceGestureController(el as unknown as HTMLElement, {
      onDrag: (info) => drags.push(info),
      onTap: (x, y) => taps.push([x, y]),
      onEnd: () => {
        ends += 1;
      },
    });

    el.dispatch("pointerdown", ptrEvent({ pointerId: 1, clientX: 100, clientY: 100, buttons: 1 }));
    expect(ctrl.isDragging()).toBe(true);
    expect(el.classList.contains("is-grabbing")).toBe(true);

    // Button released off-window; browser delivers mouse pointermove with buttons === 0
    el.dispatch("pointermove", ptrEvent({ pointerId: 1, clientX: 140, clientY: 120, buttons: 0 }));
    expect(ctrl.isDragging()).toBe(false);
    expect(el.classList.contains("is-grabbing")).toBe(false);
    expect(el.captured.size).toBe(0);
    expect(drags).toHaveLength(0);
    expect(taps).toHaveLength(0);
    expect(ends).toBe(1);

    // Follow-up pointerup / lostpointercapture are idempotent no-ops
    el.dispatch("pointerup", ptrEvent({ pointerId: 1, clientX: 140, clientY: 120, buttons: 0 }));
    el.dispatch("lostpointercapture", ptrEvent({ pointerId: 1 }));
    expect(ends).toBe(1);
    expect(taps).toHaveLength(0);

    ctrl.destroy();
  });

  it("distinguishes confirmed tap (maxTravel <= 6px) from out-and-back drag (> 6px)", () => {
    const { el } = createHarness();
    const drags: DragMoveInfo[] = [];
    const taps: Array<[number, number]> = [];
    let ends = 0;

    const ctrl = new SurfaceGestureController(el as unknown as HTMLElement, {
      onDrag: (info) => drags.push(info),
      onTap: (x, y) => taps.push([x, y]),
      onEnd: () => {
        ends += 1;
      },
    });

    // 1) Small 5px jitter (hypot(3, 4) = 5 <= 6) => confirmed TAP, no drag
    el.dispatch("pointerdown", ptrEvent({ pointerId: 1, clientX: 100, clientY: 100 }));
    el.dispatch("pointermove", ptrEvent({ pointerId: 1, clientX: 103, clientY: 104 }));
    el.dispatch("pointerup", ptrEvent({ pointerId: 1, clientX: 103, clientY: 104 }));

    expect(drags).toHaveLength(0);
    expect(taps).toEqual([[103, 104]]);
    expect(ends).toBe(1);

    // 2) Out-and-back drag (15px out, then back to origin) => DRAG, no tap
    el.dispatch("pointerdown", ptrEvent({ pointerId: 2, clientX: 200, clientY: 200 }));
    el.dispatch("pointermove", ptrEvent({ pointerId: 2, clientX: 215, clientY: 200 }));
    el.dispatch("pointermove", ptrEvent({ pointerId: 2, clientX: 200, clientY: 200 }));
    el.dispatch("pointerup", ptrEvent({ pointerId: 2, clientX: 200, clientY: 200 }));

    expect(drags).toHaveLength(2);
    expect(drags[0]!.dx).toBe(15);
    expect(drags[1]!.dx).toBe(-15);
    expect(taps).toHaveLength(1); // Still only the first tap!
    expect(ends).toBe(2);

    ctrl.destroy();
  });

  it("cleans up idempotently on pointercancel, lostpointercapture, window blur, and visibilitychange", () => {
    const { win, doc, el } = createHarness();
    const taps: Array<[number, number]> = [];
    let ends = 0;

    const ctrl = new SurfaceGestureController(el as unknown as HTMLElement, {
      onTap: (x, y) => taps.push([x, y]),
      onEnd: () => {
        ends += 1;
      },
    });

    // pointercancel
    el.dispatch("pointerdown", ptrEvent({ pointerId: 1 }));
    el.dispatch("pointercancel", ptrEvent({ pointerId: 1 }));
    el.dispatch("pointercancel", ptrEvent({ pointerId: 1 }));
    expect(ctrl.isDragging()).toBe(false);
    expect(el.classList.contains("is-grabbing")).toBe(false);
    expect(ends).toBe(1);

    // lostpointercapture
    el.dispatch("pointerdown", ptrEvent({ pointerId: 2 }));
    el.dispatch("lostpointercapture", ptrEvent({ pointerId: 2 }));
    expect(ctrl.isDragging()).toBe(false);
    expect(ends).toBe(2);

    // window blur
    el.dispatch("pointerdown", ptrEvent({ pointerId: 3 }));
    win.dispatch("blur", {});
    win.dispatch("blur", {});
    expect(ctrl.isDragging()).toBe(false);
    expect(ends).toBe(3);

    // document visibilitychange -> hidden
    el.dispatch("pointerdown", ptrEvent({ pointerId: 4 }));
    doc.visibilityState = "hidden";
    doc.hidden = true;
    doc.dispatch("visibilitychange", {});
    expect(ctrl.isDragging()).toBe(false);
    expect(el.classList.contains("is-grabbing")).toBe(false);
    expect(ends).toBe(4);

    // None of the cancellation paths should ever trigger onTap
    expect(taps).toHaveLength(0);

    ctrl.destroy();
  });

  it("handles 2-finger pinch/pan with 2->1 contact rebasing and blocks onTap via gestureHadMultiTouch", () => {
    const { el } = createHarness();
    const pinchCalls: Array<[number, number, number, number, number]> = [];
    const drags: DragMoveInfo[] = [];
    const taps: Array<[number, number]> = [];
    let ends = 0;

    const ctrl = new SurfaceGestureController(el as unknown as HTMLElement, {
      onPinchPan: (cdx, cdy, scale, cx, cy) => pinchCalls.push([cdx, cdy, scale, cx, cy]),
      onDrag: (info) => drags.push(info),
      onTap: (x, y) => taps.push([x, y]),
      onEnd: () => {
        ends += 1;
      },
    });

    // Finger 1 & Finger 2 touch down
    el.dispatch("pointerdown", ptrEvent({ pointerId: 10, pointerType: "touch", clientX: 100, clientY: 100 }));
    el.dispatch("pointerdown", ptrEvent({ pointerId: 20, pointerType: "touch", clientX: 200, clientY: 100 }));
    // 3rd finger ignored while 2 are active
    el.dispatch("pointerdown", ptrEvent({ pointerId: 30, pointerType: "touch", clientX: 300, clientY: 300 }));
    el.dispatch("pointermove", ptrEvent({ pointerId: 30, pointerType: "touch", clientX: 400, clientY: 400 }));
    expect(pinchCalls).toHaveLength(0);

    // Spread Finger 2 from x=200 to x=300 => dist 100 -> 200 (scale=2), centroid (150,100) -> (200,100) (cdx=+50)
    el.dispatch("pointermove", ptrEvent({ pointerId: 20, pointerType: "touch", clientX: 300, clientY: 100 }));
    expect(pinchCalls).toHaveLength(1);
    expect(pinchCalls[0]![0]).toBeCloseTo(50, 6);
    expect(pinchCalls[0]![1]).toBeCloseTo(0, 6);
    expect(pinchCalls[0]![2]).toBeCloseTo(2.0, 6);
    expect(pinchCalls[0]![3]).toBeCloseTo(200, 6);
    expect(pinchCalls[0]![4]).toBeCloseTo(100, 6);

    // 2 -> 1 contact rebase: Finger 1 lifts, Finger 2 stays at (300, 100)
    el.dispatch("pointerup", ptrEvent({ pointerId: 10, pointerType: "touch", clientX: 100, clientY: 100 }));
    expect(ctrl.isDragging()).toBe(true);
    expect(ends).toBe(0);

    // Moving remaining Finger 2 produces clean relative drag with ZERO jump from Finger 1
    el.dispatch("pointermove", ptrEvent({ pointerId: 20, pointerType: "touch", clientX: 308, clientY: 105 }));
    expect(drags).toHaveLength(1);
    expect(drags[0]!.dx).toBe(8);
    expect(drags[0]!.dy).toBe(5);

    // Lifting Finger 2 ends gesture and blocks onTap
    el.dispatch("pointerup", ptrEvent({ pointerId: 20, pointerType: "touch", clientX: 308, clientY: 105 }));
    expect(ctrl.isDragging()).toBe(false);
    expect(taps).toHaveLength(0);
    expect(ends).toBe(1);

    // Pure pinch down-and-up with zero movement after 2->1 rebase MUST still block onTap!
    el.dispatch("pointerdown", ptrEvent({ pointerId: 40, pointerType: "touch", clientX: 120, clientY: 120 }));
    el.dispatch("pointerdown", ptrEvent({ pointerId: 50, pointerType: "touch", clientX: 180, clientY: 120 }));
    el.dispatch("pointerup", ptrEvent({ pointerId: 40, pointerType: "touch", clientX: 120, clientY: 120 }));
    el.dispatch("pointerup", ptrEvent({ pointerId: 50, pointerType: "touch", clientX: 180, clientY: 120 }));
    expect(taps).toHaveLength(0);
    expect(ends).toBe(2);

    ctrl.destroy();
  });

  it("ignores a 2nd finger completely in single-pointer mode (no onPinchPan)", () => {
    const { el } = createHarness();
    const drags: DragMoveInfo[] = [];
    const taps: Array<[number, number]> = [];
    let ends = 0;

    // No onPinchPan => maxPointers === 1 (e.g., 1D slider or Universe Atlas scrubber)
    const ctrl = new SurfaceGestureController(el as unknown as HTMLElement, {
      onDrag: (info) => drags.push(info),
      onEnd: () => {
        ends += 1;
      },
    });

    el.dispatch("pointerdown", ptrEvent({ pointerId: 1, pointerType: "touch", clientX: 40, clientY: 50 }));
    // Second finger lands, moves wildly, and lifts
    el.dispatch("pointerdown", ptrEvent({ pointerId: 2, pointerType: "touch", clientX: 300, clientY: 300 }));
    el.dispatch("pointermove", ptrEvent({ pointerId: 2, pointerType: "touch", clientX: 500, clientY: 500 }));
    el.dispatch("pointerup", ptrEvent({ pointerId: 2, pointerType: "touch", clientX: 500, clientY: 500 }));

    // Primary finger MUST remain active, unfrozen, and un-jumped!
    expect(ctrl.isDragging()).toBe(true);
    expect(ends).toBe(0);
    expect(drags).toHaveLength(0);

    el.dispatch("pointermove", ptrEvent({ pointerId: 1, pointerType: "touch", clientX: 65, clientY: 72 }));
    expect(drags).toHaveLength(1);
    expect(drags[0]!.dx).toBe(25);
    expect(drags[0]!.dy).toBe(22);

    el.dispatch("pointerup", ptrEvent({ pointerId: 1, pointerType: "touch", clientX: 65, clientY: 72 }));
    expect(ctrl.isDragging()).toBe(false);
    expect(ends).toBe(1);
    ctrl.destroy();

    // Also verify single-pointer mode with onTap doesn't let stray 2nd touch block tap
    const ctrlTap = new SurfaceGestureController(el as unknown as HTMLElement, {
      onTap: (x, y) => taps.push([x, y]),
    });
    el.dispatch("pointerdown", ptrEvent({ pointerId: 11, pointerType: "touch", clientX: 90, clientY: 90 }));
    el.dispatch("pointerdown", ptrEvent({ pointerId: 12, pointerType: "touch", clientX: 220, clientY: 220 }));
    el.dispatch("pointerup", ptrEvent({ pointerId: 12, pointerType: "touch", clientX: 220, clientY: 220 }));
    el.dispatch("pointerup", ptrEvent({ pointerId: 11, pointerType: "touch", clientX: 91, clientY: 91 }));
    expect(taps).toEqual([[91, 91]]);
    ctrlTap.destroy();
  });

  it("handles wheel, dblclick, shouldIgnoreTarget, onEnd(idleSec), and complete destroy() teardown", () => {
    vi.useFakeTimers();
    const { win, doc, el } = createHarness();
    const wheels: WheelGestureInfo[] = [];
    const dblClicks: Array<[number, number]> = [];
    const idleSecs: number[] = [];
    const ignoredNode = { tagName: "BUTTON" } as unknown as EventTarget;

    const ctrl = new SurfaceGestureController(el as unknown as HTMLElement, {
      shouldIgnoreTarget: (target) => target === ignoredNode,
      onWheel: (info) => wheels.push(info),
      onDoubleClick: (x, y) => dblClicks.push([x, y]),
      onEnd: (idle) => idleSecs.push(idle),
    });

    // Ignored target gets skipped
    const ignoredWheel = wheelEvent({ target: ignoredNode });
    el.dispatch("wheel", ignoredWheel);
    expect(ignoredWheel.defaultPrevented).toBe(false);
    expect(wheels).toHaveLength(0);

    // Active wheel normalizes line mode & pinch flag
    const pinchWheel = wheelEvent({ deltaX: 0, deltaY: -4, deltaMode: 1, ctrlKey: true, clientX: 320, clientY: 210 });
    el.dispatch("wheel", pinchWheel);
    expect(pinchWheel.defaultPrevented).toBe(true);
    expect(wheels).toEqual([
      { deltaX: 0, deltaY: -64, isPinch: true, clientX: 320, clientY: 210 },
    ]);

    // Double click
    el.dispatch("dblclick", { clientX: 123, clientY: 456, target: null });
    expect(dblClicks).toEqual([[123, 456]]);

    // Idle time measurement on release
    el.dispatch("pointerdown", ptrEvent({ pointerId: 5, clientX: 10, clientY: 10 }));
    vi.advanceTimersByTime(150);
    el.dispatch("pointerup", ptrEvent({ pointerId: 5, clientX: 10, clientY: 10 }));
    expect(idleSecs).toHaveLength(1);
    expect(idleSecs[0]!).toBeCloseTo(0.15, 2);

    // Start a drag and call destroy() mid-drag => cleans class, captures, and ALL listeners
    el.dispatch("pointerdown", ptrEvent({ pointerId: 6, clientX: 10, clientY: 10 }));
    expect(ctrl.isDragging()).toBe(true);
    expect(el.listenerCount()).toBeGreaterThan(0);
    expect(win.listenerCount()).toBeGreaterThan(0);
    expect(doc.listenerCount()).toBeGreaterThan(0);

    ctrl.destroy();
    ctrl.destroy(); // Idempotent

    expect(ctrl.isDragging()).toBe(false);
    expect(el.classList.contains("is-grabbing")).toBe(false);
    expect(el.captured.size).toBe(0);
    expect(el.listenerCount()).toBe(0);
    expect(win.listenerCount()).toBe(0);
    expect(doc.listenerCount()).toBe(0);
    expect(idleSecs).toHaveLength(2);

    // Post-destroy events must fire nothing
    el.dispatch("pointerdown", ptrEvent({ pointerId: 7 }));
    el.dispatch("wheel", wheelEvent());
    el.dispatch("dblclick", { clientX: 1, clientY: 2, target: null });
    expect(ctrl.isDragging()).toBe(false);
    expect(wheels).toHaveLength(1);
    expect(dblClicks).toHaveLength(1);
  });
});

describe("TapestryRenderer coordinate mapping, landmark hit-testing, and progressive refinement", () => {
  it("performs exact screenToCoords round-trips across Reference, Full Cycle, and deep 2000x zoom views", () => {
    const gpuCanvas = makeMockCanvas(960, 480);
    const overlayCanvas = makeMockCanvas(960, 480);
    const renderer = new TapestryRenderer(gpuCanvas, overlayCanvas);
    renderer.resize(960, 480);

    const views: TapestryView[] = [
      { omMin: 0.08781, omMax: 0.94264, thMin: 0, thMax: 1 },
      { omMin: 0, omMax: 1, thMin: 0, thMax: 1 },
      { omMin: 0.36275, omMax: 0.36325, thMin: 0.2495, thMax: 0.25 },
    ];

    for (const view of views) {
      // Exact corners: top-left=(omMin, thMax), bottom-right=(omMax, thMin)
      expect(renderer.screenToCoords(0, 0, view)).toEqual({
        omega: view.omMin,
        theta: view.thMax,
      });
      expect(renderer.screenToCoords(960, 480, view)).toEqual({
        omega: view.omMax,
        theta: view.thMin,
      });

      // Exact round-trip on interior samples
      const samples: Array<[number, number]> = [
        [0.125, 0.2],
        [0.5, 0.5],
        [0.783, 0.917],
      ];
      for (const [u, v] of samples) {
        const lx = u * 960;
        const ly = v * 480;
        const { omega, theta } = renderer.screenToCoords(lx, ly, view);
        const backX = ((omega - view.omMin) / (view.omMax - view.omMin)) * 960;
        const backY = ((view.thMax - theta) / (view.thMax - view.thMin)) * 480;
        expect(backX).toBeCloseTo(lx, 9);
        expect(backY).toBeCloseTo(ly, 9);
      }
    }

    renderer.destroy();
  });

  it("hit-tests visible landmarks accurately and stays clean on narrow 360px viewports", () => {
    const gpuCanvas = makeMockCanvas(800, 420);
    const overlayCanvas = makeMockCanvas(800, 420);
    const renderer = new TapestryRenderer(gpuCanvas, overlayCanvas);
    renderer.resize(800, 420);

    const view: TapestryView = { omMin: 0.08781, omMax: 0.94264, thMin: 0, thMax: 1 };
    const landmarks = [
      { id: "calm-home-lock", label: "Calm Lock", omega: 0.145 },
      { id: "split-beat-eyes", label: "1:3 Eyes", omega: 0.363 },
      { id: "half-beat-bridge", label: "1:2 Bridge", omega: 0.5 },
    ];
    const baseOpts: TapestryOverlayOptions = {
      view,
      probeOmega: 0.5,
      hoverOmega: null,
      probeOrbitPoints: new Float32Array([0.25, 0.75]),
      probeTone: "ivory",
      mathLens: false,
      showLandmarks: true,
      landmarks,
      compareSplit: null,
      pulsePhase: 0.25,
      isLockedPin: true,
    };

    const bridgeX = ((0.5 - view.omMin) / (view.omMax - view.omMin)) * 800;
    expect(renderer.hitTestLandmark(bridgeX, 58, baseOpts)).toBe("half-beat-bridge");
    // Empty space far below landmark strip returns null
    expect(renderer.hitTestLandmark(bridgeX, 300, baseOpts)).toBeNull();
    // Disabled landmarks always return null
    expect(
      renderer.hitTestLandmark(bridgeX, 58, { ...baseOpts, showLandmarks: false }),
    ).toBeNull();

    // Narrow mobile viewport (360px) still hit-tests cleanly without throwing
    renderer.resize(360, 280);
    const narrowBridgeX = ((0.5 - view.omMin) / (view.omMax - view.omMin)) * 360;
    const hitNarrow = renderer.hitTestLandmark(narrowBridgeX, 46, baseOpts);
    expect(hitNarrow).toBe("half-beat-bridge");

    renderer.destroy();
  });

  it("refines monotonically without workers and reuses the completed view", async () => {
    const wasmPath = resolve(process.cwd(), "public/wasm/circle_wasm.wasm");
    const wasm = await CircleWasmBridge.fromBytes(readFileSync(wasmPath));

    const gpuCanvas = makeMockCanvas(480, 240);
    const overlayCanvas = makeMockCanvas(480, 240);
    const renderer = new TapestryRenderer(gpuCanvas, overlayCanvas);
    const backend = await renderer.init();
    expect(backend).toBe("canvas2d");
    renderer.resize(480, 240);

    const view: TapestryView = { omMin: 0, omMax: 1, thMin: 0, thMax: 1 };
    renderer.scheduleRender(wasm, 1.3, 0, view);
    expect(renderer.isRefining()).toBe(true);
    expect(renderer.getRefinementProgress()).toBe(0);

    let ticks = 0;
    let prevProgress = 0;
    while (renderer.isRefining()) {
      const stepped = renderer.tickRefinement(wasm);
      expect(stepped).toBe(true);
      const prog = renderer.getRefinementProgress();
      expect(prog).toBeGreaterThanOrEqual(prevProgress);
      prevProgress = prog;
      ticks += 1;
      expect(ticks).toBeLessThan(30);
    }

    expect(ticks).toBeGreaterThan(1);
    expect(renderer.getRefinementProgress()).toBe(1);
    renderer.scheduleRender(wasm, 1.3, 0, view);
    expect(renderer.isRefining()).toBe(false);
    expect(renderer.tickRefinement(wasm)).toBe(false);

    renderer.destroy();
    wasm.dispose();
  });

  it("finishes a full-size scan frame, coalesces new inputs, and ignores a late preview on release", async () => {
    const wasmPath = resolve(process.cwd(), "public/wasm/circle_wasm.wasm");
    const wasm = await CircleWasmBridge.fromBytes(readFileSync(wasmPath));
    const renderer = new TapestryRenderer(makeMockCanvas(960, 480), makeMockCanvas(960, 480));
    const jobs: Parameters<TapestryWorkerPool["render"]>[] = [];
    renderer.setWorkers({
      isAvailable: true,
      render(...job: Parameters<TapestryWorkerPool["render"]>) {
        jobs.push(job);
        return true;
      },
      cancel() {},
      destroy() {},
    } as TapestryWorkerPool);

    const view: TapestryView = { omMin: 0, omMax: 1, thMin: 0, thMax: 1 };
    const finishJob = (index: number): void => {
      const [params, callbacks] = jobs[index]!;
      callbacks.onFrame(new Uint8ClampedArray(params.width * params.height * 4));
    };

    renderer.scheduleMotion(wasm, 1.4, 0, view, "parameters");
    renderer.scheduleMotion(wasm, 1.5, 0, view, "parameters");
    renderer.scheduleMotion(wasm, 1.6, 0, view, "parameters");
    expect(jobs).toHaveLength(1);
    expect(jobs[0]![0]).toMatchObject({ width: 960, height: 480, k: 1.4 });

    finishJob(0);
    expect(jobs).toHaveLength(2);
    expect(jobs[1]![0]).toMatchObject({ width: 960, height: 480, k: 1.6 });
    renderer.scheduleRender(wasm, 1.6, 0, view);
    expect(jobs).toHaveLength(3);
    expect(jobs[2]![0]).toMatchObject({ width: 960, height: 480, nTrans: 1500, nPlot: 2200 });

    finishJob(1);
    expect(renderer.isRefining()).toBe(true);
    finishJob(2);
    expect(renderer.isRefining()).toBe(false);
    renderer.scheduleRender(wasm, 1.6, 0, view);
    expect(jobs).toHaveLength(3);

    renderer.destroy();
    wasm.dispose();
  });

  it("draws zero Greek/math jargon in default overlay mode, reveals Ω/θ in Math Lens, and labels compare curtain", () => {
    const drawnTexts: string[] = [];
    const mock2dCtx = {
      save() {},
      restore() {},
      setTransform() {},
      clearRect() {},
      fillRect() {},
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      quadraticCurveTo() {},
      arc() {},
      rect() {},
      clip() {},
      fill() {},
      stroke() {},
      setLineDash() {},
      translate() {},
      rotate() {},
      drawImage() {},
      createLinearGradient() {
        return { addColorStop() {} };
      },
      measureText(txt: string) {
        return { width: txt.length * 6.5 };
      },
      fillText(txt: string) {
        drawnTexts.push(txt);
      },
    } as unknown as CanvasRenderingContext2D;

    const gpuCanvas = makeMockCanvas(800, 420);
    const overlayCanvas = {
      width: 800,
      height: 420,
      clientWidth: 800,
      clientHeight: 420,
      getContext: () => mock2dCtx,
    } as unknown as HTMLCanvasElement;

    const renderer = new TapestryRenderer(gpuCanvas, overlayCanvas);
    renderer.resize(800, 420);

    const view: TapestryView = { omMin: 0.08781, omMax: 0.94264, thMin: 0, thMax: 1 };
    const baseOpts: TapestryOverlayOptions = {
      view,
      probeOmega: 0.5,
      hoverOmega: 0.363,
      probeOrbitPoints: new Float32Array([0.25, 0.75]),
      probeTone: "gold",
      mathLens: false,
      showLandmarks: true,
      landmarks: [{ id: "half-beat-bridge", label: "Half-Beat Bridge", omega: 0.5 }],
      compareSplit: 0.5,
      pulsePhase: 0.4,
      isLockedPin: true,
    };

    // Default conceptual mode: zero Greek symbols, includes Natural Pace & Compare labels
    renderer.drawOverlay(baseOpts);
    const defaultText = drawnTexts.join(" | ");
    expect(defaultText).toContain("Natural Pace");
    expect(defaultText).toContain("Cycle Position");
    expect(defaultText).toContain("Reference");
    expect(defaultText).toContain("Live Simulation");
    expect(defaultText).not.toMatch(/[Ωθλ]|Lyapunov|bifurcation/i);

    // Math Lens mode: reveals Ω and θ numeric ticks
    drawnTexts.length = 0;
    renderer.drawOverlay({ ...baseOpts, mathLens: true });
    const mathText = drawnTexts.join(" | ");
    expect(mathText).toContain("Ω");
    expect(mathText).toContain("θ");

    renderer.destroy();
  });

  it("keeps cursor-anchor error strictly under 0.5 px across 50 consecutive zooms to 2000x", () => {
    const gpuCanvas = makeMockCanvas(1000, 668);
    const overlayCanvas = makeMockCanvas(1000, 668);
    const renderer = new TapestryRenderer(gpuCanvas, overlayCanvas);
    renderer.resize(1000, 668);

    const cases: Array<{
      name: string;
      initialView: TapestryView;
      baseOmSpan: number;
      lx: number;
      ly: number;
    }> = [
      {
        name: "Full Cycle center pin (Ω = 0.5000)",
        initialView: { omMin: 0, omMax: 1, thMin: 0, thMax: 1 },
        baseOmSpan: 1.0,
        lx: 500,
        ly: 334,
      },
      {
        name: "Full Cycle off-center point",
        initialView: { omMin: 0, omMax: 1, thMin: 0, thMax: 1 },
        baseOmSpan: 1.0,
        lx: 317.4,
        ly: 211.6,
      },
      {
        name: "Reference Tapestry off-center point",
        initialView: { omMin: 0.08781, omMax: 0.94264, thMin: 0, thMax: 1 },
        baseOmSpan: 0.94264 - 0.08781,
        lx: 789.2,
        ly: 499.3,
      },
    ];

    for (const tc of cases) {
      let view: TapestryView = { ...tc.initialView };
      const initialAnchor = renderer.screenToCoords(tc.lx, tc.ly, view);
      const minOmSpan = tc.baseOmSpan / 2000;
      const minThSpan = 1.0 / 2000;

      for (let step = 0; step < 50; step++) {
        view = renderer.zoomViewAround(
          view,
          tc.lx,
          tc.ly,
          0.84,
          minOmSpan,
          minThSpan,
        );
        const projected = renderer.coordsToScreen(
          initialAnchor.omega,
          initialAnchor.theta,
          view,
        );
        expect(
          Math.abs(projected.lx - tc.lx),
          `${tc.name} step ${step + 1} X drift`,
        ).toBeLessThan(0.5);
        expect(
          Math.abs(projected.ly - tc.ly),
          `${tc.name} step ${step + 1} Y drift`,
        ).toBeLessThan(0.5);
      }

      const finalZoomX = tc.baseOmSpan / (view.omMax - view.omMin);
      const finalZoomY = 1.0 / (view.thMax - view.thMin);
      expect(finalZoomX).toBeCloseTo(2000, 4);
      expect(finalZoomY).toBeCloseTo(2000, 4);
    }

    renderer.destroy();
  });

  it("keeps the selected point under a pinch midpoint that moves while zooming", () => {
    const renderer = new TapestryRenderer(makeMockCanvas(1000, 600), makeMockCanvas(1000, 600));
    const view: TapestryView = { omMin: 0.2, omMax: 0.8, thMin: 0.2, thMax: 0.8 };
    const start = { lx: 320, ly: 270 };
    const destination = { lx: 465, ly: 340 };
    const anchor = renderer.screenToCoords(start.lx, start.ly, view);
    const next = renderer.zoomViewAround(view, start.lx, start.ly, 0.4, 0.0005, 0.0005, destination);
    const point = renderer.coordsToScreen(anchor.omega, anchor.theta, next);

    expect(point.lx).toBeCloseTo(destination.lx, 9);
    expect(point.ly).toBeCloseTo(destination.ly, 9);
    renderer.destroy();
  });

  it("ignores refinement ticks safely after WASM disposal without throwing", async () => {
    const wasmPath = resolve(process.cwd(), "public/wasm/circle_wasm.wasm");
    const wasm = await CircleWasmBridge.fromBytes(readFileSync(wasmPath));

    const gpuCanvas = makeMockCanvas(480, 240);
    const overlayCanvas = makeMockCanvas(480, 240);
    const renderer = new TapestryRenderer(gpuCanvas, overlayCanvas);
    await renderer.init();
    renderer.resize(480, 240);

    const view: TapestryView = { omMin: 0, omMax: 1, thMin: 0, thMax: 1 };
    renderer.scheduleRender(wasm, 1.3, 0, view);
    expect(renderer.isRefining()).toBe(true);

    wasm.dispose();
    expect(() => renderer.tickRefinement(wasm)).not.toThrow();
    expect(renderer.tickRefinement(wasm)).toBe(false);
    expect(renderer.isRefining()).toBe(false);
    expect(() => renderer.scheduleRender(wasm, 1.3, 0, view)).not.toThrow();

    renderer.destroy();
  });

  it("verifies Jump Nearby target for Half-Beat Bridge (Ω = 0.41, K = 1.3) sits safely in chaos away from cliff", async () => {
    const wasmPath = resolve(process.cwd(), "public/wasm/circle_wasm.wasm");
    const wasm = await CircleWasmBridge.fromBytes(readFileSync(wasmPath));
    const probe = wasm.probeColumn(0.41, 1.3, 0);
    expect(probe.nearCliff).toBe(false);
    expect(probe.lyapunov).toBeGreaterThan(0.002);
    wasm.dispose();
  });
});

function createSpyCanvas2dContext(drawnTexts: string[]): CanvasRenderingContext2D {
  return {
    save() {},
    restore() {},
    setTransform() {},
    clearRect() {},
    fillRect() {},
    strokeRect() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    arc() {},
    rect() {},
    clip() {},
    fill() {},
    stroke() {},
    setLineDash() {},
    translate() {},
    rotate() {},
    drawImage() {},
    createRadialGradient() {
      return { addColorStop() {} };
    },
    createLinearGradient() {
      return { addColorStop() {} };
    },
    measureText(txt: string) {
      return { width: txt.length * 5.2 };
    },
    fillText(txt: string) {
      drawnTexts.push(txt);
    },
  } as unknown as CanvasRenderingContext2D;
}

describe("Wave 3 probe & atlas panel regressions", () => {
  it("BeatClockPanel displays 'Steady Spacing' and exact scientific Δθ in neutral coasting", () => {
    const drawnTexts: string[] = [];
    const ctx = createSpyCanvas2dContext(drawnTexts);
    const canvas = {
      width: 220,
      height: 220,
      clientWidth: 220,
      clientHeight: 220,
      getContext: () => ctx,
    } as unknown as HTMLCanvasElement;

    const panel = new BeatClockPanel(canvas);
    panel.resize(220, 220);

    const neutralProbe: ProbeTelemetry = {
      omega: 0.38,
      k: 0,
      a2: 0,
      lyapunov: 0,
      winding: 0.38,
      windingNum: 0,
      windingDen: 0,
      period: 0,
      minSlope: 1,
      hasFold: false,
      nearCliff: false,
      bistable: false,
      orbitPoints: new Float32Array([0.1, 0.48, 0.86]),
      returnCurve: new Float32Array(0),
    };
    const twin: TwinSnapshot = {
      thetaA: 0.25,
      thetaB: 0.2501,
      separation: 1e-4,
      maxSeparation: 1e-4,
      eps0: 1e-4,
      kickCount: 24,
      omega: 0.38,
      k: 0,
      cobweb: new Float32Array(0),
      cobwebB: new Float32Array(0),
    };

    panel.render(neutralProbe, twin, false, 0.2);
    const conceptual = drawnTexts.join(" | ");
    expect(conceptual).toContain("Steady Spacing");
    expect(conceptual).not.toContain("Snapped Together");

    drawnTexts.length = 0;
    panel.render(neutralProbe, twin, true, 0.2);
    const mathText = drawnTexts.join(" | ");
    expect(mathText).toContain("Δθ 1.0e-4");
    expect(mathText).not.toContain("Δθ 0.000");
  });

  it("FoldingCurvePanel displays explicit title 'Folding Curve' and color key without jargon", () => {
    const drawnTexts: string[] = [];
    const ctx = createSpyCanvas2dContext(drawnTexts);
    const canvas = {
      width: 180,
      height: 210,
      clientWidth: 180,
      clientHeight: 210,
      getContext: () => ctx,
    } as unknown as HTMLCanvasElement;

    const panel = new FoldingCurvePanel(canvas);
    panel.resize(180, 210);

    const probe: ProbeTelemetry = {
      omega: 0.5,
      k: 1.3,
      a2: 0,
      lyapunov: -0.35,
      winding: 0.5,
      windingNum: 1,
      windingDen: 2,
      period: 2,
      minSlope: -0.3,
      hasFold: true,
      nearCliff: false,
      bistable: false,
      orbitPoints: new Float32Array([0.25, 0.75]),
      returnCurve: new Float32Array([0, 0.5, -0.3, 0.5, 0.0, 2.3, 1, 0.5, -0.3]),
    };
    const twin: TwinSnapshot = {
      thetaA: 0.25,
      thetaB: 0.2501,
      separation: 1e-4,
      maxSeparation: 1e-4,
      eps0: 1e-4,
      kickCount: 4,
      omega: 0.5,
      k: 1.3,
      cobweb: new Float32Array(0),
      cobwebB: new Float32Array(0),
    };

    panel.render(probe, twin, false);
    const out = drawnTexts.join(" | ");
    expect(out).toContain("Folding Curve");
    expect(out).toContain("Ivory: Smooth");
    expect(out).toContain("Crimson: Fold");
    expect(out).toContain("Cyan: Trail");
    expect(out).not.toMatch(/[Ωθλ]/);
  });

  it("UniverseAtlasPanel freezes dragRect against mid-drag reflow and preserves Ω on ▲▼ handle press", () => {
    const { el } = createHarness();
    const drawnTexts: string[] = [];
    const ctx = createSpyCanvas2dContext(drawnTexts);

    let currentTop = 858;
    const atlasEl = Object.assign(el, {
      width: 340,
      height: 164,
      clientWidth: 340,
      clientHeight: 164,
      getContext: () => ctx,
      getBoundingClientRect: () => ({
        left: 1000,
        top: currentTop,
        width: 340,
        height: 164,
      }),
    }) as unknown as HTMLCanvasElement & MockElement;

    const picks: Array<{ omega: number; k: number; dragging: boolean }> = [];
    const panel = new UniverseAtlasPanel(atlasEl, (omega, k, dragging) => {
      picks.push({ omega, k, dragging });
    });
    panel.resize(340, 164);

    const dummyAtlas: AtlasBuffers = {
      width: 0,
      height: 0,
      doneRows: 0,
      rgba: new Uint8ClampedArray(0),
      lyap: new Float32Array(0),
      windingDen: new Int32Array(0),
      period: new Int32Array(0),
    };

    // Render at Ω = 0.5000, K = 1.300 (plot: left=22, right=12 -> w=306; top=8, bottom=21 -> h=135)
    panel.render(dummyAtlas, 0.5, 1.3, 0, 3.2, false, 0);

    // 1) Press directly on the right-side ▲▼ handle at ySlice for K = 1.300
    const ySlice = 8 + ((3.2 - 1.3) / 3.2) * 135;
    const handleClientX = 1000 + 329;
    const handleClientY = currentTop + ySlice;

    el.dispatch("pointerdown", ptrEvent({ pointerId: 1, clientX: handleClientX, clientY: handleClientY }));
    expect(picks).toHaveLength(1);
    expect(picks[0]!.omega).toBeCloseTo(0.5, 6);
    expect(picks[0]!.k).toBeCloseTo(1.3, 4);

    // 2) Simulate 54 px upward layout reflow above the Atlas mid-drag (QA2 #2)!
    currentTop = 804;
    el.dispatch("pointermove", ptrEvent({ pointerId: 1, clientX: handleClientX, clientY: handleClientY - 4 }));
    el.dispatch("pointermove", ptrEvent({ pointerId: 1, clientX: handleClientX, clientY: handleClientY - 8 }));

    expect(picks).toHaveLength(3);
    // Ω stays locked at 0.5000 throughout vertical handle drag!
    expect(picks[1]!.omega).toBeCloseTo(0.5, 6);
    expect(picks[2]!.omega).toBeCloseTo(0.5, 6);
    // K MUST increase monotonically when dragging upward despite the 54px reflow!
    expect(picks[1]!.k).toBeGreaterThan(picks[0]!.k);
    expect(picks[2]!.k).toBeGreaterThan(picks[1]!.k);

    el.dispatch("pointerup", ptrEvent({ pointerId: 1, clientX: handleClientX, clientY: handleClientY - 8 }));
    expect(picks[3]!.dragging).toBe(false);
    expect(picks[3]!.omega).toBeCloseTo(0.5, 6);

    panel.destroy();
  });
});
