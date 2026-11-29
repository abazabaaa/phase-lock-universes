import type { AtlasFrame, AtlasWorkerRequest, AtlasWorkerResponse } from "./atlasWorkerClient";
import { CircleWasmBridge, type AtlasParams } from "./wasmBridge";

const ROWS_PER_STEP = 8;
const STEPS_PER_FRAME = 2;

let engine: Promise<CircleWasmBridge | null> | null = null;
let latestId = 0;

function send(message: AtlasWorkerResponse, transfer: Transferable[] = []): void {
  self.postMessage(message, { transfer });
}

async function render(id: number, params: AtlasParams): Promise<void> {
  try {
    const wasm = await engine;
    if (id !== latestId) return;
    if (!wasm) {
      send({ type: "error", id });
      return;
    }

    wasm.beginAtlas(params);
    for (let step = 1; id === latestId; step++) {
      const remaining = wasm.stepAtlas(ROWS_PER_STEP);
      if (remaining === 0 || step % STEPS_PER_FRAME === 0) {
        const { width, height, doneRows, rgba } = wasm.getAtlasBuffers();
        const frame: AtlasFrame = { width, height, doneRows, rgba: rgba.slice() };
        send({ type: "frame", id, frame }, [frame.rgba.buffer]);
      }
      if (remaining === 0) return;

      // Let the worker receive a new render request between chunks.
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  } catch {
    if (id === latestId) send({ type: "error", id });
  }
}

self.addEventListener("message", ({ data }: MessageEvent<AtlasWorkerRequest>) => {
  if (data.type === "init") {
    engine = CircleWasmBridge.fromModule(data.module).catch(() => null);
    return;
  }

  latestId = data.id;
  void render(data.id, data.params);
});
