import { ExperimentCanvas } from "./experimentCanvas";
import {
  stepBuild,
  twinSpread,
  challenges,
  examples,
  interpolate,
  journeyHash,
  readJourney,
  rhythm,
  type Journey,
  type Setting,
  type Slice,
} from "./experiments";
import type { TapestryView } from "./tapestryRenderer";
import type { CircleWasmBridge, ProbeTelemetry } from "./wasmBridge";

type Mode = "build" | "many" | "sweep" | "predict";
interface Host {
  state: Slice & { view: TapestryView };
  probe(): ProbeTelemetry;
  apply(value: Setting, moving: boolean): void;
  visit(value: Slice): void;
  prepare(): void;
  share(): void;
  redraw(): void;
  snapshot(): ImageData | null;
}

const byId = (id: string) => document.getElementById(id)!;
const button = (label: string, action: () => void) => {
  const el = document.createElement("button");
  el.className = "hud-btn";
  el.textContent = label;
  el.onclick = action;
  return el;
};
const same = (a: Setting, b: Setting) => a.k === b.k && a.a2 === b.a2;
const settingLabel = (s: Setting) => `${s.k.toFixed(4)} / ${s.a2.toFixed(3)}`;

export function setupExperiments(wasm: CircleWasmBridge, host: Host) {
  const { state } = host;
  const root = byId("lab");
  const canvas = byId("lab-canvas") as HTMLCanvasElement;
  const paint = new ExperimentCanvas(canvas, wasm);
  const play = byId("lab-play");
  const reverse = byId("lab-reverse");
  const readout = byId("lab-readout");
  const seek = byId("lab-seek") as HTMLInputElement;
  const duration = byId("lab-duration") as HTMLSelectElement;
  const ghost = byId("lab-ghost") as HTMLInputElement;
  const marks = byId("lab-marks");
  const options = byId("lab-options");
  const question = byId("lab-question");
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  let mode: Mode | null = null;
  let playing = false;
  let elapsed = 0;
  const kicksPerSecond = 4;
  let direction = 1;
  let lastTrace = -1;
  let lastPaint = "";
  let observed = "";
  let round = 0;
  let score = 0;
  let answered = false;
  let started = false;
  const current = (): Setting => ({ k: state.k, a2: state.a2 });
  let path: Journey = { start: current(), end: { k: 3.17, a2: 0 }, position: 0, seconds: 20 };
  let scanKey = "";

  function run(active: boolean) {
    playing = active;
    play.textContent = active ? "Pause" : "Play";
    reverse.textContent = direction === 1 ? "Reverse" : "Forward";
  }

  function restart() {
    elapsed = 0;
    host.redraw();
    lastPaint = "";
    paint.reset(host.probe());
    run(!reduced.matches);
  }

  function clearTrace() {
    canvas.hidden = true;
    lastTrace = -1;
  }

  function stop() {
    if (mode === "sweep" && playing) host.apply(current(), false);
    run(false);
  }

  function select(next: Mode | null, restored?: Journey) {
    if (mode === next && !restored) return;
    stop();
    mode = next;
    host.redraw();
    clearTrace();
    root.hidden = !mode;
    byId("experiments").setAttribute("aria-expanded", String(!!mode));
    canvas.className = "stage-canvas " + (mode === "sweep" ? "trace" : (mode ?? ""));
    for (const el of [play, byId("lab-reset"), byId("lab-step")]) el.removeAttribute("disabled");
    if (!mode) return;
    host.prepare();
    root
      .querySelectorAll<HTMLButtonElement>("[data-mode]")
      .forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.mode === mode)));
    byId("lab-examples").hidden = mode !== "many";
    byId("lab-build").hidden = mode !== "build";
    byId("lab-sweep").hidden = mode !== "sweep";
    byId("lab-predict").hidden = mode !== "predict";
    byId("lab-transport").hidden = mode === "predict";
    reverse.hidden = mode !== "sweep";
    byId("lab-step").hidden = mode === "sweep";
    byId("lab-skip").hidden = mode !== "many";
    observed = signature();
    if (mode === "sweep") {
      direction = 1;
      run(false);
      path = restored ?? {
        start: current(),
        end: state.k < 3 ? { k: 3.17, a2: 0 } : { k: 1.3, a2: 0 },
        position: 0,
        seconds: Number(duration.value),
      };
      duration.value = String(path.seconds);
      updateEndpoints();
      move(path.position, false);
    } else if (mode === "predict") {
      if (!started) ask();
      else host.visit(answered ? challenges[round].to : challenges[round].from);
    } else {
      canvas.hidden = false;
      restart();
    }
  }

  function ask() {
    const challenge = challenges[round];
    started = true;
    answered = false;
    host.visit(challenge.from);
    question.textContent = `${round + 1} / ${challenges.length}   ·   ${challenge.question}`;
    options.replaceChildren(
      ...challenge.options.map((label, i) =>
        button(label, () => {
          if (answered) return;
          answered = true;
          host.visit(challenge.to);
          const p = host.probe();
          const separation = challenge.twins ? twinSpread(wasm, p) : 0;
          const answer = challenge.test(p, separation);
          const measurement = challenge.twins
            ? `Peak distance over 80 kicks was ${separation.toFixed(3)} turns.`
            : challenge.options[answer] + ".";
          if (answer === i) score++;
          question.textContent = `${answer === i ? "Correct" : "You chose “" + label + "”"}. ${measurement} ${challenge.explain}`;
          const final = round === challenges.length - 1;
          const next = button(final ? "Play again" : "Next round", () => {
            if (final) round = score = 0;
            else round++;
            ask();
            options.querySelector("button")?.focus();
          });
          options.replaceChildren(
            `${score} / ${round + 1} correct`,
            next,
            button("Compare starts", () => select("many")),
          );
          next.focus();
        }),
      ),
    );
  }

  function updateEndpoints() {
    byId("lab-start").textContent = "Set start · " + settingLabel(path.start);
    byId("lab-end").textContent = "Set end · " + settingLabel(path.end);
    const flat = same(path.start, path.end);
    for (const b of [play, reverse, seek, byId("lab-reset")]) b.toggleAttribute("disabled", flat);
    scanKey = "";
    marks.replaceChildren();
    clearTrace();
  }

  // Sample the same pinned pace along the path. Marks indicate observed changes,
  // not exact bifurcation boundaries. Spread the work across animation frames.
  let index = 0,
    previous = "",
    lastMark = -10;
  function scan() {
    const key = String(state.probeOmega);
    if (scanKey !== key) {
      marks.replaceChildren();
      scanKey = key;
      index = 0;
      previous = "";
      lastMark = -10;
    }
    if (same(path.start, path.end)) return;
    for (let i = 0; i < 3 && index <= 80; i++, index++) {
      const position = index / 80;
      const { k, a2 } = interpolate({ ...path, position });
      const label = rhythm(wasm.probeColumn(state.probeOmega, k, a2));
      if (previous && previous !== label && index - lastMark >= 5) {
        const mark = button("", () => {
          run(false);
          move(position, false);
        });
        mark.title = `${Math.round(position * 100)}% · ${previous} → ${label}`;
        mark.setAttribute("aria-label", mark.title);
        mark.style.left = position * 100 + "%";
        marks.append(mark);
        lastMark = index;
      }
      previous = label;
    }
  }

  function describePath() {
    readout.textContent = same(path.start, path.end)
      ? "Change the sliders, then set a different end."
      : `${Math.round(path.position * 100)}% · ${rhythm(host.probe())} · Adjust Pull / Tilt to set endpoints. Blue ticks mark changes at the pin.`;
  }

  function move(t: number, moving: boolean) {
    path.position = Math.max(0, Math.min(1, t));
    seek.value = String(path.position);
    if (ghost.checked && Math.abs(lastTrace - path.position) >= 0.045) {
      const image = host.snapshot();
      if (image) {
        canvas.width = image.width;
        canvas.height = image.height;
        canvas.getContext("2d")!.putImageData(image, 0, 0);
        canvas.hidden = false;
        lastTrace = path.position;
      }
    }
    host.apply(interpolate(path), moving);
    describePath();
  }

  for (const key of ["start", "end"] as const) {
    byId("lab-" + key).onclick = () => {
      stop();
      path[key] = current();
      updateEndpoints();
      move(key === "start" ? 0 : 1, false);
    };
  }
  duration.onchange = () => {
    path.seconds = Number(duration.value);
    host.redraw();
  };
  ghost.onchange = clearTrace;
  byId("lab-share").onclick = () => {
    stop();
    move(path.position, false);
    host.share();
  };
  seek.oninput = () => {
    run(false);
    move(seek.valueAsNumber, true);
  };
  seek.onchange = () => move(seek.valueAsNumber, false);
  function resumeSweep() {
    if (path.position === (direction > 0 ? 1 : 0)) move(1 - path.position, false);
    else if (!same(state, interpolate(path))) move(path.position, false);
    run(true);
  }
  reverse.onclick = () => {
    direction *= -1;
    resumeSweep();
  };
  byId("lab-reset").onclick = () => {
    if (mode !== "sweep") return restart();
    stop();
    direction = 1;
    move(0, false);
    run(!reduced.matches && !same(path.start, path.end));
  };
  byId("lab-skip").onclick = () => {
    run(false);
    elapsed += 100 / kicksPerSecond;
  };
  byId("lab-step").onclick = () => {
    run(false);
    elapsed = mode === "many" ? elapsed + 1 / kicksPerSecond : stepBuild(elapsed);
  };
  play.onclick = () => {
    if (playing) return stop();
    if (mode === "sweep") return resumeSweep();
    if (mode === "build" && elapsed >= 15) restart();
    run(true);
  };
  for (const [label, pace] of [
    ["Half beat", 0.5],
    ["Six beats", 0.363],
    ["Turbulence", 0.326],
  ] as const) {
    byId("lab-build").append(
      button(label, () => {
        host.visit({ k: 1.3, a2: 0, probeOmega: pace });
        restart();
      }),
    );
  }
  for (const s of examples) {
    byId("lab-examples").append(
      button(s.k.toFixed(2), () => {
        host.visit(s);
        restart();
      }),
    );
  }
  root.querySelectorAll<HTMLButtonElement>("[data-mode]").forEach((b) => {
    b.onclick = () => select(b.dataset.mode as Mode);
  });
  byId("experiments").onclick = () => select(mode ? null : "build");
  byId("lab-close").onclick = () => {
    select(null);
    byId("experiments").focus();
  };
  byId("lab-focus").oninput = () => {
    lastPaint = "";
  };
  function signature() {
    return [state.k, state.a2, state.probeOmega].join(",");
  }
  let viewKey = "";
  function tick(dt: number) {
    if (!mode || mode === "predict") return;
    const view = state.view;
    const nextView = [view.omMin, view.omMax, view.thMin, view.thMax].join(",");
    if (mode === "sweep") {
      if (viewKey !== nextView) clearTrace();
      viewKey = nextView;
      scan();
      if (!same(state, interpolate(path))) {
        if (playing) run(false);
        if (!canvas.hidden) clearTrace();
        if (observed === signature()) return;
        observed = signature();
        readout.textContent = "Manual setting · Set start or end to capture these sliders.";
        return;
      }
      if (playing) {
        const t = path.position + (direction * dt) / path.seconds;
        if (t >= 1 || t <= 0) run(false);
        move(t, playing);
      } else if (observed !== signature()) describePath();
      observed = signature();
      return;
    }
    if (observed !== signature()) {
      observed = signature();
      restart();
    }
    if (playing) elapsed += dt;
    const kicks = Math.floor(elapsed * kicksPerSecond);
    const key = [
      mode === "many" ? kicks : elapsed,
      nextView,
      canvas.clientWidth,
      canvas.clientHeight,
      devicePixelRatio,
    ].join(",");
    if (key === lastPaint) return;
    lastPaint = key;
    readout.textContent =
      mode === "many"
        ? paint.many(state, kicks, (byId("lab-focus") as HTMLInputElement).valueAsNumber)
        : paint.build(state, view, elapsed);
    const finished = mode === "build" && elapsed >= 15;
    byId("lab-step").toggleAttribute("disabled", finished);
    const step = byId("lab-step");
    const label = mode === "build" && elapsed >= 10 ? "Reveal" : "Step";
    if (step.textContent !== label) step.textContent = label;
    if (finished) {
      run(false);
      host.redraw();
    }
  }

  return {
    tick,
    stop,
    get suffix() {
      return mode === "sweep" && same(state, interpolate(path)) ? journeyHash(path) : "";
    },
    get building() {
      return mode === "build" && elapsed < 15;
    },
    get mode() {
      return mode;
    },
    close: () => select(null),
    predict() {
      select("predict");
      root.querySelector<HTMLButtonElement>('[data-mode="predict"]')?.focus();
      root.scrollIntoView({ block: "nearest" });
    },
    restore(hash: string) {
      const journey = readJourney(hash);
      if (journey) select("sweep", journey);
    },
  };
}
