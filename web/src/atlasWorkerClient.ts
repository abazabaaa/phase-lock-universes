import type { AtlasBuffers, AtlasParams } from "./wasmBridge";

export type AtlasFrame = Pick<AtlasBuffers, "width" | "height" | "doneRows" | "rgba">;

export type AtlasWorkerRequest =
  | { type: "init"; module: WebAssembly.Module }
  | { type: "render"; id: number; params: AtlasParams };

export type AtlasWorkerResponse =
  | { type: "frame"; id: number; frame: AtlasFrame }
  | { type: "error"; id: number };

interface PendingAtlas {
  id: number;
  onFrame: (frame: AtlasFrame) => void;
  onError: () => void;
}

export class AtlasWorkerClient {
  private worker: Worker | null = null;
  private pending: PendingAtlas | null = null;
  private nextId = 0;

  constructor(module: WebAssembly.Module) {
    try {
      const worker = new Worker(new URL("./atlasWorker.ts", import.meta.url), { type: "module" });
      this.worker = worker;
      worker.addEventListener("message", this.onMessage);
      worker.addEventListener("error", this.onWorkerError);
      worker.addEventListener("messageerror", this.onWorkerError);
      worker.postMessage({ type: "init", module } satisfies AtlasWorkerRequest);
    } catch {
      this.destroy();
    }
  }

  render(
    params: AtlasParams,
    onFrame: PendingAtlas["onFrame"],
    onError: PendingAtlas["onError"],
  ): boolean {
    if (!this.worker) return false;

    const id = ++this.nextId;
    this.pending = { id, onFrame, onError };
    try {
      this.worker.postMessage({ type: "render", id, params } satisfies AtlasWorkerRequest);
      return true;
    } catch {
      this.destroy();
      return false;
    }
  }

  destroy(): void {
    this.worker?.terminate();
    this.worker = null;
    this.pending = null;
  }

  private onMessage = ({ data }: MessageEvent<AtlasWorkerResponse>): void => {
    const pending = this.pending;
    if (!pending || data.id !== pending.id) return;

    if (data.type === "error") {
      this.fail();
      return;
    }

    if (data.frame.doneRows === data.frame.height) this.pending = null;
    pending.onFrame(data.frame);
  };

  private onWorkerError = (event: Event): void => {
    event.preventDefault();
    this.fail();
  };

  private fail(): void {
    const pending = this.pending;
    this.destroy();
    pending?.onError();
  }
}
