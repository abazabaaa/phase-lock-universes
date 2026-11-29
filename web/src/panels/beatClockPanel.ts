import type { ProbeTelemetry, TwinSnapshot } from "../wasmBridge";

const BG_COLOR = "#11100e";
const CHAOS_THRESHOLD = 0.002;
const SNAP_THRESHOLD = 0.015;
const TWO_PI = Math.PI * 2;
const MAX_TRAIL_STEPS = 8;

const SANS_FONT =
  '-apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, sans-serif';
const MONO_FONT =
  'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';

function wrapUnit(theta: number): number {
  if (!Number.isFinite(theta)) return 0;
  const r = theta % 1;
  return r < 0 ? r + 1 : r;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function formatDeltaTheta(sep: number): string {
  if (!Number.isFinite(sep) || sep <= 0) return "Δθ 0";
  if (sep < 0.001) {
    return `Δθ ${sep.toExponential(1)}`;
  }
  return `Δθ ${sep.toFixed(3)}`;
}

/** Clockwise angle with θ = 0 at 12 o'clock (-π/2). */
function phaseToAngle(theta: number): number {
  return -Math.PI * 0.5 + wrapUnit(theta) * TWO_PI;
}

/**
 * Extracts up to `MAX_TRAIL_STEPS` recent prior phases (oldest → newest)
 * directly from `TwinSnapshot.cobweb` / `cobwebB`.
 * Each kick pushes 8 floats: `[x, x, x, y, x, y, y, y]`.
 */
function extractTrail(cobweb: Float32Array): number[] {
  const kicks = Math.floor(cobweb.length / 8);
  if (kicks <= 0) return [];
  const start = Math.max(0, kicks - MAX_TRAIL_STEPS);
  const out: number[] = [];
  for (let i = start; i < kicks; i++) {
    const x = cobweb[i * 8];
    if (x !== undefined && Number.isFinite(x)) {
      out.push(wrapUnit(x));
    }
  }
  return out;
}

export class BeatClockPanel {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private cssW = 0;
  private cssH = 0;
  private dpr = 1;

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
    this.canvas.width = Math.max(1, Math.round(w * dpr));
    this.canvas.height = Math.max(1, Math.round(h * dpr));
  }

  render(
    probe: ProbeTelemetry,
    twin: TwinSnapshot,
    mathLens: boolean,
    pulsePhase: number,
  ): void {
    const ctx = this.ctx;
    if (!ctx) return;

    if (this.cssW <= 0 || this.cssH <= 0) {
      this.resize(
        this.canvas.clientWidth || 180,
        this.canvas.clientHeight || 190,
      );
    }

    const w = this.cssW;
    const h = this.cssH;
    const pulse =
      0.5 + 0.5 * Math.sin((Number.isFinite(pulsePhase) ? pulsePhase : 0) * TWO_PI);

    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    // 1. Obsidian gallery background
    ctx.fillStyle = BG_COLOR;
    ctx.fillRect(0, 0, w, h);

    const padX = w < 175 ? 8 : 10;
    const headerH = 22;
    const footerH = 29;
    const dialTop = headerH + 2;
    const dialBottom = h - footerH - 2;
    const dialAvailH = Math.max(36, dialBottom - dialTop);
    const dialAvailW = Math.max(36, w - padX * 2);

    const cx = w * 0.5;
    const cy = dialTop + dialAvailH * 0.5;
    const outerMargin = mathLens ? 14 : 7;
    const radius = Math.max(16, Math.min(dialAvailW, dialAvailH) * 0.5 - outerMargin);

    const isChaotic =
      Number.isFinite(probe.lyapunov) && probe.lyapunov > CHAOS_THRESHOLD;
    const isShortLock =
      !isChaotic &&
      probe.period > 0 &&
      probe.period <= 16 &&
      probe.orbitPoints.length > 0;
    const isSplitBeat =
      isShortLock && probe.windingDen > 0 && probe.period > probe.windingDen;

    // 2. Crisp header (guaranteed zero clipping even at 160px width)
    const headerFontSize = w < 175 ? 10.5 : 11.5;
    ctx.font = `600 ${headerFontSize}px ${SANS_FONT}`;
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    ctx.fillStyle = "#ebe6de";

    let titleText = mathLens ? "Phase Circle S¹" : "Beat Clock";
    if (ctx.measureText(titleText).width > w - padX * 2) {
      titleText = mathLens ? "Circle S¹" : "Beat Clock";
    }
    const headerY = 12;
    const titleW = ctx.measureText(titleText).width;
    ctx.fillText(titleText, padX, headerY);

    // Optional compact right badge when there is comfortable room
    if (isShortLock && w >= 164) {
      const hasSimpleRatio = probe.windingDen >= 1 && probe.windingDen <= 16;
      const rightLabel = mathLens
        ? hasSimpleRatio
          ? `${probe.windingNum}/${probe.windingDen} · p${probe.period}`
          : `p=${probe.period}`
        : hasSimpleRatio
          ? `${probe.windingNum}:${probe.windingDen}`
          : `${probe.period}-beat`;

      ctx.font = `500 10px ${mathLens ? MONO_FONT : SANS_FONT}`;
      const badgeW = ctx.measureText(rightLabel).width + 10;
      if (padX + titleW + 10 + badgeW <= w - padX) {
        const bx = w - padX - badgeW;
        const by = headerY - 7.5;
        ctx.fillStyle = isSplitBeat
          ? "rgba(232, 184, 91, 0.14)"
          : "rgba(235, 230, 222, 0.08)";
        this.roundRect(ctx, bx, by, badgeW, 15, 7.5);
        ctx.fill();
        ctx.strokeStyle = isSplitBeat
          ? "rgba(232, 184, 91, 0.36)"
          : "rgba(235, 230, 222, 0.2)";
        ctx.lineWidth = 0.8;
        ctx.stroke();

        ctx.fillStyle = isSplitBeat ? "#f2cb78" : "#d8d2c8";
        ctx.textAlign = "center";
        ctx.fillText(rightLabel, bx + badgeW * 0.5, headerY + 0.5);
      }
    }

    // 3. Ambient center glow matching regime tone
    const glowGrad = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius * 1.15);
    if (isChaotic) {
      glowGrad.addColorStop(0, "rgba(232, 100, 82, 0.08)");
      glowGrad.addColorStop(1, "rgba(17, 16, 14, 0)");
    } else if (isShortLock) {
      glowGrad.addColorStop(0, "rgba(235, 230, 222, 0.05)");
      glowGrad.addColorStop(1, "rgba(17, 16, 14, 0)");
    } else {
      glowGrad.addColorStop(0, "rgba(154, 222, 238, 0.055)");
      glowGrad.addColorStop(1, "rgba(17, 16, 14, 0)");
    }
    ctx.fillStyle = glowGrad;
    ctx.beginPath();
    ctx.arc(cx, cy, radius * 1.15, 0, TWO_PI);
    ctx.fill();

    // 4. Circular track + subtle 45° clock tick marks
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, TWO_PI);
    ctx.strokeStyle = isChaotic
      ? "rgba(232, 100, 82, 0.28)"
      : "rgba(235, 230, 222, 0.22)";
    ctx.lineWidth = 1.5;
    ctx.stroke();

    if (radius > 24) {
      ctx.beginPath();
      ctx.arc(cx, cy, radius - 4.5, 0, TWO_PI);
      ctx.strokeStyle = "rgba(235, 230, 222, 0.055)";
      ctx.lineWidth = 0.8;
      ctx.stroke();
    }

    for (let i = 0; i < 8; i++) {
      const ang = -Math.PI * 0.5 + (i * Math.PI) / 4;
      const isCardinal = i % 2 === 0;
      const tickIn = radius - (isCardinal ? 4.5 : 2.5);
      const tickOut = radius + (isCardinal ? 2.5 : 1.5);
      const cos = Math.cos(ang);
      const sin = Math.sin(ang);

      ctx.beginPath();
      ctx.moveTo(cx + cos * tickIn, cy + sin * tickIn);
      ctx.lineTo(cx + cos * tickOut, cy + sin * tickOut);
      ctx.strokeStyle = isCardinal
        ? "rgba(235, 230, 222, 0.42)"
        : "rgba(235, 230, 222, 0.2)";
      ctx.lineWidth = isCardinal ? 1.2 : 0.9;
      ctx.stroke();
    }

    // Subtle 0°..270° degree markers ONLY in Math Lens
    if (mathLens && radius >= 28) {
      ctx.font = `500 9px ${MONO_FONT}`;
      ctx.fillStyle = "#9d968c";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const labelR = radius + 9.5;
      ctx.fillText("0°", cx, cy - labelR);
      ctx.fillText("90°", cx + labelR + 1, cy);
      ctx.fillText("180°", cx, cy + labelR);
      ctx.fillText("270°", cx - labelR - 2, cy);
    }

    // 5. Settled attractor phase markers from probe.orbitPoints
    if (isShortLock) {
      const p = Math.min(probe.period, probe.orbitPoints.length);
      const start = probe.orbitPoints.length - p;
      const pts: Array<{ x: number; y: number }> = [];
      for (let i = 0; i < p; i++) {
        const th = probe.orbitPoints[start + i];
        if (th !== undefined && Number.isFinite(th)) {
          const ang = phaseToAngle(th);
          pts.push({
            x: cx + Math.cos(ang) * radius,
            y: cy + Math.sin(ang) * radius,
          });
        }
      }

      if (pts.length >= 3) {
        ctx.beginPath();
        ctx.moveTo(pts[0]!.x, pts[0]!.y);
        for (let i = 1; i < pts.length; i++) {
          ctx.lineTo(pts[i]!.x, pts[i]!.y);
        }
        ctx.closePath();
        ctx.fillStyle = isSplitBeat
          ? "rgba(232, 184, 91, 0.07)"
          : "rgba(235, 230, 222, 0.05)";
        ctx.fill();
      }

      if (pts.length >= 2) {
        ctx.beginPath();
        ctx.moveTo(pts[0]!.x, pts[0]!.y);
        for (let i = 1; i < pts.length; i++) {
          ctx.lineTo(pts[i]!.x, pts[i]!.y);
        }
        if (pts.length > 2) {
          ctx.closePath();
        }
        ctx.strokeStyle = isSplitBeat
          ? "rgba(232, 184, 91, 0.44)"
          : "rgba(235, 230, 222, 0.34)";
        ctx.lineWidth = 1.25;
        ctx.stroke();
      }

      // Crisp ivory attractor nodes
      const nodeR = pts.length === 1 ? 4.0 : 3.0;
      for (const pt of pts) {
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, nodeR + 1.5, 0, TWO_PI);
        ctx.fillStyle = BG_COLOR;
        ctx.fill();

        ctx.beginPath();
        ctx.arc(pt.x, pt.y, nodeR, 0, TWO_PI);
        ctx.fillStyle = isSplitBeat ? "#f2d699" : "#ece8e2";
        ctx.fill();
      }
    } else if (probe.orbitPoints.length > 0) {
      // Chaotic or drifting attractor density beads along the ring
      const len = probe.orbitPoints.length;
      const stride = Math.max(1, Math.floor(len / 96));
      ctx.fillStyle = isChaotic
        ? "rgba(232, 100, 82, 0.34)"
        : "rgba(160, 222, 238, 0.28)";
      for (let i = 0; i < len; i += stride) {
        const th = probe.orbitPoints[i];
        if (th === undefined || !Number.isFinite(th)) continue;
        const ang = phaseToAngle(th);
        const px = cx + Math.cos(ang) * radius;
        const py = cy + Math.sin(ang) * radius;
        ctx.beginPath();
        ctx.arc(px, py, 1.55, 0, TWO_PI);
        ctx.fill();
      }
    }

    // 6. Live Twin A & Twin B separation arc, trails, and beads
    const thA = wrapUnit(twin.thetaA);
    const thB = wrapUnit(twin.thetaB);
    const sep = Number.isFinite(twin.separation) ? twin.separation : 0;
    const isNeutralCoasting =
      Math.abs(probe.k) < 1e-4 && Math.abs(probe.a2) < 1e-4;
    const isSnapped = !isNeutralCoasting && sep < SNAP_THRESHOLD;
    const isVisuallyClose = sep < SNAP_THRESHOLD;

    const angA = phaseToAngle(thA);
    const angB = phaseToAngle(thB);
    const ax = cx + Math.cos(angA) * radius;
    const ay = cy + Math.sin(angA) * radius;
    const bx = cx + Math.cos(angB) * radius;
    const by = cy + Math.sin(angB) * radius;

    // Shortest angular separation arc when pulling apart
    if (!isVisuallyClose && radius > 18) {
      let delta = thB - thA;
      if (delta > 0.5) delta -= 1;
      if (delta < -0.5) delta += 1;
      const arcR = Math.max(10, radius - 6.5);
      ctx.beginPath();
      ctx.arc(cx, cy, arcR, angA, angA + delta * TWO_PI, delta < 0);
      ctx.strokeStyle = isNeutralCoasting
        ? "rgba(111, 199, 214, 0.52)"
        : "rgba(232, 100, 82, 0.52)";
      ctx.lineWidth = 2.0;
      ctx.stroke();
    }

    // Short fading trails from cobweb history
    const trailB = extractTrail(twin.cobwebB);
    const trailA = extractTrail(twin.cobweb);
    this.drawTrail(ctx, cx, cy, radius, trailB, thB, "238, 106, 86");
    this.drawTrail(ctx, cx, cy, radius, trailA, thA, "152, 232, 250");

    if (isVisuallyClose) {
      // Shared pulsing sync aura + both beads visibly nested so neither hides the other
      ctx.beginPath();
      ctx.arc(ax, ay, 8.2 + 2.4 * pulse, 0, TWO_PI);
      ctx.fillStyle = `rgba(154, 232, 248, ${(0.22 - 0.08 * pulse).toFixed(3)})`;
      ctx.fill();

      // Crimson outer twin ring (Twin B)
      ctx.beginPath();
      ctx.arc(bx, by, 5.6, 0, TWO_PI);
      ctx.fillStyle = BG_COLOR;
      ctx.fill();

      ctx.beginPath();
      ctx.arc(bx, by, 4.7, 0, TWO_PI);
      ctx.fillStyle = "#e86452";
      ctx.fill();

      // Ivory-cyan bright core (Twin A)
      ctx.beginPath();
      ctx.arc(ax, ay, 3.2, 0, TWO_PI);
      ctx.fillStyle = "#c8f5ff";
      ctx.fill();

      ctx.beginPath();
      ctx.arc(ax, ay, 1.4, 0, TWO_PI);
      ctx.fillStyle = "#ffffff";
      ctx.fill();
    } else {
      // Twin B: glowing crimson bead
      ctx.beginPath();
      ctx.arc(bx, by, 8.4 + 1.6 * pulse, 0, TWO_PI);
      ctx.fillStyle = "rgba(232, 100, 82, 0.28)";
      ctx.fill();

      ctx.beginPath();
      ctx.arc(bx, by, 5.2, 0, TWO_PI);
      ctx.fillStyle = BG_COLOR;
      ctx.fill();

      ctx.beginPath();
      ctx.arc(bx, by, 4.1, 0, TWO_PI);
      ctx.fillStyle = "#f06854";
      ctx.fill();

      ctx.beginPath();
      ctx.arc(bx - 0.8, by - 0.8, 1.4, 0, TWO_PI);
      ctx.fillStyle = "#ffd6ce";
      ctx.fill();

      // Twin A: bright ivory-cyan bead
      ctx.beginPath();
      ctx.arc(ax, ay, 8.4 + 1.6 * pulse, 0, TWO_PI);
      ctx.fillStyle = "rgba(150, 232, 250, 0.25)";
      ctx.fill();

      ctx.beginPath();
      ctx.arc(ax, ay, 5.2, 0, TWO_PI);
      ctx.fillStyle = BG_COLOR;
      ctx.fill();

      ctx.beginPath();
      ctx.arc(ax, ay, 4.1, 0, TWO_PI);
      ctx.fillStyle = "#b8f1ff";
      ctx.fill();

      ctx.beginPath();
      ctx.arc(ax - 0.8, ay - 0.8, 1.4, 0, TWO_PI);
      ctx.fillStyle = "#ffffff";
      ctx.fill();
    }

    // 7. Clean bottom visual status bar
    const barW = Math.max(24, w - padX * 2);
    const barY = h - 24;
    const barH = 3.5;

    ctx.fillStyle = "#24201c";
    this.roundRect(ctx, padX, barY, barW, barH, 2);
    ctx.fill();

    const fillFrac = isNeutralCoasting
      ? clamp(sep / 0.5, 0.14, 1.0)
      : isSnapped
        ? 0.08
        : clamp(sep / 0.5, 0.14, 1.0);
    const accentColor = isNeutralCoasting
      ? "#6fc7d6"
      : isSnapped
        ? "#98e5f7"
        : "#e86452";
    const dotColor = isNeutralCoasting
      ? "#6fc7d6"
      : isSnapped
        ? "#98e5f7"
        : "#f06854";
    const labelColor = isNeutralCoasting || isSnapped ? "#b6ecf7" : "#f68978";
    const deltaColor = isNeutralCoasting || isSnapped ? "#c8f1fa" : "#ffaaa0";

    ctx.fillStyle = accentColor;
    this.roundRect(ctx, padX, barY, Math.max(4, barW * fillFrac), barH, 2);
    ctx.fill();

    const statusY = h - 10;
    const dotX = padX + 3.5;
    ctx.beginPath();
    ctx.arc(dotX, statusY, 3, 0, TWO_PI);
    ctx.fillStyle = dotColor;
    ctx.fill();

    const fullLabel = isNeutralCoasting
      ? "Steady Spacing"
      : isSnapped
        ? "Snapped Together"
        : "Pulling Apart";
    const shortLabel = isNeutralCoasting
      ? "Steady"
      : isSnapped
        ? "Snapped"
        : "Apart";

    ctx.textBaseline = "middle";
    if (mathLens) {
      const deltaText = formatDeltaTheta(sep);
      ctx.font = `500 10px ${MONO_FONT}`;
      const deltaW = ctx.measureText(deltaText).width;
      ctx.fillStyle = deltaColor;
      ctx.textAlign = "right";
      ctx.fillText(deltaText, w - padX, statusY);

      ctx.font = `600 10.5px ${SANS_FONT}`;
      const availLabelW = w - padX * 2 - deltaW - 14;
      const chosen =
        ctx.measureText(fullLabel).width <= availLabelW
          ? fullLabel
          : shortLabel;
      ctx.fillStyle = labelColor;
      ctx.textAlign = "left";
      ctx.fillText(chosen, dotX + 7, statusY);
    } else {
      ctx.font = `600 ${w < 170 ? 10.5 : 11}px ${SANS_FONT}`;
      ctx.fillStyle = labelColor;
      ctx.textAlign = "left";
      ctx.fillText(fullLabel, dotX + 7, statusY);
    }

    ctx.restore();
  }

  private drawTrail(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    radius: number,
    trail: number[],
    headPhase: number,
    rgb: string,
  ): void {
    const n = trail.length;
    if (n === 0) return;

    for (let i = 0; i < n; i++) {
      const frac = (i + 1) / (n + 1); // 0..1 oldest to newest
      const ang = phaseToAngle(trail[i]!);
      const px = cx + Math.cos(ang) * radius;
      const py = cy + Math.sin(ang) * radius;

      // Subtle chord jump hint for the latest 3 kicks
      if (i >= n - 3) {
        const nextPhase = i + 1 < n ? trail[i + 1]! : headPhase;
        const nextAng = phaseToAngle(nextPhase);
        const nx = cx + Math.cos(nextAng) * radius;
        const ny = cy + Math.sin(nextAng) * radius;
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(nx, ny);
        ctx.strokeStyle = `rgba(${rgb}, ${(0.18 * frac).toFixed(3)})`;
        ctx.lineWidth = 0.9;
        ctx.stroke();
      }

      ctx.beginPath();
      ctx.arc(px, py, 1.1 + 1.8 * frac, 0, TWO_PI);
      ctx.fillStyle = `rgba(${rgb}, ${(0.12 + 0.42 * frac).toFixed(3)})`;
      ctx.fill();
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
