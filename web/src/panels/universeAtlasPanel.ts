import type { AtlasBuffers } from "../wasmBridge";
import { SurfaceGestureController } from "../gestureController";

const BG_COLOR = "#11100e";
const TWO_PI = Math.PI * 2;

const SANS_FONT =
  '-apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, sans-serif';
const MONO_FONT =
  'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';

interface PlotRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export class UniverseAtlasPanel {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly onPick: (omega: number, k: number, dragging: boolean) => void;
  private readonly gesture: SurfaceGestureController;

  private cssW = 0;
  private cssH = 0;
  private dpr = 1;
  private kMin = 0.0;
  private kMax = 3.2;
  private lastMathLens = false;
  private lastCurrentOmega = 0.5;
  private lastCurrentK = 1.3;
  private plotRect: PlotRect = { x: 24, y: 10, w: 120, h: 100 };

  private isDraggingBar = false;
  private lastPick: { omega: number; k: number } | null = null;
  private dragRect: { left: number; top: number; width: number; height: number } | null = null;
  private dragPlotRect: PlotRect | null = null;
  private dragCssW = 0;
  private dragCssH = 0;
  private dragLockedOmega: number | null = null;

  private offCanvas: HTMLCanvasElement | null = null;
  private offCtx: CanvasRenderingContext2D | null = null;
  private offImageData: ImageData | null = null;
  private offW = 0;
  private offH = 0;

  constructor(
    canvas: HTMLCanvasElement,
    onPick: (omega: number, k: number, dragging: boolean) => void,
  ) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.onPick = onPick;

