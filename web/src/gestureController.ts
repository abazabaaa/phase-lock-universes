/**
 * Bulletproof multi-input pointer, pinch/pan, tap, wheel, and double-click
 * gesture controller for interactive canvas surfaces.
 *
 * Key invariants:
 * - Single-primary pointer ID ownership; `maxPointers = handlers.onPinchPan ? 2 : 1`
 *   so 1D / click-drag surfaces never freeze or jump when a 2nd finger touches down.
 * - Clean 2-finger pinch/pan with 2 -> 1 contact rebasing and `gestureHadMultiTouch`
 *   permanently blocking `onTap` for the remainder of that gesture.
 * - Idempotent cleanup across `pointerup`, `pointercancel`, `lostpointercapture`,
 *   `window blur`, `document visibilitychange`, and mouse `pointermove` with `buttons === 0`.
 * - Confirmed tap-vs-drag using maximum displacement (`maxTravel <= 6px`), `.is-grabbing`
 *   class synchronization, and full listener teardown in `destroy()`.
 */

export interface DragMoveInfo {
  dx: number;
  dy: number;
  clientX: number;
  clientY: number;
  panMode: boolean;
  dtSec: number;
}

export interface WheelGestureInfo {
  deltaX: number;
  deltaY: number;
  isPinch: boolean;
  clientX: number;
  clientY: number;
}

export interface GestureHandlers {
  shouldIgnoreTarget?: (target: EventTarget | null) => boolean;
  onStart?: (clientX: number, clientY: number, panMode: boolean) => void;
  onDrag?: (info: DragMoveInfo) => void;
  onPinchPan?: (
    cdx: number,
    cdy: number,
    scale: number,
    cx: number,
    cy: number,
  ) => void;
  onTap?: (clientX: number, clientY: number) => void;
  onEnd?: (idleSec: number) => void;
  onWheel?: (info: WheelGestureInfo) => void;
  onDoubleClick?: (clientX: number, clientY: number) => void;
}

const TAP_MAX_TRAVEL_PX = 6;
const WHEEL_LINE_HEIGHT_PX = 16;
const DEFAULT_VIEWPORT_HEIGHT_PX = 800;
const MIN_PINCH_DIST_PX = 4;

interface TrackedPointer {
  id: number;
  x: number;
  y: number;
  startX: number;
  startY: number;
  pointerType: string;
}

function nowMs(): number {
  if (typeof performance !== "undefined" && typeof performance.now === "function") {
    return performance.now();
  }
  return Date.now();
}

function safeFinite(value: number): number {
  return Number.isFinite(value) ? value : 0;
}

/**
 * Normalizes `WheelEvent` deltas into CSS pixels regardless of `deltaMode`
 * (`0 = pixel`, `1 = line`, `2 = page`).
 */
export function normalizeWheelDeltas(
  deltaX: number,
  deltaY: number,
  deltaMode: number,
  viewportHeight?: number,
): [number, number] {
  const dx = safeFinite(deltaX);
  const dy = safeFinite(deltaY);

  if (deltaMode === 1) {
    return [dx * WHEEL_LINE_HEIGHT_PX, dy * WHEEL_LINE_HEIGHT_PX];
  }
  if (deltaMode === 2) {
    const pageH =
      viewportHeight !== undefined && Number.isFinite(viewportHeight) && viewportHeight > 0
        ? viewportHeight
        : typeof window !== "undefined" && window.innerHeight > 0
          ? window.innerHeight
          : DEFAULT_VIEWPORT_HEIGHT_PX;
    return [dx * pageH, dy * pageH];
  }
  return [dx, dy];
}

export class SurfaceGestureController {
  private readonly el: HTMLElement;
  private readonly handlers: GestureHandlers;
  private readonly maxPointers: number;
  private readonly doc: Document | null;
  private readonly win: Window | null;

  private readonly activePointers = new Map<number, TrackedPointer>();
  private primaryPointerId: number | null = null;
  private sessionActive = false;
  private panMode = false;
  private gestureHadMultiTouch = false;
  private dragCommitted = false;
  private maxTravelPx = 0;
  private lastMoveTimeMs = 0;

  private prevPinchCx = 0;
  private prevPinchCy = 0;
  private prevPinchDist = 0;

  private destroyed = false;

