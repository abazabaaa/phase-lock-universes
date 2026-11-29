import type { AtlasBuffers, AtlasParams } from "./wasmBridge";

export type AtlasFrame = Pick<AtlasBuffers, "width" | "height" | "doneRows" | "rgba">;

export type AtlasWorkerRequest =
  | { type: "init"; module: WebAssembly.Module }
  | { type: "render"; id: number; params: AtlasParams; startRow: number; endRow: number }
  | { type: "cancel" };

export type AtlasWorkerResponse =
  | { type: "strip"; id: number; startRow: number; rgba: AtlasFrame["rgba"] }
  | { type: "error" };

interface PendingAtlas {
  id: number;
  key: string;
  params: AtlasParams;
  rgba: AtlasFrame["rgba"];
  rowsPerStrip: number;
  nextRow: number;
  doneRows: number;
  onFrame: (frame: AtlasFrame) => void;
  onError: () => void;
}

interface AtlasWorkerSlot {
  worker: Worker;
  strip: { startRow: number; endRow: number } | null;
}

const MAX_WORKERS = 8;
const STRIPS_PER_WORKER = 4;
const MIN_ROWS_PER_STRIP = 4;
const MAX_CACHED_FRAMES = 8;

function atlasKey(params: AtlasParams): string {
  return [params.a2, params.width, params.height, params.kMin ?? 0, params.kMax ?? 3.2].join("|");
}

export class AtlasWorkerClient {
  private readonly workers: AtlasWorkerSlot[] = [];
  private readonly cache = new Map<string, AtlasFrame>();
  private available = typeof Worker !== "undefined";
  private pending: PendingAtlas | null = null;
  private nextId = 0;

  constructor(private readonly module: WebAssembly.Module) {}

  private initialize(): boolean {
    if (this.workers.length > 0) return true;
    const cores = globalThis.navigator?.hardwareConcurrency || 4;
    // Leave headroom for the tapestry pool and main thread on smaller devices.
    const count = Math.min(MAX_WORKERS, Math.max(1, Math.floor((cores * 2) / 3)));
    try {
      for (let i = 0; i < count; i += 1) {
        const worker = new Worker(new URL("./atlasWorker.ts", import.meta.url), { type: "module" });
        const slot: AtlasWorkerSlot = { worker, strip: null };
        this.workers.push(slot);
        worker.onmessage = ({ data }: MessageEvent<AtlasWorkerResponse>) => this.onMessage(slot, data);
        worker.onerror = (event) => {
          event.preventDefault();
          this.fail();
        };
        worker.onmessageerror = () => this.fail();
        worker.postMessage({ type: "init", module: this.module } satisfies AtlasWorkerRequest);
      }
      return true;
    } catch {
      this.destroy();
      return false;
    }
  }

  render(
    params: AtlasParams,
    onFrame: PendingAtlas["onFrame"],
    onError: PendingAtlas["onError"],
  ): boolean {
    if (!this.available || params.width < 1 || params.height < 1) return false;

    const key = atlasKey(params);
    const cached = this.cache.get(key);
    if (cached) {
      this.cancel();
      if (this.available) this.remember(key, cached);
      onFrame(cached);
      return true;
    }
    if (!this.initialize()) return false;

    const job: PendingAtlas = {
      id: ++this.nextId,
      key,
      params: { ...params },
      rgba: new Uint8ClampedArray(params.width * params.height * 4),
      rowsPerStrip: Math.max(
        MIN_ROWS_PER_STRIP,
        Math.ceil(params.height / (this.workers.length * STRIPS_PER_WORKER)),
      ),
      nextRow: 0,
      doneRows: 0,
      onFrame,
      onError,
    };
    this.pending = job;
    try {
      for (const slot of this.workers) this.dispatch(slot, job);
      return true;
    } catch {
      this.destroy();
      return false;
    }
  }

  cancel(): void {
    this.pending = null;
    try {
      for (const slot of this.workers) this.cancelStrip(slot);
    } catch {
      this.destroy();
    }
  }

  destroy(): void {
    this.available = false;
    for (const { worker } of this.workers) worker.terminate();
    this.workers.length = 0;
    this.pending = null;
    this.cache.clear();
  }

  private cancelStrip(slot: AtlasWorkerSlot): void {
    if (!slot.strip) return;
    slot.strip = null;
    slot.worker.postMessage({ type: "cancel" } satisfies AtlasWorkerRequest);
  }

  private dispatch(slot: AtlasWorkerSlot, job: PendingAtlas): void {
    const startRow = job.nextRow;
    if (startRow >= job.params.height) {
      this.cancelStrip(slot);
      return;
    }

    const endRow = Math.min(job.params.height, startRow + job.rowsPerStrip);
    job.nextRow = endRow;
    slot.strip = { startRow, endRow };
    slot.worker.postMessage({
      type: "render",
      id: job.id,
      params: job.params,
      startRow,
      endRow,
    } satisfies AtlasWorkerRequest);
  }

  private onMessage(slot: AtlasWorkerSlot, data: AtlasWorkerResponse): void {
    if (data.type === "error") {
      this.fail();
      return;
    }

    const job = this.pending;
    const strip = slot.strip;
    if (!job || data.id !== job.id || data.startRow !== strip?.startRow) return;

    const { width, height } = job.params;
    const stride = width * 4;
    const rows = strip.endRow - strip.startRow;
    if (data.rgba.length !== rows * stride) {
      this.fail();
      return;
    }

    slot.strip = null;
    job.rgba.set(data.rgba, stride * strip.startRow);
    job.doneRows += rows;
    if (job.doneRows === height) {
      this.pending = null;
      const frame: AtlasFrame = { width, height, doneRows: height, rgba: job.rgba };
      this.remember(job.key, frame);
      job.onFrame(frame);
      return;
    }

    try {
      this.dispatch(slot, job);
    } catch {
      this.fail();
    }
  }

  private remember(key: string, frame: AtlasFrame): void {
    this.cache.delete(key);
    this.cache.set(key, frame);
    if (this.cache.size > MAX_CACHED_FRAMES) {
      const oldest = this.cache.keys().next();
      if (!oldest.done) this.cache.delete(oldest.value);
    }
  }

  private fail(): void {
    const pending = this.pending;
    this.destroy();
    pending?.onError();
  }
}
