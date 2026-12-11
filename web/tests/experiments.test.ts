import { readFileSync } from "node:fs";
import { beforeAll, afterAll, expect, it } from "vitest";
import { CircleWasmBridge } from "../src/wasmBridge";
import {
  advance,
  buildCount,
  stepBuild,
  examples,
  origins,
  challenges,
  twinSpread,
  interpolate,
  journeyHash,
  readJourney,
  rhythm,
} from "../src/experiments";

let wasm: CircleWasmBridge;
beforeAll(async () => {
  wasm = await CircleWasmBridge.fromBytes(
    readFileSync(new URL("../public/wasm/circle_wasm.wasm", import.meta.url)),
  );
});
afterAll(() => wasm.dispose());

it("steps one landing at a time throughout the accelerated build", () => {
  let t = 0;
  for (let n = 1; n <= 4096; n++) {
    t = stepBuild(t);
    if (buildCount(t) !== n) throw Error(`Missed kick ${n}`);
  }
  expect(t).toBe(10);
  expect(buildCount(15)).toBe(4096);
  expect(stepBuild(15)).toBe(15);
});

it("distinguishes alternating visits from two separate fixed destinations", () => {
  const labels = examples.map((s) => rhythm(wasm.probeColumn(s.probeOmega, s.k, s.a2)));
  expect(labels).toEqual(["2-kick loop", "4-kick loop", "Turbulent", "Separate locks"]);
  const a = origins();
  advance(wasm, examples[0], a, 500);
  const prev = a.slice();
  advance(wasm, examples[0], a, 1);
  expect(a.every((v, i) => Math.abs(Math.abs(v - prev[i]) - 0.5) < 1e-6)).toBe(true);

  const b = origins();
  advance(wasm, examples[3], b, 1000);
  expect([...new Set(Array.from(b, (v) => v.toFixed(4)))].sort()).toEqual(["0.2287", "0.7713"]);
  const before = b.slice();
  advance(wasm, examples[3], b, 1);
  expect(b.every((v, i) => Math.abs(v - before[i]) < 1e-6)).toBe(true);
});

it("grades the five predictions from real probe and twin telemetry", () => {
  expect(
    challenges.map((c) => {
      const p = wasm.probeColumn(c.to.probeOmega, c.to.k, c.to.a2);
      return c.test(p, c.twins ? twinSpread(wasm, p) : 0);
    }),
  ).toEqual([1, 0, 2, 1, 2]);
  expect(wasm.getTwinSnapshot().kickCount).toBe(0);
});

it("preserves both parameters in a reversible, shareable sweep", () => {
  const path = {
    start: { k: 1.3, a2: -0.1 },
    end: { k: 2.6, a2: 0.23 },
    position: 0.25,
    seconds: 60,
  };
  expect(readJourney("#u=custom" + journeyHash(path))).toEqual(path);
  expect(interpolate({ ...path, position: 0 })).toEqual(path.start);
  expect(interpolate({ ...path, position: 1 })).toEqual(path.end);
  const backwards = interpolate({ ...path, start: path.end, end: path.start, position: 0.75 });
  expect(interpolate(path).k).toBeCloseTo(backwards.k);
  expect(interpolate(path).a2).toBeCloseTo(backwards.a2);
  for (const bad of [
    "",
    "1,2",
    "1,0,2,0,0,0",
    "1,0,2,0,-1,8",
    "1,,2,0,1,8",
    "3.5,0,2,0,0,8",
    "1,0,2,NaN,0,8",
    "1,.5,2,0,0,8",
  ]) {
    expect(readJourney("#sweep=" + bad)).toBeNull();
  }
});
