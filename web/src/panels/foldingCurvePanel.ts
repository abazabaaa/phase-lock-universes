import type { ProbeTelemetry, TwinSnapshot } from "../wasmBridge";

const BG_COLOR = "#11100e";
const PLOT_WELL_COLOR = "#151311";
const WRAP_JUMP_THRESHOLD = 0.45;
const TWO_PI = Math.PI * 2;

const SANS_FONT =
  '-apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, sans-serif';
const MONO_FONT =
  'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

interface CurveSegment {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  isFolded: boolean;
}

export class FoldingCurvePanel {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private cssW = 0;
  private cssH = 0;
  private dpr = 1;
  private lastRender: { probe: ProbeTelemetry; twin: TwinSnapshot; mathLens: boolean } | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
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
    this.lastRender = null;
    this.canvas.width = Math.max(1, Math.round(w * dpr));
    this.canvas.height = Math.max(1, Math.round(h * dpr));
  }

  render(
    probe: ProbeTelemetry,
    twin: TwinSnapshot,
    mathLens: boolean,
  ): void {
    const ctx = this.ctx;
    if (!ctx) return;

    if (this.cssW <= 0 || this.cssH <= 0) {
      this.resize(
        this.canvas.clientWidth || 180,
        this.canvas.clientHeight || 190,
      );
    }

    // The engine returns new snapshots when the simulation changes. The chart
    // can keep its pixels while other panels animate between those updates.
    const previous = this.lastRender;
    if (previous?.probe === probe && previous.twin === twin && previous.mathLens === mathLens) {
      return;
    }

    const w = this.cssW;
    const h = this.cssH;

    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    // 1. Obsidian gallery backdrop
    ctx.fillStyle = BG_COLOR;
    ctx.fillRect(0, 0, w, h);

    // 2. Explicit visible header title ("Folding Curve") + non-colliding status badge
    const padX = w < 175 ? 8 : 10;
    const headerY = 11;
    const headerFontSize = w < 175 ? 10.5 : 11.5;
    ctx.font = `600 ${headerFontSize}px ${SANS_FONT}`;
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    ctx.fillStyle = "#ebe6de";
    ctx.fillText("Folding Curve", padX, headerY);

    if (mathLens && w >= 164) {
      ctx.font = `500 9.5px ${MONO_FONT}`;
      ctx.fillStyle = "#a9a196";
      ctx.textAlign = "right";
      ctx.fillText("f(θ)", w - padX, headerY + 0.5);
    }

    const badgeY = 20;
    const badgeH = 16;
    const topH = 38;

    const fullBadge = probe.hasFold
      ? "Folded — stretches & overlaps"
      : "Smooth climb — no fold";
    const shortBadge = probe.hasFold
      ? "Folded — overlaps"
      : "Smooth — no fold";

    ctx.font = `600 ${w < 175 ? 9.5 : 10}px ${SANS_FONT}`;
    const maxTextW = Math.max(40, w - padX * 2 - 18);
    const badgeText =
      ctx.measureText(fullBadge).width <= maxTextW ? fullBadge : shortBadge;
    const textW = ctx.measureText(badgeText).width;
    const pillW = Math.min(w - padX * 2, textW + 19);
    const pillX = (w - pillW) * 0.5;

    ctx.fillStyle = probe.hasFold
      ? "rgba(232, 100, 82, 0.14)"
      : "rgba(156, 230, 246, 0.10)";
    this.roundRect(ctx, pillX, badgeY, pillW, badgeH, 8);
    ctx.fill();
    ctx.strokeStyle = probe.hasFold
      ? "rgba(232, 100, 82, 0.40)"
      : "rgba(156, 230, 246, 0.28)";
    ctx.lineWidth = 0.9;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(pillX + 8, badgeY + badgeH * 0.5, 2.5, 0, TWO_PI);
    ctx.fillStyle = probe.hasFold ? "#f06854" : "#9ae4f5";
    ctx.fill();

    ctx.fillStyle = probe.hasFold ? "#ffa394" : "#d4f2fa";
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    ctx.fillText(badgeText, pillX + 14, badgeY + badgeH * 0.5 + 0.5);

    // 3. Measure legend line layout and compute square return-map plot box
    const singleLineKey = "Ivory: Smooth · Crimson: Fold · Cyan: Trail";
    ctx.font = `500 9px ${SANS_FONT}`;
    const keyFitsOneLine = ctx.measureText(singleLineKey).width <= w - 10;
    const legendH = keyFitsOneLine ? 14 : 23;

    const leftMargin = mathLens ? 25 : 19;
    const rightMargin = 8;
    const axisBottomH = mathLens ? 19 : 16;
    const bottomMargin = axisBottomH + legendH;
    const availW = Math.max(36, w - leftMargin - rightMargin);
    const availH = Math.max(36, h - topH - bottomMargin - 3);
    const side = Math.min(availW, availH);
    const px = Math.round(leftMargin + (availW - side) * 0.5);
    const py = Math.round(topH + 2 + (availH - side) * 0.5);

    const toX = (u: number): number => px + clamp(u, 0, 1) * side;
    const toY = (v: number): number => py + (1 - clamp(v, 0, 1)) * side;

    // Clipped plot interior
    ctx.save();
    ctx.beginPath();
    ctx.rect(px, py, side, side);
    ctx.clip();

    // Plot well + subtle mid-grid
    ctx.fillStyle = PLOT_WELL_COLOR;
    ctx.fillRect(px, py, side, side);

    ctx.strokeStyle = "rgba(235, 230, 222, 0.055)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(toX(0.5), py);
    ctx.lineTo(toX(0.5), py + side);
    ctx.moveTo(px, toY(0.5));
    ctx.lineTo(px + side, toY(0.5));
    ctx.stroke();

    // 4. Translucent crimson vertical bands behind fold zones (f'(θ) < 0)
    const curve = probe.returnCurve;
    const sampleCount = Math.floor(curve.length / 3);
    if (sampleCount >= 2) {
      const bands: Array<[number, number]> = [];
      let inFold = false;
      let bandStart = 0;
      let lastTh = 0;

      for (let i = 0; i < sampleCount; i++) {
        const th = curve[i * 3]!;
        const df = curve[i * 3 + 2]!;
        const neg = Number.isFinite(df) && df < 0;
        if (neg && !inFold) {
          inFold = true;
          bandStart = th;
        } else if (!neg && inFold) {
          inFold = false;
          bands.push([bandStart, 0.5 * (lastTh + th)]);
        }
        lastTh = th;
      }
      if (inFold) {
        bands.push([bandStart, lastTh]);
      }

      for (const [th0, th1] of bands) {
        const x0 = toX(th0);
        const x1 = toX(th1);
        const bw = Math.max(1, x1 - x0);
        ctx.fillStyle = "rgba(232, 100, 82, 0.14)";
        ctx.fillRect(x0, py, bw, side);

        // Subtle crimson fold-boundary hairlines where f'(θ) = 0
        ctx.save();
        ctx.strokeStyle = "rgba(232, 100, 82, 0.34)";
        ctx.lineWidth = 0.9;
        ctx.setLineDash([2.5, 3]);
        if (th0 > 0.005 && th0 < 0.995) {
          ctx.beginPath();
          ctx.moveTo(x0, py);
          ctx.lineTo(x0, py + side);
          ctx.stroke();
        }
        if (th1 > 0.005 && th1 < 0.995) {
          ctx.beginPath();
          ctx.moveTo(x1, py);
          ctx.lineTo(x1, py + side);
          ctx.stroke();
        }
        ctx.restore();
      }
    }

    // 5. Dashed y = x diagonal
    ctx.save();
    ctx.strokeStyle = "rgba(235, 230, 222, 0.28)";
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(toX(0), toY(0));
    ctx.lineTo(toX(1), toY(1));
    ctx.stroke();
    ctx.restore();

    // 6. Return curve segments (clean 0↔1 wrap break + ivory vs glowing crimson by f'(θ))
    const segments = this.buildCurveSegments(curve, sampleCount);

    // 6a. Crisp ivory-silver segments where f'(θ) >= 0
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    for (const seg of segments) {
      if (seg.isFolded) continue;
      ctx.moveTo(toX(seg.x0), toY(seg.y0));
      ctx.lineTo(toX(seg.x1), toY(seg.y1));
    }
    ctx.strokeStyle = "#e6e1d8";
    ctx.lineWidth = 1.95;
    ctx.stroke();

    // 6b. Glowing crimson segments where f'(θ) < 0
    let anyFoldSeg = false;
    ctx.beginPath();
    for (const seg of segments) {
      if (!seg.isFolded) continue;
      anyFoldSeg = true;
      ctx.moveTo(toX(seg.x0), toY(seg.y0));
      ctx.lineTo(toX(seg.x1), toY(seg.y1));
    }
    if (anyFoldSeg) {
      ctx.strokeStyle = "rgba(232, 100, 82, 0.36)";
      ctx.lineWidth = 5.0;
      ctx.stroke();

      ctx.strokeStyle = "#ff6c57";
      ctx.lineWidth = 2.25;
      ctx.stroke();
    }

    // 7. Live cobweb staircase paths: Twin B (crimson) then Twin A (ivory-cyan)
    this.drawCobweb(ctx, twin.cobwebB, toX, toY, "245, 112, 92", 1.15);
    this.drawCobweb(ctx, twin.cobweb, toX, toY, "152, 232, 250", 1.25);

    // Live walker markers on diagonal y = x
    if (Number.isFinite(twin.thetaB)) {
      const bx = toX(twin.thetaB);
      const by = toY(twin.thetaB);
      ctx.beginPath();
      ctx.arc(bx, by, 3.6, 0, TWO_PI);
      ctx.fillStyle = BG_COLOR;
      ctx.fill();
      ctx.beginPath();
      ctx.arc(bx, by, 2.6, 0, TWO_PI);
      ctx.fillStyle = "#f06854";
      ctx.fill();
    }
    if (Number.isFinite(twin.thetaA)) {
      const ax = toX(twin.thetaA);
      const ay = toY(twin.thetaA);
      ctx.beginPath();
      ctx.arc(ax, ay, 3.6, 0, TWO_PI);
      ctx.fillStyle = BG_COLOR;
      ctx.fill();
      ctx.beginPath();
      ctx.arc(ax, ay, 2.6, 0, TWO_PI);
      ctx.fillStyle = "#b8f1ff";
      ctx.fill();
    }

    ctx.restore(); // end plot clip

    // 8. Plot border frame
    ctx.strokeStyle = "#2d2824";
    ctx.lineWidth = 1;
    ctx.strokeRect(px + 0.5, py + 0.5, side - 1, side - 1);

    // 9. Axis captions ("Now" / "Next" by default; θₙ / θₙ₊₁ + 0/1 ticks ONLY in Math Lens)
    const axisFont = mathLens ? `500 10.5px ${MONO_FONT}` : `500 10.5px ${SANS_FONT}`;
    ctx.font = axisFont;
    ctx.fillStyle = "#b8b1a6";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    // Bottom horizontal axis caption
    const midX = px + side * 0.5;
    if (mathLens) {
      this.drawPhaseLabel(ctx, "n", midX, py + side + 10);
    } else {
      ctx.fillText("Now", midX, py + side + 9);
    }

    // Left vertical axis caption (rotated -90°)
    ctx.save();
    ctx.translate(mathLens ? px - 15 : px - 10, py + side * 0.5);
    ctx.rotate(-Math.PI * 0.5);
    if (mathLens) {
      this.drawPhaseLabel(ctx, "n+1", 0, 0);
    } else {
      ctx.fillText("Next", 0, 0);
    }
    ctx.restore();

    if (mathLens) {
      ctx.font = `500 9px ${MONO_FONT}`;
      ctx.fillStyle = "#8f887d";

      // Bottom numeric ticks: 0 and 1
      ctx.textBaseline = "top";
      ctx.textAlign = "left";
      ctx.fillText("0", px, py + side + 2);
      ctx.textAlign = "right";
      ctx.fillText("1", px + side, py + side + 2);

      // Left numeric ticks: 1 (top) and 0 (bottom)
      ctx.textAlign = "right";
      ctx.textBaseline = "top";
      ctx.fillText("1", px - 3, py);
      ctx.textBaseline = "bottom";
      ctx.fillText("0", px - 3, py + side);
    }

    // 10. Concise bottom color key ("Ivory: Smooth · Crimson: Fold · Cyan: Trail")
    ctx.font = `500 9px ${SANS_FONT}`;
    ctx.textBaseline = "middle";
    ctx.textAlign = "center";
    if (keyFitsOneLine) {
      ctx.fillStyle = "#cfc8bd";
      ctx.fillText(singleLineKey, w * 0.5, h - 7);
    } else {
      ctx.fillStyle = "#cfc8bd";
      ctx.fillText("Ivory: Smooth · Crimson: Fold", w * 0.5, h - 16);
      ctx.fillStyle = "#a9e5f5";
      ctx.fillText("Cyan: Trail", w * 0.5, h - 6);
    }

    ctx.restore();
    this.lastRender = { probe, twin, mathLens };
  }

  private drawPhaseLabel(ctx: CanvasRenderingContext2D, index: string, x: number, y: number): void {
    // Position the index directly. Common monospaced fonts lack the Unicode
    // subscript n, making its first font fallback block the canvas draw.
    ctx.save();
    ctx.textAlign = "left";
    const axisFont = ctx.font;
    const phaseWidth = ctx.measureText("θ").width;
    ctx.font = `500 7px ${MONO_FONT}`;
    const startX = x - (phaseWidth + ctx.measureText(index).width) * 0.5;
    ctx.fillText(index, startX + phaseWidth, y + 2);
    ctx.font = axisFont;
    ctx.fillText("θ", startX, y);
    ctx.restore();
  }

  private buildCurveSegments(
    curve: Float32Array,
    sampleCount: number,
  ): CurveSegment[] {
    const out: CurveSegment[] = [];
    if (sampleCount < 2) return out;

    for (let i = 0; i < sampleCount - 1; i++) {
      const x0 = curve[i * 3]!;
      const y0 = curve[i * 3 + 1]!;
      const df0 = curve[i * 3 + 2]!;
      const x1 = curve[(i + 1) * 3]!;
      const y1 = curve[(i + 1) * 3 + 1]!;
      const df1 = curve[(i + 1) * 3 + 2]!;

      if (
        !Number.isFinite(x0) ||
        !Number.isFinite(y0) ||
        !Number.isFinite(x1) ||
        !Number.isFinite(y1)
      ) {
        continue;
      }

      const isFolded = 0.5 * (df0 + df1) < 0;
      const dy = y1 - y0;

      if (Math.abs(dy) <= WRAP_JUMP_THRESHOLD) {
        out.push({ x0, y0, x1, y1, isFolded });
      } else if (dy < -WRAP_JUMP_THRESHOLD) {
        // Wrapped upward across 1 -> 0: split cleanly at top & bottom borders.
        const denom = y1 + 1 - y0;
        const t = Math.abs(denom) > 1e-9 ? clamp((1 - y0) / denom, 0, 1) : 0.5;
        const xc = x0 + t * (x1 - x0);
        out.push({ x0, y0, x1: xc, y1: 1, isFolded });
        out.push({ x0: xc, y0: 0, x1, y1, isFolded });
      } else {
        // Wrapped downward across 0 -> 1 inside a fold: split cleanly at bottom & top borders.
        const denom = y1 - 1 - y0;
        const t = Math.abs(denom) > 1e-9 ? clamp((0 - y0) / denom, 0, 1) : 0.5;
        const xc = x0 + t * (x1 - x0);
        out.push({ x0, y0, x1: xc, y1: 0, isFolded });
        out.push({ x0: xc, y0: 1, x1, y1, isFolded });
      }
    }

    return out;
  }

  private drawCobweb(
    ctx: CanvasRenderingContext2D,
    segs: Float32Array,
    toX: (u: number) => number,
    toY: (v: number) => number,
    rgb: string,
    lineWidth: number,
  ): void {
    const count = Math.floor(segs.length / 4);
    if (count <= 0) return;

    ctx.lineCap = "round";
    ctx.lineWidth = lineWidth;

    for (let i = 0; i < count; i++) {
      const x0 = segs[i * 4]!;
      const y0 = segs[i * 4 + 1]!;
      const x1 = segs[i * 4 + 2]!;
      const y1 = segs[i * 4 + 3]!;
      if (
        !Number.isFinite(x0) ||
        !Number.isFinite(y0) ||
        !Number.isFinite(x1) ||
        !Number.isFinite(y1)
      ) {
        continue;
      }

      const ageFrac = count === 1 ? 1 : i / (count - 1);
      const alpha = 0.14 + 0.72 * ageFrac * ageFrac;
      ctx.strokeStyle = `rgba(${rgb}, ${alpha.toFixed(3)})`;
      ctx.beginPath();
      ctx.moveTo(toX(x0), toY(y0));
      ctx.lineTo(toX(x1), toY(y1));
      ctx.stroke();
    }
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
