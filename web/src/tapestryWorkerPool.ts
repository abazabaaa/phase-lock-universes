import type { TapestryParams } from "./wasmBridge";

export type TapestryWorkerRequest =
  | { type: "init"; module: WebAssembly.Module }
  | { type: "render"; id: number; params: TapestryParams; startCol: number; endCol: number }
  | { type: "cancel" };

export type TapestryWorkerResponse =
  | { type: "strip"; id: number; startCol: number; rgba: Uint8ClampedArray<ArrayBuffer> }
  | { type: "error" };

interface RenderCallbacks {
  onFrame(rgba: Uint8ClampedArray<ArrayBuffer>): void;
  onProgress?(progress: number): void;
  onError(): void;
}

interface RenderJob {
  id: number;
  params: TapestryParams;
  callbacks: RenderCallbacks;
  rgba: Uint8ClampedArray<ArrayBuffer> | null;
  stripWidth: number;
  nextCol: number;
  doneCols: number;
}

interface WorkerSlot {
  worker: Worker;
  strip: { startCol: number; endCol: number } | null;
}

const MAX_WORKERS = 8;
const MIN_STRIP_WIDTH = 48;
const STRIPS_PER_WORKER = 3;

export class TapestryWorkerPool {
  private readonly slots: WorkerSlot[] = [];
  private nextId = 0;
  private job: RenderJob | null = null;

  constructor(module: WebAssembly.Module) {
    if (typeof Worker === "undefined") return;

    const cores = globalThis.navigator?.hardwareConcurrency || 4;
    const count = Math.min(MAX_WORKERS, Math.max(1, cores - 1));
    try {
      for (let i = 0; i < count; i += 1) {
        const worker = new Worker(new URL("./tapestryWorker.ts", import.meta.url), {
          type: "module",
        });
        const slot: WorkerSlot = { worker, strip: null };
        this.slots.push(slot);
        worker.onmessage = (event: MessageEvent<TapestryWorkerResponse>) => {
          this.handleMessage(slot, event.data);
        };
        worker.onerror = (event) => {
          // The caller will retry the active request with the main-thread WASM bridge.
          event.preventDefault();
          this.fail();
        };
        worker.onmessageerror = () => this.fail();
        worker.postMessage({ type: "init", module } satisfies TapestryWorkerRequest);
      }
    } catch {
      this.destroy();
    }
  }

  get isAvailable(): boolean {
    return this.slots.length > 0;
  }

  /** Starts the latest render. Returns false when workers are unavailable. */
  render(params: TapestryParams, callbacks: RenderCallbacks): boolean {
    if (!this.isAvailable) return false;

    const job: RenderJob = {
      id: ++this.nextId,
      params,
      callbacks,
      rgba: null,
      stripWidth: Math.max(
        MIN_STRIP_WIDTH,
        Math.ceil(params.width / (this.slots.length * STRIPS_PER_WORKER)),
      ),
      nextCol: 0,
      doneCols: 0,
    };
    this.job = job;

    try {
      for (const slot of this.slots) this.dispatch(slot, job);
      return true;
    } catch {
      this.destroy();
      return false;
    }
  }

  cancel(): void {
    this.job = null;
    try {
      for (const slot of this.slots) this.cancelStrip(slot);
    } catch {
      this.destroy();
    }
  }

  destroy(): void {
    this.job = null;
    for (const { worker } of this.slots) worker.terminate();
    this.slots.length = 0;
  }

  private cancelStrip(slot: WorkerSlot): void {
    if (!slot.strip) return;
    slot.strip = null;
    slot.worker.postMessage({ type: "cancel" } satisfies TapestryWorkerRequest);
  }

  private dispatch(slot: WorkerSlot, job: RenderJob): void {
    const startCol = job.nextCol;
    if (startCol >= job.params.width) {
      this.cancelStrip(slot);
      return;
    }

    const endCol = Math.min(job.params.width, startCol + job.stripWidth);
    job.nextCol = endCol;
    slot.strip = { startCol, endCol };
    slot.worker.postMessage({
      type: "render",
      id: job.id,
      params: job.params,
      startCol,
      endCol,
    } satisfies TapestryWorkerRequest);
  }

  private handleMessage(slot: WorkerSlot, message: TapestryWorkerResponse): void {
    if (message.type === "error") {
      this.fail();
      return;
    }

    const job = this.job;
    const strip = slot.strip;
    if (!job || job.id !== message.id || !strip || strip.startCol !== message.startCol) return;

    const { width, height } = job.params;
    const stripWidth = strip.endCol - strip.startCol;
    const stripStride = stripWidth * 4;
    if (message.rgba.length !== stripStride * height) {
      this.fail();
      return;
    }

    // Start the next strip as soon as a worker is free, then merge the returned pixels.
    slot.strip = null;
    try {
      this.dispatch(slot, job);
    } catch {
      this.fail();
      return;
    }

    const rgba = job.rgba ??= stripWidth === width
      ? message.rgba
      : new Uint8ClampedArray(width * height * 4);
    if (stripWidth < width) {
      const stride = width * 4;
      const x = strip.startCol * 4;
      for (let y = 0; y < height; y += 1) {
        const from = y * stripStride;
        rgba.set(message.rgba.subarray(from, from + stripStride), y * stride + x);
      }
    }

    job.doneCols += stripWidth;
    if (job.doneCols === width) {
      this.job = null;
      job.callbacks.onFrame(rgba);
      return;
    }

    job.callbacks.onProgress?.(job.doneCols / width);
  }

  private fail(): void {
    const job = this.job;
    this.destroy();
    job?.callbacks.onError();
  }
}