    // Single-pointer mode (omit onPinchPan so 2nd touch never disrupts picking/dragging).
    this.gesture = new SurfaceGestureController(canvas, {
      onStart: (clientX, clientY, panMode) => {
        // Freeze canvas bounds at drag start so mid-drag reflows above the Atlas can NEVER reverse K!
        const rect = this.canvas.getBoundingClientRect();
        this.dragRect = {
          left: rect.left,
          top: rect.top,
          width: rect.width,
          height: rect.height,
        };
        this.dragCssW = this.cssW > 0 ? this.cssW : Math.max(1, rect.width || 340);
        this.dragCssH = this.cssH > 0 ? this.cssH : Math.max(1, rect.height || 180);
        this.dragPlotRect =
          this.cssW > 0 && this.cssH > 0
            ? { ...this.plotRect }
            : this.computePlotRect(this.dragCssW, this.dragCssH, this.lastMathLens);

        const local = this.clientToLocal(clientX, clientY);
        const handle = this.getHandleGeometry(
          this.dragPlotRect,
          this.dragCssW,
          this.lastCurrentK,
        );
        const hitHandle = Math.hypot(local.lx - handle.cx, local.ly - handle.cy) <= 28;

        // Pressing within ~28px of the right-side ▲▼ handle (or holding Shift) locks Ω
        // and sweeps ONLY K vertically without overwriting the pinned pace!
        this.dragLockedOmega = hitHandle || panMode ? this.lastCurrentOmega : null;

        const raw = this.localToCoords(local.lx, local.ly, this.dragPlotRect);
        const omega = this.dragLockedOmega !== null ? this.dragLockedOmega : raw.omega;
        const k =
          hitHandle && Math.abs(local.ly - handle.ySlice) <= 14
            ? this.lastCurrentK
            : raw.k;

        const pt = { omega, k };
        this.lastPick = pt;
        this.isDraggingBar = true;
        this.onPick(pt.omega, pt.k, true);
      },
      onDrag: (info) => {
        const local = this.clientToLocal(info.clientX, info.clientY);
        const plot = this.dragPlotRect ?? this.plotRect;
        const raw = this.localToCoords(local.lx, local.ly, plot);
        const pt = {
          omega: this.dragLockedOmega !== null ? this.dragLockedOmega : raw.omega,
          k: raw.k,
        };
        this.lastPick = pt;
        this.isDraggingBar = true;
        this.onPick(pt.omega, pt.k, true);
      },
      onEnd: () => {
        this.isDraggingBar = false;
        this.dragRect = null;
        this.dragPlotRect = null;
        this.dragLockedOmega = null;
        if (this.lastPick) {
          this.onPick(this.lastPick.omega, this.lastPick.k, false);
        }
      },
    });
  }

  resize(cssW: number, cssH: number): void {
    const w = Math.max(1, Math.round(cssW));
    const h = Math.max(1, Math.round(cssH));
    const dpr =
      typeof window !== "undefined"
        ? Math.min(Math.max(window.devicePixelRatio || 1, 1), 2.5)
        : 1;

    if (w === this.cssW && h === this.cssH && dpr === this.dpr) {
      return;
    }

    this.cssW = w;
    this.cssH = h;
    this.dpr = dpr;
    this.canvas.width = Math.max(1, Math.round(w * dpr));
    this.canvas.height = Math.max(1, Math.round(h * dpr));
    this.plotRect = this.computePlotRect(w, h, this.lastMathLens);
  }

  render(
    atlas: AtlasBuffers,
    currentOmega: number,
    currentK: number,
    kMin: number,
    kMax: number,
    mathLens: boolean,
    pulsePhase: number,
  ): void {
    const ctx = this.ctx;
    if (!ctx) return;

    if (this.cssW <= 0 || this.cssH <= 0) {
      this.resize(
        this.canvas.clientWidth || 340,
        this.canvas.clientHeight || 180,
      );
    }

    const safeMin = Number.isFinite(kMin) ? kMin : 0.0;
    const safeMax =
      Number.isFinite(kMax) && Math.abs(kMax - safeMin) > 1e-6
        ? kMax
        : safeMin + 3.2;

    this.kMin = safeMin;
    this.kMax = safeMax;
    this.lastMathLens = mathLens;

    const w = this.cssW;
    const h = this.cssH;
    const plot = this.computePlotRect(w, h, mathLens);
    this.plotRect = plot;

    const pulse =
      0.5 + 0.5 * Math.sin(Number.isFinite(pulsePhase) ? pulsePhase : 0);

    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    // 1. Obsidian gallery background
    ctx.fillStyle = BG_COLOR;
    ctx.fillRect(0, 0, w, h);

    // 2. Smoothly scaled 2D Universe Atlas texture (Ω ∈ [0, 1] L→R, K ∈ [kMin, kMax] B→T)
    ctx.save();
    ctx.beginPath();
    ctx.rect(plot.x, plot.y, plot.w, plot.h);
    ctx.clip();

    ctx.fillStyle = "#151412";
    ctx.fillRect(plot.x, plot.y, plot.w, plot.h);

    if (
      atlas.width > 0 &&
      atlas.height > 0 &&
      atlas.rgba.length >= atlas.width * atlas.height * 4
    ) {
      this.uploadAtlas(atlas);
      if (this.offCanvas) {
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(this.offCanvas, plot.x, plot.y, plot.w, plot.h);
      }
    }

    // Subtle progressive scan glow while chunked atlas is still rendering
    if (atlas.height > 0 && atlas.doneRows < atlas.height) {
      const scanY = plot.y + (atlas.doneRows / atlas.height) * plot.h;
      ctx.strokeStyle = "rgba(232, 184, 91, 0.35)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(plot.x, scanY);
      ctx.lineTo(plot.x + plot.w, scanY);
      ctx.stroke();
    }

    const kSpan = safeMax - safeMin;
    const kToY = (k: number): number =>
      plot.y + ((safeMax - clamp(k, safeMin, safeMax)) / kSpan) * plot.h;
    const omToX = (om: number): number => plot.x + clamp(om, 0, 1) * plot.w;

    const clampedK = clamp(
      Number.isFinite(currentK) ? currentK : 1.3,
      safeMin,
      safeMax,
    );
    const clampedOm = clamp(
      Number.isFinite(currentOmega) ? currentOmega : 0.5,
      0,
      1,
    );
    this.lastCurrentK = clampedK;
    this.lastCurrentOmega = clampedOm;
    const ySlice = kToY(clampedK);
    const xProbe = omToX(clampedOm);

    // 3. Subtle dashed horizontal Critical Edge hairline at K = 1.0
    if (safeMin <= 1.0 && 1.0 <= safeMax) {
      const yCrit = kToY(1.0);
      ctx.save();
      ctx.strokeStyle = "rgba(232, 184, 91, 0.62)";
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(plot.x, yCrit);
      ctx.lineTo(plot.x + plot.w, yCrit);
      ctx.stroke();
      ctx.restore();

      // Label with obsidian backdrop pill; flips below hairline if slice bar is right on top of it
      const critLabel = mathLens ? "K = 1.0" : "Critical Edge";
      ctx.font = `600 9.5px ${mathLens ? MONO_FONT : SANS_FONT}`;
      const labelW = ctx.measureText(critLabel).width + 10;
      const labelH = 14;
      const nearAbove = ySlice <= yCrit + 2 && yCrit - ySlice < 18;
      const preferBelow = nearAbove || yCrit - plot.y < 18;
      const ly = preferBelow
        ? Math.min(plot.y + plot.h - labelH - 2, yCrit + 3)
        : Math.max(plot.y + 2, yCrit - labelH - 3);
      const lx = plot.x + 5;

      ctx.fillStyle = "rgba(17, 16, 14, 0.78)";
      this.roundRect(ctx, lx, ly, labelW, labelH, 4);
      ctx.fill();
      ctx.strokeStyle = "rgba(232, 184, 91, 0.32)";
      ctx.lineWidth = 0.75;
      ctx.stroke();

      ctx.fillStyle = "#f0c975";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(critLabel, lx + 5, ly + labelH * 0.5 + 0.5);
    }

    // 4. Vertical faint crosshair guideline at currentOmega
    ctx.save();
    ctx.strokeStyle = "rgba(243, 203, 108, 0.32)";
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(xProbe, plot.y);
    ctx.lineTo(xProbe, plot.y + plot.h);
    ctx.stroke();
    ctx.restore();

    // 5. Luminous golden draggable Universe Slice Bar at currentK
    const dragging = this.isDraggingBar || this.gesture.isDragging();
    ctx.strokeStyle = dragging
      ? "rgba(242, 198, 96, 0.44)"
      : "rgba(232, 184, 91, 0.28)";
    ctx.lineWidth = dragging ? 7 : 5;
    ctx.beginPath();
    ctx.moveTo(plot.x, ySlice);
    ctx.lineTo(plot.x + plot.w, ySlice);
    ctx.stroke();

    ctx.strokeStyle = dragging ? "#ffe18e" : "#f2c866";
    ctx.lineWidth = dragging ? 2.1 : 1.75;
    ctx.beginPath();
    ctx.moveTo(plot.x, ySlice);
    ctx.lineTo(plot.x + plot.w, ySlice);
    ctx.stroke();

    // 6. Bright crosshair target beacon at (currentOmega, currentK)
    ctx.beginPath();
    ctx.arc(xProbe, ySlice, 6.8 + 2.4 * pulse, 0, TWO_PI);
    ctx.strokeStyle = `rgba(246, 208, 114, ${(0.58 - 0.26 * pulse).toFixed(3)})`;
    ctx.lineWidth = 1.25;
    ctx.stroke();

    // Crosshair reticle arms
    ctx.strokeStyle = "#f9de96";
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(xProbe - 9.5, ySlice);
    ctx.lineTo(xProbe - 4.8, ySlice);
    ctx.moveTo(xProbe + 4.8, ySlice);
    ctx.lineTo(xProbe + 9.5, ySlice);
    ctx.moveTo(xProbe, ySlice - 9.5);
    ctx.lineTo(xProbe, ySlice - 4.8);
    ctx.moveTo(xProbe, ySlice + 4.8);
    ctx.lineTo(xProbe, ySlice + 9.5);
    ctx.stroke();

    // Obsidian collar + bright ivory-gold beacon center
    ctx.beginPath();
    ctx.arc(xProbe, ySlice, 4.1, 0, TWO_PI);
    ctx.fillStyle = BG_COLOR;
    ctx.fill();

    ctx.beginPath();
    ctx.arc(xProbe, ySlice, 2.75, 0, TWO_PI);
    ctx.fillStyle = "#fff5d6";
    ctx.fill();

    ctx.restore(); // end plot clip

    // 7. Crisp plot frame border
    ctx.strokeStyle = "#2e2a25";
    ctx.lineWidth = 1;
    ctx.strokeRect(plot.x + 0.5, plot.y + 0.5, plot.w - 1, plot.h - 1);

    // 8. Right drag handle with crisp vector ▲▼ chevrons on the Universe Slice Bar
    const handle = this.getHandleGeometry(plot, w, clampedK);
    const handleW = handle.w;
    const handleH = handle.h;
    const handleX = handle.x;
    const handleCenterY = handle.cy;
    const handleY = handle.y;

    ctx.fillStyle = dragging ? "#2b2416" : "#191612";
    this.roundRect(ctx, handleX, handleY, handleW, handleH, 4.5);
    ctx.fill();
    ctx.strokeStyle = dragging ? "#ffe18e" : "#e8b85b";
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // Vector ▲ and ▼ drag chevrons (DPI-crisp on every platform)
    const cxH = handleX + handleW * 0.5;
    ctx.fillStyle = dragging ? "#fff0be" : "#f2cb6e";
    // Up chevron ▲
    ctx.beginPath();
    ctx.moveTo(cxH, handleCenterY - 5.5);
    ctx.lineTo(cxH - 3.1, handleCenterY - 1.8);
    ctx.lineTo(cxH + 3.1, handleCenterY - 1.8);
    ctx.closePath();
    ctx.fill();
    // Down chevron ▼
    ctx.beginPath();
    ctx.moveTo(cxH, handleCenterY + 5.5);
    ctx.lineTo(cxH - 3.1, handleCenterY + 1.8);
    ctx.lineTo(cxH + 3.1, handleCenterY + 1.8);
    ctx.closePath();
    ctx.fill();

    // 9. Axis labels ("Natural Pace" / "Pull" by default; Ω / K + numeric ticks ONLY in Math Lens)
    ctx.fillStyle = "#b8b1a6";
    ctx.textBaseline = "middle";
    ctx.textAlign = "center";

    if (mathLens) {
      // Bottom Ω axis + numeric ticks
      ctx.font = `500 9px ${MONO_FONT}`;
      ctx.fillStyle = "#918a7f";
      const tickY = plot.y + plot.h + 7;
      ctx.textAlign = "left";
      ctx.fillText("0", plot.x, tickY);
      ctx.textAlign = "center";
      ctx.fillText("0.5", plot.x + plot.w * 0.5, tickY);
      ctx.textAlign = "right";
      ctx.fillText("1", plot.x + plot.w, tickY);

      ctx.font = `600 10.5px ${MONO_FONT}`;
      ctx.fillStyle = "#cfc8bd";
      ctx.textAlign = "center";
      ctx.fillText("Ω", plot.x + plot.w * 0.5, plot.y + plot.h + 18);

      // Left K axis numeric ticks (integers inside [kMin, kMax]) + "K" caption
      ctx.font = `500 9px ${MONO_FONT}`;
      ctx.fillStyle = "#918a7f";
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      const firstInt = Math.ceil(safeMin - 1e-6);
      const lastInt = Math.floor(safeMax + 1e-6);
      for (let kv = firstInt; kv <= lastInt; kv++) {
        const ty = kToY(kv);
        ctx.fillText(String(kv), plot.x - 4, ty);
        ctx.strokeStyle = "rgba(235, 230, 222, 0.25)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(plot.x - 2.5, ty);
        ctx.lineTo(plot.x, ty);
        ctx.stroke();
      }

      ctx.font = `600 10.5px ${MONO_FONT}`;
      ctx.fillStyle = "#cfc8bd";
      ctx.textAlign = "center";
      ctx.fillText("K", 10, plot.y + plot.h * 0.5);
    } else {
      ctx.font = `500 10.5px ${SANS_FONT}`;
      ctx.fillStyle = "#b8b1a6";
      ctx.textAlign = "center";
      ctx.fillText("Natural Pace", plot.x + plot.w * 0.5, plot.y + plot.h + 12);

      ctx.save();
      ctx.translate(11, plot.y + plot.h * 0.5);
      ctx.rotate(-Math.PI * 0.5);
      ctx.fillText("Pull", 0, 0);
      ctx.restore();
    }

    ctx.restore();
  }

  destroy(): void {
    this.gesture.destroy();
    this.isDraggingBar = false;
    this.lastPick = null;
    this.dragRect = null;
    this.dragPlotRect = null;
    this.dragLockedOmega = null;
    this.offImageData = null;
    this.offCtx = null;
    this.offCanvas = null;
    this.offW = 0;
    this.offH = 0;
  }

  private getHandleGeometry(
    plot: PlotRect,
    w: number,
    k: number,
  ): {
    x: number;
    y: number;
    w: number;
    h: number;
    cx: number;
    cy: number;
    ySlice: number;
  } {
    const handleW = 14;
    const handleH = 18;
    const kSpan = Math.max(1e-6, this.kMax - this.kMin);
    const clampedK = clamp(k, this.kMin, this.kMax);
    const ySlice = plot.y + ((this.kMax - clampedK) / kSpan) * plot.h;
    const handleX = Math.min(w - handleW - 2, plot.x + plot.w - handleW * 0.55);
    const handleCenterY = clamp(
      ySlice,
      plot.y + handleH * 0.5,
      plot.y + plot.h - handleH * 0.5,
    );
    return {
      x: handleX,
      y: handleCenterY - handleH * 0.5,
      w: handleW,
      h: handleH,
      cx: handleX + handleW * 0.5,
      cy: handleCenterY,
      ySlice,
    };
  }

  private computePlotRect(w: number, h: number, mathLens: boolean): PlotRect {
    const left = mathLens ? 32 : 22;
    const right = 12;
    const top = 8;
    const bottom = mathLens ? 25 : 21;
    return {
      x: left,
      y: top,
      w: Math.max(24, w - left - right),
      h: Math.max(24, h - top - bottom),
    };
  }

  private clientToLocal(
    clientX: number,
    clientY: number,
  ): { lx: number; ly: number } {
    const rect = this.dragRect ?? this.canvas.getBoundingClientRect();
    const cssW = this.dragRect ? this.dragCssW : this.cssW;
    const cssH = this.dragRect ? this.dragCssH : this.cssH;
    const scaleX = rect.width > 0 && cssW > 0 ? cssW / rect.width : 1;
    const scaleY = rect.height > 0 && cssH > 0 ? cssH / rect.height : 1;
    return {
      lx: (clientX - rect.left) * scaleX,
      ly: (clientY - rect.top) * scaleY,
    };
  }

  private localToCoords(
    lx: number,
    ly: number,
    plot: PlotRect,
  ): { omega: number; k: number } {
    const u = plot.w > 0 ? clamp((lx - plot.x) / plot.w, 0, 1) : 0.5;
    const v = plot.h > 0 ? clamp((ly - plot.y) / plot.h, 0, 1) : 0.5;
    const k = clamp(this.kMax - v * (this.kMax - this.kMin), this.kMin, this.kMax);
    return { omega: u, k };
  }

  private uploadAtlas(atlas: AtlasBuffers): void {
    const w = atlas.width;
    const h = atlas.height;

    if (!this.offCanvas && typeof document !== "undefined") {
      this.offCanvas = document.createElement("canvas");
      this.offCtx = this.offCanvas.getContext("2d");
    }
    if (!this.offCanvas || !this.offCtx) return;

    if (this.offW !== w || this.offH !== h || !this.offImageData) {
      this.offCanvas.width = w;
      this.offCanvas.height = h;
      this.offImageData = this.offCtx.createImageData(w, h);
      this.offW = w;
      this.offH = h;
    }

    const byteLen = w * h * 4;
    if (atlas.rgba.length === byteLen) {
      this.offImageData.data.set(atlas.rgba);
    } else {
      this.offImageData.data.set(atlas.rgba.subarray(0, byteLen));
    }
    this.offCtx.putImageData(this.offImageData, 0, 0);
  }

  private roundRect(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    r: number,
  ): void {
    const rr = Math.min(r, w * 0.5, h * 0.5);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.lineTo(x + w - rr, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
    ctx.lineTo(x + w, y + h - rr);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
    ctx.lineTo(x + rr, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
    ctx.lineTo(x, y + rr);
    ctx.quadraticCurveTo(x, y, x + rr, y);
    ctx.closePath();
  }
}
