/**
 * Strict-TypeScript zero-copy wrapper around `circle_wasm.wasm`.
 *
 * CRITICAL INVARIANT: Any WASM call that allocates may invoke `memory.grow`,
 * detaching previously created TypedArray views. Every accessor in this module
 * re-acquires fresh views directly from `this.memory.buffer` AFTER WASM calls.
 */

export interface CircleWasmExports extends WebAssembly.Exports {
  memory: WebAssembly.Memory;

  // Lifecycle
  engine_create(): number;
  engine_destroy(handle: number): void;

  // Direct pure map helpers
  circle_step(theta: number, omega: number, k: number, a2: number): number;
  circle_deriv(theta: number, k: number, a2: number): number;
  circle_min_deriv(k: number, a2: number): number;

  // Tapestry renderer
  tapestry_begin(
    handle: number,
    k: number,
    a2: number,
    omMin: number,
    omMax: number,
    thMin: number,
    thMax: number,
    width: number,
    height: number,
    nTrans: number,
    nPlot: number,
  ): void;
  tapestry_begin_strip(
    handle: number,
    k: number,
    a2: number,
    omMin: number,
    omMax: number,
    thMin: number,
    thMax: number,
    width: number,
    height: number,
    nTrans: number,
    nPlot: number,
    startCol: number,
    endCol: number,
  ): void;
  tapestry_step(handle: number, maxCols: number): number;
  tapestry_compute(
    handle: number,
    k: number,
    a2: number,
    omMin: number,
    omMax: number,
    thMin: number,
    thMax: number,
    width: number,
    height: number,
    nTrans: number,
    nPlot: number,
  ): void;
  tapestry_rgba_ptr(handle: number): number;
  tapestry_rgba_len(handle: number): number;
  tapestry_lyap_ptr(handle: number): number;
  tapestry_winding_ptr(handle: number): number;
  tapestry_winding_num_ptr(handle: number): number;
  tapestry_winding_den_ptr(handle: number): number;
  tapestry_period_ptr(handle: number): number;
  tapestry_bistable_ptr(handle: number): number;
  tapestry_width(handle: number): number;
  tapestry_height(handle: number): number;
  tapestry_done_cols(handle: number): number;

  // 2D Universe Atlas renderer
  atlas_begin(
    handle: number,
    a2: number,
    width: number,
    height: number,
    kMin: number,
    kMax: number,
  ): void;
  atlas_begin_strip(
    handle: number,
    a2: number,
    width: number,
    height: number,
    kMin: number,
    kMax: number,
    startRow: number,
    endRow: number,
  ): void;
  atlas_step(handle: number, maxRows: number): number;
  atlas_compute(
    handle: number,
    a2: number,
    width: number,
    height: number,
    kMin: number,
    kMax: number,
  ): void;
  atlas_rgba_ptr(handle: number): number;
  atlas_rgba_len(handle: number): number;
  atlas_lyap_ptr(handle: number): number;
  atlas_winding_den_ptr(handle: number): number;
  atlas_period_ptr(handle: number): number;
  atlas_width(handle: number): number;
  atlas_height(handle: number): number;
  atlas_done_rows(handle: number): number;

  // Live single-column probe
  probe_column(handle: number, omega: number, k: number, a2: number): void;
  probe_scalars_ptr(handle: number): number;
  probe_orbit_ptr(handle: number): number;
  probe_orbit_len(handle: number): number;
  probe_return_curve_ptr(handle: number): number;
  probe_return_curve_len(handle: number): number;

  // Live twin-walker stepper
  twin_reset(handle: number, omega: number, k: number, a2: number, eps0: number): void;
  twin_step(handle: number, n: number): void;
  twin_telemetry_ptr(handle: number): number;
  twin_cobweb_ptr(handle: number): number;
  twin_cobweb_len(handle: number): number;
  twin_cobweb_b_ptr(handle: number): number;
  twin_cobweb_b_len(handle: number): number;
}

export interface TapestryParams {
  k: number;
  a2: number;
  omMin: number;
  omMax: number;
  thMin: number;
  thMax: number;
  width: number;
  height: number;
  nTrans: number;
  nPlot: number;
}