  constructor(el: HTMLElement, handlers: GestureHandlers) {
    this.el = el;
    this.handlers = handlers;
    this.maxPointers = handlers.onPinchPan ? 2 : 1;
    this.doc = el.ownerDocument ?? (typeof document !== "undefined" ? document : null);
    this.win =
      el.ownerDocument?.defaultView ?? (typeof window !== "undefined" ? window : null);

    this.el.addEventListener("pointerdown", this.handlePointerDown);
    this.el.addEventListener("pointermove", this.handlePointerMove);
    this.el.addEventListener("pointerup", this.handlePointerUp);
    this.el.addEventListener("pointercancel", this.handlePointerCancel);
    this.el.addEventListener("lostpointercapture", this.handleLostPointerCapture);
    this.el.addEventListener("wheel", this.handleWheel, { passive: false });
    this.el.addEventListener("dblclick", this.handleDoubleClick);

    if (this.win) {
      this.win.addEventListener("blur", this.handleWindowBlur);
      this.win.addEventListener("pointerup", this.handlePointerUp);
      this.win.addEventListener("pointercancel", this.handlePointerCancel);
    }
    if (this.doc) {
      this.doc.addEventListener("visibilitychange", this.handleVisibilityChange);
    }
  }

  isDragging(): boolean {
    return this.sessionActive;
  }

  destroy(): void {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;
    this.cancelAllPointers();

    this.el.removeEventListener("pointerdown", this.handlePointerDown);
    this.el.removeEventListener("pointermove", this.handlePointerMove);
    this.el.removeEventListener("pointerup", this.handlePointerUp);
    this.el.removeEventListener("pointercancel", this.handlePointerCancel);
    this.el.removeEventListener("lostpointercapture", this.handleLostPointerCapture);
    this.el.removeEventListener("wheel", this.handleWheel);
    this.el.removeEventListener("dblclick", this.handleDoubleClick);

    if (this.win) {
      this.win.removeEventListener("blur", this.handleWindowBlur);
      this.win.removeEventListener("pointerup", this.handlePointerUp);
      this.win.removeEventListener("pointercancel", this.handlePointerCancel);
    }
    if (this.doc) {
      this.doc.removeEventListener("visibilitychange", this.handleVisibilityChange);
    }
  }

  private tryCapture(pointerId: number): void {
    try {
      if (typeof this.el.setPointerCapture === "function") {
        this.el.setPointerCapture(pointerId);
      }
    } catch {
      // Synthetic events or non-active pointers may reject capture safely.
    }
  }

  private tryReleaseCapture(pointerId: number): void {
    try {
      if (
        typeof this.el.hasPointerCapture === "function" &&
        typeof this.el.releasePointerCapture === "function"
      ) {
        if (this.el.hasPointerCapture(pointerId)) {
          this.el.releasePointerCapture(pointerId);
        }
      } else if (typeof this.el.releasePointerCapture === "function") {
        this.el.releasePointerCapture(pointerId);
      }
    } catch {
      // Idempotent release if capture was already dropped.
    }
  }

  private getTwoPointers(): [TrackedPointer, TrackedPointer] | null {
    if (this.activePointers.size !== 2) {
      return null;
    }
    const iter = this.activePointers.values();
    const first = iter.next().value;
    const second = iter.next().value;
    if (!first || !second) {
      return null;
    }
    return [first, second];
  }

  private syncPinchBaseline(): void {
    const pair = this.getTwoPointers();
    if (!pair) {
      return;
    }
    const [a, b] = pair;
    this.prevPinchCx = 0.5 * (a.x + b.x);
    this.prevPinchCy = 0.5 * (a.y + b.y);
    this.prevPinchDist = Math.hypot(b.x - a.x, b.y - a.y);
  }

  private rebaseRemainingPointer(now: number): void {
    const remaining = this.activePointers.values().next().value as TrackedPointer | undefined;
    if (!remaining) {
      return;
    }
    this.primaryPointerId = remaining.id;
    remaining.startX = remaining.x;
    remaining.startY = remaining.y;
    this.dragCommitted = true;
    this.lastMoveTimeMs = now;
  }

