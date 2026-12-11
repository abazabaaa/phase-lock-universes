import type { TapestryView } from "./tapestryRenderer";
import { advance, buildCount, origins, type Slice } from "./experiments";
import type { CircleWasmBridge, ProbeTelemetry } from "./wasmBridge";

const gold = "#f4cd7d";
const ivory = "#ebe6de";
const dark = "#11100e";
const tau = 2 * Math.PI;
const starts = origins();
const colors = Array.from(starts, (phase) => `hsl(${190 + 205 * phase} 82% 68%)`);

function dot(c: CanvasRenderingContext2D, x: number, y: number, r: number, color: string) {
  c.fillStyle = color;
  c.beginPath();
  c.arc(x, y, r, 0, tau);
  c.fill();
}

export class ExperimentCanvas {
  private ctx: CanvasRenderingContext2D;
  private positions = origins();
  private visits = new Float64Array(4097);
  private count = 0;

  constructor(
    private canvas: HTMLCanvasElement,
    private wasm: CircleWasmBridge,
  ) {
    this.ctx = canvas.getContext("2d")!;
  }

  reset(probe: ProbeTelemetry) {
    this.count = 0;
    this.positions.set(starts);
    this.visits[0] = probe.orbitPoints[0];
  }

  private prepare() {
    const { canvas, ctx } = this;
    const w = canvas.clientWidth,
      h = canvas.clientHeight;
    const dpr = Math.min(2, devicePixelRatio);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.font = "12px -apple-system, sans-serif";
    return { c: ctx, w, h };
  }

  build(s: Slice, view: TapestryView, seconds: number) {
    const { c, w, h } = this.prepare();
    const target = buildCount(seconds);
    while (this.count < target) {
      const prev = this.visits[this.count++];
      this.visits[this.count] = this.wasm.stepMap(prev, s.probeOmega, s.k, s.a2);
    }
    const x = (w * (s.probeOmega - view.omMin)) / (view.omMax - view.omMin);
    if (x < 0 || x > w) return "Pin a visible column to build its rhythm.";
    const y = (phase: number) => (h * (view.thMax - phase)) / (view.thMax - view.thMin);
    // The neighboring columns are the real multi-seed raster underneath this mask.
    const spread = Math.min(1, Math.max(0, (seconds - 10) / 5)) * Math.max(w - x, x);
    c.fillStyle = "rgba(17,16,14,.89)";
    c.fillRect(0, 0, Math.max(0, x - spread), h);
    c.fillRect(x + spread, 0, Math.max(0, w - x - spread), h);
    if (seconds >= 15)
      return "Full tapestry · Each column repeats the experiment at a different pace, sampling multiple starts.";
    if (seconds >= 10) {
      // Sample the moving fronts directly. The full renderer supplies the
      // multi-start density behind them, including coexisting attractors.
      for (const edge of [x - spread, x + spread]) {
        if (edge < 0 || edge > w || !w) continue;
        const pace = view.omMin + (edge / w) * (view.omMax - view.omMin);
        const probe = this.wasm.probeColumn(pace, s.k, s.a2);
        c.globalAlpha = 0.55;
        for (const v of probe.orbitPoints) dot(c, edge, y(v), 1.6, gold);
        c.globalAlpha = 1;
      }
      return "4,096 kicks · Gold dots show the landings at neighboring paces.";
    }
    c.strokeStyle = "#f4cd7d66";
    c.beginPath();
    c.moveTo(x, 0);
    c.lineTo(x, h);
    c.stroke();
    // Bin repeated visits by screen row, retaining true phase for the moving point.
    const bins = new Uint16Array(h + 1);
    for (let i = 1; i <= target; i++) {
      const row = Math.round(y(this.visits[i]));
      if (row >= 0 && row <= h) bins[row]++;
    }
    for (let row = 0; row <= h; row++) {
      if (!bins[row]) continue;
      c.globalAlpha = Math.min(1, 0.28 + 0.22 * Math.log2(1 + bins[row]));
      dot(c, x, Math.max(6, Math.min(h - 6, row)), 3, ivory);
    }
    c.globalAlpha = 1;
    const phase = this.visits[target];
    const inFrame = phase >= view.thMin && phase <= view.thMax;
    const landing = Math.max(6, Math.min(h - 6, y(phase)));
    const r = Math.min(60, w * 0.13, h * 0.18);
    const cx = x > w / 2 ? w * 0.23 : w * 0.77,
      cy = h / 2;
    dot(c, cx, cy, r + 10, dark);
    c.strokeStyle = "#bab3a8";
    c.beginPath();
    c.arc(cx, cy, r, 0, tau);
    c.stroke();
    for (let i = 0; i < 12; i++)
      dot(c, cx + r * Math.sin((i * tau) / 12), cy - r * Math.cos((i * tau) / 12), 1.8, ivory);
    const dx = cx + r * Math.sin(phase * tau),
      dy = cy - r * Math.cos(phase * tau);
    c.strokeStyle = gold;
    c.beginPath();
    c.moveTo(cx, cy);
    c.lineTo(dx, dy);
    c.stroke();
    c.setLineDash([3, 5]);
    c.beginPath();
    c.moveTo(dx, dy);
    c.lineTo(x, landing);
    c.stroke();
    c.setLineDash([]);
    dot(c, dx, dy, 5, gold);
    if (inFrame) dot(c, x, landing, 6, gold);
    c.fillStyle = ivory;
    c.textAlign = "center";
    c.fillText("Column clock", cx, cy + r + 26);
    if (!inFrame) return "Landing outside the visible phase range. Zoom out to see the entire cycle.";
    return `${target.toLocaleString("en-US")} ${target === 1 ? "kick" : "kicks"} · Each landing leaves a mark. Repeated visits brighten it.`;
  }