export interface TapestryBuffers {
  width: number;
  height: number;
  doneCols: number;
  rgba: Uint8ClampedArray<ArrayBuffer>;
  lyap: Float32Array<ArrayBuffer>;
  winding: Float32Array<ArrayBuffer>;
  windingNum: Int32Array<ArrayBuffer>;
  windingDen: Int32Array<ArrayBuffer>;
  period: Int32Array<ArrayBuffer>;
  bistable: Uint8Array<ArrayBuffer>;
}

export interface AtlasParams {
  a2: number;
  width: number;
  height: number;
  kMin?: number;
  kMax?: number;
}

export interface AtlasBuffers {
  width: number;
  height: number;
  doneRows: number;
  rgba: Uint8ClampedArray<ArrayBuffer>;
  lyap: Float32Array<ArrayBuffer>;
  windingDen: Int32Array<ArrayBuffer>;
  period: Int32Array<ArrayBuffer>;
}

export interface ProbeTelemetry {
  omega: number;
  k: number;
  a2: number;
  lyapunov: number;
  winding: number;
  windingNum: number;
  windingDen: number;
  period: number;
  minSlope: number;
  hasFold: boolean;
  nearCliff: boolean;
  bistable: boolean;
  orbitPoints: Float32Array<ArrayBuffer>;
  /** 256 * 3 flattened triples `[theta, f(theta), f'(theta)]`. */
  returnCurve: Float32Array<ArrayBuffer>;
}

export interface TwinSnapshot {
  thetaA: number;
  thetaB: number;
  separation: number;
  maxSeparation: number;
  eps0: number;
  kickCount: number;
  omega: number;
  k: number;
  /** Flattened `(x0, y0, x1, y1)` cobweb line segments for walker A. */
  cobweb: Float32Array<ArrayBuffer>;
  /** Flattened `(x0, y0, x1, y1)` cobweb line segments for walker B. */
  cobwebB: Float32Array<ArrayBuffer>;
}

const REQUIRED_EXPORTS: readonly (keyof CircleWasmExports)[] = [
  "memory",
  "engine_create",
  "engine_destroy",
  "circle_step",
  "circle_deriv",
  "circle_min_deriv",
  "tapestry_begin",
  "tapestry_begin_strip",
  "tapestry_step",
  "tapestry_compute",
  "tapestry_rgba_ptr",
  "tapestry_rgba_len",
  "tapestry_lyap_ptr",
  "tapestry_winding_ptr",
  "tapestry_winding_num_ptr",
  "tapestry_winding_den_ptr",
  "tapestry_period_ptr",
  "tapestry_bistable_ptr",
  "tapestry_width",
  "tapestry_height",
  "tapestry_done_cols",
  "atlas_begin",
  "atlas_begin_strip",
  "atlas_step",
  "atlas_compute",
  "atlas_rgba_ptr",
  "atlas_rgba_len",
  "atlas_lyap_ptr",
  "atlas_winding_den_ptr",
  "atlas_period_ptr",
  "atlas_width",
  "atlas_height",
  "atlas_done_rows",
  "probe_column",
  "probe_scalars_ptr",
  "probe_orbit_ptr",
  "probe_orbit_len",
  "probe_return_curve_ptr",
  "probe_return_curve_len",
  "twin_reset",
  "twin_step",
  "twin_telemetry_ptr",
  "twin_cobweb_ptr",
  "twin_cobweb_len",
  "twin_cobweb_b_ptr",
  "twin_cobweb_b_len",
];

function validateExports(raw: WebAssembly.Exports): CircleWasmExports {
  for (const key of REQUIRED_EXPORTS) {
    if (!(key in raw) || raw[key] == null) {
      throw new Error(`circle_wasm.wasm is missing required export: ${String(key)}`);
    }
  }
  return raw as CircleWasmExports;
}

export class CircleWasmBridge {
  private readonly ex: CircleWasmExports;
  private handle: number;

  private constructor(exports: CircleWasmExports) {
    this.ex = exports;
    this.handle = exports.engine_create();
    if (this.handle === 0) {
      throw new Error("Failed to allocate circle-wasm EngineHandle");
    }
  }

