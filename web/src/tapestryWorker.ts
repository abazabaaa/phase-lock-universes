import type { TapestryWorkerRequest, TapestryWorkerResponse } from "./tapestryWorkerPool";
import { CircleWasmBridge } from "./wasmBridge";

const worker = self as unknown as {
  onmessage: ((event: MessageEvent<TapestryWorkerRequest>) => void) | null;
  postMessage(message: TapestryWorkerResponse, transfer?: Transferable[]): void;
};

const COLS_PER_SLICE = 16;
// Yield to incoming requests between WASM slices without the setTimeout nesting delay.
const slices = new MessageChannel();
let wasm: CircleWasmBridge | null = null;
let pending: Extract<TapestryWorkerRequest, { type: "render" }> | null = null;
let started = false;
let sliceQueued = false;

function queueSlice(): void {
  if (!wasm || !pending || sliceQueued) return;
  sliceQueued = true;
  slices.port2.postMessage(null);
}

function reportError(): void {
  pending = null;
  worker.postMessage({ type: "error" });
}

slices.port1.onmessage = () => {
  sliceQueued = false;
  if (!wasm || !pending) return;

  try {
    if (!started) {
      wasm.beginTapestryStrip(pending.params, pending.startCol, pending.endCol);
      started = true;
    }

    if (wasm.stepTapestry(COLS_PER_SLICE) !== 0) {
      queueSlice();
      return;
    }

    const { id, startCol } = pending;
    const rgba = wasm.copyTapestryRgba();
    pending = null;
    worker.postMessage({ type: "strip", id, startCol, rgba }, [rgba.buffer]);
  } catch {
    reportError();
  }
};

worker.onmessage = ({ data }) => {
  if (data.type === "init") {
    void CircleWasmBridge.fromModule(data.module).then((bridge) => {
      wasm = bridge;
      queueSlice();
    }, reportError);
  } else if (data.type === "render") {
    pending = data;
    started = false;
    queueSlice();
  } else {
    pending = null;
  }
};