  private finishSession(now: number, tapCoords: { x: number; y: number } | null): void {
    if (!this.sessionActive && this.activePointers.size === 0) {
      this.el.classList?.remove("is-grabbing");
      return;
    }
    const wasActive = this.sessionActive;
    const idleSec = Math.max(0, (now - this.lastMoveTimeMs) / 1000);

    for (const id of this.activePointers.keys()) {
      this.tryReleaseCapture(id);
    }
    this.activePointers.clear();
    this.primaryPointerId = null;
    this.sessionActive = false;
    this.panMode = false;
    this.gestureHadMultiTouch = false;
    this.dragCommitted = false;
    this.maxTravelPx = 0;
    this.prevPinchDist = 0;
    this.el.classList?.remove("is-grabbing");

    if (tapCoords && wasActive) {
      this.handlers.onTap?.(tapCoords.x, tapCoords.y);
    }
    if (wasActive) {
      this.handlers.onEnd?.(idleSec);
    }
  }

  private cancelAllPointers(): void {
    if (!this.sessionActive && this.activePointers.size === 0) {
      this.el.classList?.remove("is-grabbing");
      return;
    }
    this.finishSession(nowMs(), null);
  }

  private readonly handlePointerDown = (e: PointerEvent): void => {
    if (this.destroyed) {
      return;
    }
    if (this.handlers.shouldIgnoreTarget?.(e.target)) {
      return;
    }
    // For mouse input, only accept left (0) or middle (1) button presses.
    if (e.pointerType === "mouse" && e.button !== 0 && e.button !== 1) {
      return;
    }

    // Strict pointer-count guard: extra fingers are completely ignored so 1D/click-drag
    // surfaces never freeze, jump, or corrupt primary pointer ownership.
    if (!this.activePointers.has(e.pointerId) && this.activePointers.size >= this.maxPointers) {
      return;
    }

    const now = nowMs();
    const track: TrackedPointer = {
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      startX: e.clientX,
      startY: e.clientY,
      pointerType: e.pointerType || "mouse",
    };

    const wasEmpty = this.activePointers.size === 0;
    this.activePointers.set(e.pointerId, track);
    this.tryCapture(e.pointerId);

    if (wasEmpty) {
      this.primaryPointerId = e.pointerId;
      this.sessionActive = true;
      this.gestureHadMultiTouch = false;
      this.maxTravelPx = 0;
      // When no onTap handler is registered (e.g., 1D/2D scrubber), start dragging immediately.
      this.dragCommitted = !this.handlers.onTap;
      this.panMode =
        (e.pointerType === "mouse" && e.button === 1) ||
        Boolean(e.shiftKey || e.metaKey || e.altKey);
      this.lastMoveTimeMs = now;
      this.el.classList?.add("is-grabbing");
      this.handlers.onStart?.(e.clientX, e.clientY, this.panMode);
    } else if (this.activePointers.size === 2) {
      this.gestureHadMultiTouch = true;
      this.dragCommitted = true;
      this.lastMoveTimeMs = now;
      this.syncPinchBaseline();
    }
  };

  private readonly handlePointerMove = (e: PointerEvent): void => {
    if (this.destroyed || !this.sessionActive) {
      return;
    }

    const ptr = this.activePointers.get(e.pointerId);
    if (!ptr) {
      return;
    }

    // Mouse moved with no buttons pressed => button was released outside capture; cancel cleanly.
    if (e.pointerType === "mouse" && e.buttons === 0) {
      this.cancelAllPointers();
      return;
    }

    const now = nowMs();

    // Two-finger pinch + pan gesture
    if (this.activePointers.size === 2 && this.handlers.onPinchPan) {
      ptr.x = e.clientX;
      ptr.y = e.clientY;
      const pair = this.getTwoPointers();
      if (!pair) {
        return;
      }
      const [a, b] = pair;
      const cx = 0.5 * (a.x + b.x);
      const cy = 0.5 * (a.y + b.y);
      const dist = Math.hypot(b.x - a.x, b.y - a.y);

      const cdx = cx - this.prevPinchCx;
      const cdy = cy - this.prevPinchCy;
      const scale =
        this.prevPinchDist >= MIN_PINCH_DIST_PX && dist >= MIN_PINCH_DIST_PX
          ? Math.max(0.2, Math.min(5, dist / this.prevPinchDist))
          : 1;

      this.prevPinchCx = cx;
      this.prevPinchCy = cy;
      this.prevPinchDist = dist;
      this.lastMoveTimeMs = now;

      this.handlers.onPinchPan(cdx, cdy, scale, cx, cy);
      return;
    }

    // Single primary pointer drag
    if (e.pointerId !== this.primaryPointerId) {
      return;
    }

    const travel = Math.hypot(e.clientX - ptr.startX, e.clientY - ptr.startY);
    if (travel > this.maxTravelPx) {
      this.maxTravelPx = travel;
    }

    if (!this.dragCommitted) {
      if (this.maxTravelPx <= TAP_MAX_TRAVEL_PX) {
        return;
      }
      this.dragCommitted = true;
    }

    const dx = e.clientX - ptr.x;
    const dy = e.clientY - ptr.y;
    ptr.x = e.clientX;
    ptr.y = e.clientY;

    const dtSec = Math.max(1e-3, Math.min(0.25, (now - this.lastMoveTimeMs) / 1000));
    this.lastMoveTimeMs = now;

    if (dx !== 0 || dy !== 0) {
      this.handlers.onDrag?.({
        dx,
        dy,
        clientX: e.clientX,
        clientY: e.clientY,
        panMode: this.panMode,
        dtSec,
      });
    }
  };