  /** Instantiate directly from raw WASM bytes (works in Node/Vitest and browsers). */
  static async fromBytes(bytes: BufferSource | Uint8Array): Promise<CircleWasmBridge> {
    const source: BufferSource =
      bytes instanceof Uint8Array
        ? bytes.buffer instanceof ArrayBuffer
          ? (bytes as Uint8Array<ArrayBuffer>)
          : new Uint8Array(bytes)
        : bytes;
    const { instance } = await WebAssembly.instantiate(source);
    return new CircleWasmBridge(validateExports(instance.exports));
  }

  /** Share compiled code across threads, with a separate engine and memory in each. */
  static async fromModule(module: WebAssembly.Module): Promise<CircleWasmBridge> {
    const instance = await WebAssembly.instantiate(module);
    return new CircleWasmBridge(validateExports(instance.exports));
  }

  static async compileFromUrl(url: string): Promise<WebAssembly.Module> {
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`Failed to fetch WASM from ${url}: ${response.status} ${response.statusText}`);
    }
    if (typeof WebAssembly.compileStreaming === "function" &&
        response.headers.get("content-type") === "application/wasm") {
      return WebAssembly.compileStreaming(response);
    }
    return WebAssembly.compile(await response.arrayBuffer());
  }

  static async fromUrl(url: string): Promise<CircleWasmBridge> {
    return CircleWasmBridge.fromModule(await CircleWasmBridge.compileFromUrl(url));
  }

  private assertAlive(): number {
    if (this.handle === 0) {
      throw new Error("CircleWasmBridge has already been disposed");
    }
    return this.handle;
  }

  /** Fresh reference to the live WASM linear memory ArrayBuffer. */
  private buffer(): ArrayBuffer {
    return this.ex.memory.buffer as ArrayBuffer;
  }

  get isDisposed(): boolean {
    return this.handle === 0;
  }

  dispose(): void {
    if (this.handle !== 0) {
      this.ex.engine_destroy(this.handle);
      this.handle = 0;
    }
  }

  // ---- Direct pure map math ----

  stepMap(theta: number, omega: number, k: number, a2 = 0): number {
    return this.ex.circle_step(theta, omega, k, a2);
  }

  derivMap(theta: number, k: number, a2 = 0): number {
    return this.ex.circle_deriv(theta, k, a2);
  }

  minDerivMap(k: number, a2 = 0): number {
    return this.ex.circle_min_deriv(k, a2);
  }

  // ---- Tapestry slice renderer ----

  beginTapestry(params: TapestryParams): void {
    const h = this.assertAlive();
    this.ex.tapestry_begin(
      h,
      params.k,
      params.a2,
      params.omMin,
      params.omMax,
      params.thMin,
      params.thMax,
      params.width >>> 0,
      params.height >>> 0,
      params.nTrans >>> 0,
      params.nPlot >>> 0,
    );
  }

  beginTapestryStrip(params: TapestryParams, startCol: number, endCol: number): void {
    this.ex.tapestry_begin_strip(
      this.assertAlive(),
      params.k,
      params.a2,
      params.omMin,
      params.omMax,
      params.thMin,
      params.thMax,
      params.width >>> 0,
      params.height >>> 0,
      params.nTrans >>> 0,
      params.nPlot >>> 0,
      startCol >>> 0,
      endCol >>> 0,
    );
  }

  /** Copy a packed full frame or strip for retention or transfer to another thread. */
  copyTapestryRgba(): Uint8ClampedArray<ArrayBuffer> {
    const h = this.assertAlive();
    const ptr = this.ex.tapestry_rgba_ptr(h) >>> 0;
    const len = this.ex.tapestry_rgba_len(h) >>> 0;
    return new Uint8ClampedArray(this.buffer(), ptr, len).slice();
  }

  /** Advances chunked tapestry render by up to `maxCols` columns. Returns remaining columns. */
  stepTapestry(maxCols: number): number {
    const h = this.assertAlive();
    return this.ex.tapestry_step(h, maxCols >>> 0) >>> 0;
  }

  /** Synchronously renders a complete tapestry slice and returns fresh zero-copy views. */
  computeTapestry(params: TapestryParams): TapestryBuffers {
    const h = this.assertAlive();
    this.ex.tapestry_compute(
      h,
      params.k,
      params.a2,
      params.omMin,
      params.omMax,
      params.thMin,
      params.thMax,
      params.width >>> 0,
      params.height >>> 0,
      params.nTrans >>> 0,
      params.nPlot >>> 0,
    );
    return this.getTapestryBuffers();
  }

  /** Re-acquires fresh zero-copy TypedArray views over the current tapestry buffers. */
  getTapestryBuffers(): TapestryBuffers {
    const h = this.assertAlive();
    const width = this.ex.tapestry_width(h) >>> 0;
    const height = this.ex.tapestry_height(h) >>> 0;
    const doneCols = this.ex.tapestry_done_cols(h) >>> 0;
    const rgbaPtr = this.ex.tapestry_rgba_ptr(h) >>> 0;
    const rgbaLen = this.ex.tapestry_rgba_len(h) >>> 0;
    const lyapPtr = this.ex.tapestry_lyap_ptr(h) >>> 0;
    const windingPtr = this.ex.tapestry_winding_ptr(h) >>> 0;
    const wNumPtr = this.ex.tapestry_winding_num_ptr(h) >>> 0;
    const wDenPtr = this.ex.tapestry_winding_den_ptr(h) >>> 0;
    const periodPtr = this.ex.tapestry_period_ptr(h) >>> 0;
    const bistablePtr = this.ex.tapestry_bistable_ptr(h) >>> 0;

    // Acquire memory.buffer AFTER all WASM calls so views can never be detached.
    const mem = this.buffer();
    return {
      width,
      height,
      doneCols,
      rgba: new Uint8ClampedArray(mem, rgbaPtr, rgbaLen),
      lyap: new Float32Array(mem, lyapPtr, width),
      winding: new Float32Array(mem, windingPtr, width),
      windingNum: new Int32Array(mem, wNumPtr, width),
      windingDen: new Int32Array(mem, wDenPtr, width),
      period: new Int32Array(mem, periodPtr, width),
      bistable: new Uint8Array(mem, bistablePtr, width),
    };
  }

  // ---- 2D Universe Atlas renderer ----

  beginAtlas(params: AtlasParams): void {
    const h = this.assertAlive();
    this.ex.atlas_begin(
      h,
      params.a2,
      params.width >>> 0,
      params.height >>> 0,
      params.kMin ?? 0.0,
      params.kMax ?? 3.2,
    );
  }

  beginAtlasStrip(params: AtlasParams, startRow: number, endRow: number): void {
    this.ex.atlas_begin_strip(
      this.assertAlive(),
      params.a2,
      params.width >>> 0,
      params.height >>> 0,
      params.kMin ?? 0.0,
      params.kMax ?? 3.2,
      startRow >>> 0,
      endRow >>> 0,
    );
  }

  copyAtlasRgba(): Uint8ClampedArray<ArrayBuffer> {
    const handle = this.assertAlive();
    const ptr = this.ex.atlas_rgba_ptr(handle) >>> 0;
    const len = this.ex.atlas_rgba_len(handle) >>> 0;
    return new Uint8ClampedArray(this.buffer(), ptr, len).slice();
  }

  /** Advances chunked atlas render by up to `maxRows` rows. Returns remaining rows. */
  stepAtlas(maxRows: number): number {
    const h = this.assertAlive();
    return this.ex.atlas_step(h, maxRows >>> 0) >>> 0;
  }

  /** Synchronously renders a complete 2D Arnold-tongues atlas and returns fresh views. */
  computeAtlas(params: AtlasParams): AtlasBuffers {
    const h = this.assertAlive();
    this.ex.atlas_compute(
      h,
      params.a2,
      params.width >>> 0,
      params.height >>> 0,
      params.kMin ?? 0.0,
      params.kMax ?? 3.2,
    );
    return this.getAtlasBuffers();
  }

  /** Re-acquires fresh zero-copy TypedArray views over the current atlas buffers. */
  getAtlasBuffers(): AtlasBuffers {
    const h = this.assertAlive();
    const width = this.ex.atlas_width(h) >>> 0;
    const height = this.ex.atlas_height(h) >>> 0;
    const doneRows = this.ex.atlas_done_rows(h) >>> 0;
    const cells = width * height;
    const rgbaPtr = this.ex.atlas_rgba_ptr(h) >>> 0;
    const rgbaLen = this.ex.atlas_rgba_len(h) >>> 0;
    const lyapPtr = this.ex.atlas_lyap_ptr(h) >>> 0;
    const wDenPtr = this.ex.atlas_winding_den_ptr(h) >>> 0;
    const periodPtr = this.ex.atlas_period_ptr(h) >>> 0;

    const mem = this.buffer();
    return {
      width,
      height,
      doneRows,
      rgba: new Uint8ClampedArray(mem, rgbaPtr, rgbaLen),
      lyap: new Float32Array(mem, lyapPtr, cells),
      windingDen: new Int32Array(mem, wDenPtr, cells),
      period: new Int32Array(mem, periodPtr, cells),
    };
  }

  // ---- Single-column live probe ----

  /**
   * Probes a single column `(omega, k, a2)` and returns an owned snapshot.
   * `orbitPoints` and `returnCurve` are copied via `.slice()` so subsequent WASM
   * `memory.grow` allocations (e.g. tapestry/atlas buffers) never detach them.
   */
  probeColumn(omega: number, k: number, a2 = 0): ProbeTelemetry {
    const h = this.assertAlive();
    this.ex.probe_column(h, omega, k, a2);

    const scalarsPtr = this.ex.probe_scalars_ptr(h) >>> 0;
    const orbitPtr = this.ex.probe_orbit_ptr(h) >>> 0;
    const orbitLen = this.ex.probe_orbit_len(h) >>> 0;
    const curvePtr = this.ex.probe_return_curve_ptr(h) >>> 0;
    const curveLen = this.ex.probe_return_curve_len(h) >>> 0;

    const mem = this.buffer();
    const scalars = new Float64Array(mem, scalarsPtr, 12);

    return {
      omega: scalars[0]!,
      k: scalars[1]!,
      a2: scalars[2]!,
      lyapunov: scalars[3]!,
      winding: scalars[4]!,
      windingNum: Math.round(scalars[5]!),
      windingDen: Math.round(scalars[6]!),
      period: Math.round(scalars[7]!),
      minSlope: scalars[8]!,
      hasFold: scalars[9]! >= 0.5,
      nearCliff: scalars[10]! >= 0.5,
      bistable: scalars[11]! >= 0.5,
      orbitPoints: new Float32Array(mem, orbitPtr, orbitLen).slice(),
      returnCurve: new Float32Array(mem, curvePtr, curveLen).slice(),
    };
  }

  // ---- Live twin-walker stepper ----

  resetTwin(omega: number, k: number, a2 = 0, eps0 = 1e-4): TwinSnapshot {
    const h = this.assertAlive();
    this.ex.twin_reset(h, omega, k, a2, eps0);
    return this.getTwinSnapshot();
  }

  stepTwin(n: number): TwinSnapshot {
    const h = this.assertAlive();
    this.ex.twin_step(h, n >>> 0);
    return this.getTwinSnapshot();
  }

  /**
   * Reads the current twin-walker state as an owned snapshot.
   * `cobweb` and `cobwebB` are copied via `.slice()` so subsequent WASM
   * `memory.grow` allocations never detach stored snapshots.
   */
  getTwinSnapshot(): TwinSnapshot {
    const h = this.assertAlive();
    const telPtr = this.ex.twin_telemetry_ptr(h) >>> 0;
    const cobwebPtr = this.ex.twin_cobweb_ptr(h) >>> 0;
    const cobwebLen = this.ex.twin_cobweb_len(h) >>> 0;
    const cobwebBPtr = this.ex.twin_cobweb_b_ptr(h) >>> 0;
    const cobwebBLen = this.ex.twin_cobweb_b_len(h) >>> 0;

    const mem = this.buffer();
    const tel = new Float64Array(mem, telPtr, 8);

    return {
      thetaA: tel[0]!,
      thetaB: tel[1]!,
      separation: tel[2]!,
      maxSeparation: tel[3]!,
      eps0: tel[4]!,
      kickCount: Math.round(tel[5]!),
      omega: tel[6]!,
      k: tel[7]!,
      cobweb: new Float32Array(mem, cobwebPtr, cobwebLen).slice(),
      cobwebB: new Float32Array(mem, cobwebBPtr, cobwebBLen).slice(),
    };
  }
}