  many(s: Slice, target: number, focus: number) {
    const { c, w, h } = this.prepare();
    advance(this.wasm, s, this.positions, target - this.count);
    this.count = target;
    const left = Math.min(w * 0.19, 95),
      right = w - left;
    const row = (phase: number) => 42 + (1 - phase) * (h - 86);
    c.fillStyle = dark;
    c.fillRect(0, 0, w, h);
    c.textAlign = "center";
    for (let i = 0; i <= 4; i++) {
      const y = row(i / 4);
      c.fillStyle = "#2a2622";
      c.fillRect(left, y, right - left, 1);
      c.fillStyle = "#bab3a8";
      c.fillText((i / 4).toFixed(2), left - 28, y + 4);
    }
    c.fillStyle = ivory;
    c.fillText("Start", left, 23);
    c.fillText("Now", right, 23);
    for (let i = 0; i <= starts.length; i++) {
      const j = i === starts.length ? focus : i;
      const color = i === starts.length ? gold : colors[j];
      const a = row(starts[j]),
        b = row(this.positions[j]);
      c.strokeStyle = color;
      c.globalAlpha = i === starts.length ? 1 : 0.32;
      c.lineWidth = i === starts.length ? 2 : 1;
      c.beginPath();
      c.moveTo(left, a);
      c.bezierCurveTo(w * 0.43, a, w * 0.57, b, right, b);
      c.stroke();
      c.globalAlpha = 1;
      dot(c, left, a, 2, color);
      dot(c, right, b, 2.5, color);
    }
    dot(c, left, row(starts[focus]), 5, gold);
    dot(c, right, row(this.positions[focus]), 5, gold);
    c.fillStyle = gold;
    const now = this.positions[focus];
    const next = this.wasm.stepMap(now, s.probeOmega, s.k, s.a2);
    c.fillText(
      `Start ${starts[focus].toFixed(3)}   ·   Now ${now.toFixed(3)}   ·   Next ${next.toFixed(3)}`,
      w / 2,
      h - 15,
    );
    return `${target} ${target === 1 ? "kick" : "kicks"} · 256 starts at pace ${s.probeOmega.toFixed(4)}. Color follows the starting position.`;
  }
}
