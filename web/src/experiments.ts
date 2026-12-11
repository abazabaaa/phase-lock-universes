import { CHAOS_STRETCH_THRESHOLD } from "./ontology";
import type { CircleWasmBridge, ProbeTelemetry } from "./wasmBridge";

export interface Setting {
  k: number;
  a2: number;
}
export interface Slice extends Setting {
  probeOmega: number;
}
export interface Journey {
  start: Setting;
  end: Setting;
  position: number;
  seconds: number;
}

export function interpolate({ start, end, position }: Journey): Setting {
  if (position === 0) return start;
  if (position === 1) return end;
  return {
    k: start.k + position * (end.k - start.k),
    a2: start.a2 + position * (end.a2 - start.a2),
  };
}

// Keep journey metadata separate from the regular bookmark / state hash.
export function journeyHash({ start, end, position, seconds }: Journey): string {
  return "&sweep=" + [start.k, start.a2, end.k, end.a2, position, seconds].join(",");
}

export function readJourney(hash: string): Journey | null {
  const fields = new URLSearchParams(hash.replace(/^#/, "")).get("sweep")?.split(",");
  if (!fields || fields.length !== 6 || fields.some((s) => !s.trim())) return null;
  const nums = fields.map(Number);
  const [k, a2, k2, tilt, position, seconds] = nums;
  if (
    !nums.every(Number.isFinite) ||
    Math.min(k, k2) < 0 ||
    Math.max(k, k2) > 3.2 ||
    Math.max(Math.abs(a2), Math.abs(tilt)) > 0.45 ||
    position < 0 ||
    position > 1 ||
    ![8, 20, 60].includes(seconds)
  )
    return null;
  return { start: { k, a2 }, end: { k: k2, a2: tilt }, position, seconds };
}

export function rhythm(p: ProbeTelemetry): string {
  if (p.lyapunov > CHAOS_STRETCH_THRESHOLD) return "Turbulent";
  if (p.period === 1) return p.bistable ? "Separate locks" : "Fixed";
  return p.period ? `${p.period}-kick loop` : "No short loop";
}

export function advance(wasm: CircleWasmBridge, s: Slice, phases: Float64Array, count: number) {
  for (let i = 0; i < phases.length; i++) {
    let v = phases[i];
    for (let j = 0; j < count; j++) v = wasm.stepMap(v, s.probeOmega, s.k, s.a2);
    phases[i] = v;
  }
}

export const origins = () => Float64Array.from({ length: 256 }, (_, i) => (i + 0.5) / 256);

export function buildCount(seconds: number): number {
  // Give the first six kicks time to register, then accelerate to 4096 samples.
  if (seconds >= 10) return 4096;
  return seconds < 3
    ? Math.floor(seconds * 2)
    : Math.min(4096, Math.floor(6 * Math.pow(4096 / 6, (seconds - 3) / 7)));
}

// Advance exactly one landing even after the automatic speed-up.
// Once the column is complete each step reveals another group of columns.
export function stepBuild(seconds: number) {
  if (seconds >= 10) return Math.min(15, seconds + 0.5);
  const next = buildCount(seconds) + 1;
  if (next <= 6) return next / 2;
  if (next >= 4096) return 10;
  return 3 + (7 * Math.log((next + 0.00001) / 6)) / Math.log(4096 / 6);
}

export function twinSpread(wasm: CircleWasmBridge, p: ProbeTelemetry) {
  // Use the same start and perturbation as Nudge Twin, then restore kick zero.
  wasm.resetTwin(p.omega, p.k, p.a2, 0.0001);
  const max = wasm.stepTwin(80).maxSeparation;
  wasm.resetTwin(p.omega, p.k, p.a2, 0.0001);
  return max;
}

export interface Challenge {
  from: Slice;
  to: Slice;
  question: string;
  options: [string, string, string];
  explain: string;
  test: (p: ProbeTelemetry, maxSeparation: number) => number;
  twins?: boolean;
}
const center = (k: number, probeOmega = 0.5) => ({ k, probeOmega, a2: 0 });
export const examples = [1.3, 1.65, 2, 3.17].map((k) => center(k));
export const challenges: Challenge[] = [
  {
    from: center(1.3),
    to: center(1.65),
    question: "Raise Pull from 1.30 to 1.65. When will the center repeat?",
    options: ["After 2 kicks", "After 4 kicks", "No short loop"],
    test: (p) => (p.period === 2 ? 0 : p.period === 4 ? 1 : 2),
    explain:
      "The beat still averages half a turn per kick. It now visits four positions before returning.",
  },
  {
    from: center(1.3, 0.329),
    to: center(1.3, 0.331),
    question: "Move the pin from 0.329 to 0.331. What lies just across the red band?",
    options: ["A 3-kick loop", "More turbulence", "One fixed point"],
    test: (p) => (p.period === 3 ? 0 : p.period === 1 ? 2 : 1),
    explain: "A tiny change in pace lands on an ivory island. The same three positions repeat.",
  },
  {
    from: center(1.3, 0.34),
    to: center(1.3, 0.363),
    question: "Move into the eye at 0.363. How long is the loop inside?",
    options: ["3 kicks", "No short loop", "6 kicks"],
    test: (p) => (p.period === 6 ? 2 : p.period === 3 ? 0 : 1),
    explain: "Each of the three positions splits in two. The eye closes again near 0.38.",
  },
  {
    from: center(1.65),
    to: center(2),
    question: "At Pull 2.00, will twins starting 0.0001 turns apart separate within 80 kicks?",
    options: ["Stay within 0.01", "Exceed 0.1 turns", "Reach only 0.01–0.1"],
    twins: true,
    test: (_, max) => (max > 0.1 ? 1 : max < 0.01 ? 0 : 2),
    explain: "The same rule amplifies a tiny difference.",
  },
  {
    from: center(2),
    to: center(3.17),
    question: "Raise Pull again to 3.17. Where do different starting beats end up?",
    options: ["One shared loop", "Still turbulent", "Separate fixed points"],
    test: (p) => (p.bistable && p.period === 1 ? 2 : p.lyapunov > CHAOS_STRETCH_THRESHOLD ? 1 : 0),
    explain:
      "Order returns. Each beat stays at one of two positions. Try Many starts to see which one.",
  },
];
