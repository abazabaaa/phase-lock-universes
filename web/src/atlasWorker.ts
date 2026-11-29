import type { AtlasWorkerRequest, AtlasWorkerResponse } from "./atlasWorkerClient";
import { CircleWasmBridge } from "./wasmBridge";

const ROWS_PER_STEP = 2;
const steps = new MessageChannel();
let wasm: CircleWasmBridge | null = null;
let pending: Extract<AtlasWorkerRequest, { type: "render" }> | null = null;
let stepQueued = false;
let started = false;

function queueStep(): void {
  if (!wasm || !pending || stepQueued) return;
  stepQueued = true;
  steps.port2.postMessage(null);
}

function reportError(): void {
  pending = null;
  self.postMessage({ type: "error" } satisfies AtlasWorkerResponse);
}

steps.port1.onmessage = () => {
  stepQueued = false;
  if (!wasm || !pending) return;

  try {
    if (!started) {
      wasm.beginAtlasStrip(pending.params, pending.startRow, pending.endRow);
      started = true;
    }

    if (wasm.stepAtlas(ROWS_PER_STEP) > 0) {
      // Yield between short WASM calls so superseding input can replace this strip.
      queueStep();
      return;
    }

    const { id, startRow } = pending;
    const rgba = wasm.copyAtlasRgba();
    pending = null;
    const message = { type: "strip", id, startRow, rgba } satisfies AtlasWorkerResponse;
    self.postMessage(message, { transfer: [rgba.buffer] });
  } catch {
    reportError();
  }
};

self.addEventListener("message", ({ data }: MessageEvent<AtlasWorkerRequest>) => {
  if (data.type === "init") {
    void CircleWasmBridge.fromModule(data.module).then((bridge) => {
      wasm = bridge;
      queueStep();
    }, reportError);
  } else if (data.type === "render") {
    pending = data;
    started = false;
    queueStep();
  } else {
    pending = null;
  }
});