  private readonly handlePointerUp = (e: PointerEvent): void => {
    if (this.destroyed) {
      return;
    }
    const ptr = this.activePointers.get(e.pointerId);
    if (!ptr) {
      return;
    }

    const now = nowMs();
    const finalTravel = Math.hypot(e.clientX - ptr.startX, e.clientY - ptr.startY);
    if (finalTravel > this.maxTravelPx) {
      this.maxTravelPx = finalTravel;
    }

    this.activePointers.delete(e.pointerId);
    this.tryReleaseCapture(e.pointerId);

    if (this.activePointers.size === 1) {
      // 2 -> 1 contact rebasing: transfer primary ownership cleanly with zero jump.
      this.rebaseRemainingPointer(now);
      return;
    }

    if (this.activePointers.size === 0) {
      const isTap = !this.gestureHadMultiTouch && this.maxTravelPx <= TAP_MAX_TRAVEL_PX;
      this.finishSession(now, isTap ? { x: e.clientX, y: e.clientY } : null);
    }
  };

  private readonly handlePointerCancel = (e: PointerEvent): void => {
    if (this.destroyed) {
      return;
    }
    if (!this.activePointers.has(e.pointerId)) {
      return;
    }

    const now = nowMs();
    this.activePointers.delete(e.pointerId);
    this.tryReleaseCapture(e.pointerId);

    if (this.activePointers.size === 1) {
      this.gestureHadMultiTouch = true;
      this.rebaseRemainingPointer(now);
      return;
    }

    if (this.activePointers.size === 0) {
      this.finishSession(now, null);
    }
  };

  private readonly handleLostPointerCapture = (e: PointerEvent): void => {
    this.handlePointerCancel(e);
  };

  private readonly handleWindowBlur = (): void => {
    this.cancelAllPointers();
  };

  private readonly handleVisibilityChange = (): void => {
    if (this.doc && (this.doc.visibilityState === "hidden" || this.doc.hidden)) {
      this.cancelAllPointers();
    }
  };

  private readonly handleWheel = (e: WheelEvent): void => {
    if (this.destroyed || !this.handlers.onWheel) {
      return;
    }
    if (this.handlers.shouldIgnoreTarget?.(e.target)) {
      return;
    }
    e.preventDefault();
    const vh =
      this.win && this.win.innerHeight > 0
        ? this.win.innerHeight
        : DEFAULT_VIEWPORT_HEIGHT_PX;
    const [deltaX, deltaY] = normalizeWheelDeltas(e.deltaX, e.deltaY, e.deltaMode, vh);
    this.handlers.onWheel({
      deltaX,
      deltaY,
      isPinch: Boolean(e.ctrlKey || e.metaKey),
      clientX: e.clientX,
      clientY: e.clientY,
    });
  };

  private readonly handleDoubleClick = (e: MouseEvent): void => {
    if (this.destroyed || !this.handlers.onDoubleClick) {
      return;
    }
    if (this.handlers.shouldIgnoreTarget?.(e.target)) {
      return;
    }
    this.handlers.onDoubleClick(e.clientX, e.clientY);
  };
}
