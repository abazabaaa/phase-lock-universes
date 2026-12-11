import { isReferenceTapestry, loadReferenceTapestry, REFERENCE_TAPESTRY } from "./referenceTapestry";
import type { TapestryWorkerPool } from "./tapestryWorkerPool";
import type { CircleWasmBridge, TapestryParams } from "./wasmBridge";

export interface TapestryView {
  omMin: number;
  omMax: number;
  thMin: number;
  thMax: number;
}

export type TapestryMotion = "navigation" | "pinch" | "parameters" | "slider";

export interface TapestryOverlayOptions {
  view: TapestryView;
  probeOmega: number;
  hoverOmega: number | null;
  probeOrbitPoints: Float32Array;
  building?: boolean;
  probeTone: "ivory" | "amber" | "gold" | "crimson" | "cyan";
  mathLens: boolean;
  showLandmarks: boolean;
  landmarks: readonly { id: string; label: string; omega: number }[];
  compareSplit: number | null;
  pulsePhase: number;
  isLockedPin: boolean;
}

interface PresentedFrame extends TapestryParams {
  rgba: Uint8ClampedArray<ArrayBuffer>;
}

interface RenderTarget {
  key: string;
  params: TapestryParams;
}

interface LandmarkLayoutItem {
  id: string;
  label: string;
  omega: number;
  anchorX: number;
  mode: "pill" | "dot";
  x: number;
  y: number;
  w: number;
  h: number;
}

interface LandmarkLayoutCache {
  landmarks: TapestryOverlayOptions["landmarks"];
  width: number;
  height: number;
  omMin: number;
  omMax: number;
  items: readonly LandmarkLayoutItem[];
}

interface ReferenceLayer {
  element: HTMLDivElement;
  view: TapestryView | null;
  split: number | null;
}

interface TonePalette {
  stroke: string;
  glow: string;
  core: string;
}

const OBSIDIAN_BG = "#11100e";
const NO_LANDMARK_LAYOUTS: readonly LandmarkLayoutItem[] = [];

// Exact mathematical domain of `web/public/reference_tapestry.jpg`
const REF_OM_MIN = 0.08781;
const REF_OM_MAX = 0.94264;
const REF_TH_MIN = 0.0;
const REF_TH_MAX = 1.0;

interface MotionPolicy {
  /** The gesture moves the view, so earlier frames can be reprojected onto it. */
  readonly movesView: boolean;
  /** Orbit sample budgets, finest first. Use coarser sampling under load and restore detail when frames have headroom. */
  readonly samples: readonly { readonly nTrans: number; readonly nPlot: number }[];
}
const MOTION_SAMPLES = { nTrans: 420, nPlot: 480 };
const MOTION_POLICY: Record<TapestryMotion, MotionPolicy> = {
  navigation: { movesView: true, samples: [MOTION_SAMPLES] },
  pinch: { movesView: true, samples: [MOTION_SAMPLES] },
  parameters: { movesView: false, samples: [MOTION_SAMPLES] },
  slider: { movesView: false, samples: [{ nTrans: 300, nPlot: 320 }, { nTrans: 220, nPlot: 240 }] },
};
const MOTION_FRAME_BUDGET_MS = 1000 / 60;
const MIN_REPROJECTED_COVERAGE = 0.8;
const MIN_REPROJECTED_DETAIL = 0.55;
const MIN_MOTION_DETAIL = 0.65;
const FALLBACK_COLS_PER_TICK = 48;
const FRAME_CACHE_SIZE = 3;
const PINCH_FRAME_CACHE_SIZE = 2;

const MAX_DEVICE_RECOVERY_ATTEMPTS = 2;

const TONE_PALETTES: Record<TapestryOverlayOptions["probeTone"], TonePalette> = {
  ivory: {
    stroke: "#ebe6de",
    glow: "rgba(235, 230, 222, 0.42)",
    core: "#ffffff",
  },
  amber: {
    stroke: "#f0a95b",
    glow: "rgba(240, 169, 91, 0.48)",
    core: "#ffe2bc",
  },
  gold: {
    stroke: "#e8b85b",
    glow: "rgba(232, 184, 91, 0.52)",
    core: "#fff2cc",
  },
  crimson: {
    stroke: "#e86452",
    glow: "rgba(232, 100, 82, 0.52)",
    core: "#ffb8ac",
  },
  cyan: {
    stroke: "#6fc7d6",
    glow: "rgba(111, 199, 214, 0.48)",
    core: "#d4f6fc",
  },
};

const TAPESTRY_WGSL = /* wgsl */ `
struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> VsOut {
  var positions = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>( 3.0, -1.0),
    vec2<f32>(-1.0,  3.0),
  );
  let p = positions[vid];
  var out: VsOut;
  out.pos = vec4<f32>(p, 0.0, 1.0);
  out.uv = vec2<f32>(0.5 * (p.x + 1.0), 0.5 * (1.0 - p.y));
  return out;
}

@group(0) @binding(0) var texSampler: sampler;
@group(0) @binding(1) var tapestryTex: texture_2d<f32>;
@group(0) @binding(2) var<uniform> tapestryView: vec4<f32>;

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  let uv = tapestryView.xy + in.uv * tapestryView.zw;
  let c = textureSample(tapestryTex, texSampler, uv).rgb;
  if (any(uv < vec2<f32>(0.0)) || any(uv > vec2<f32>(1.0))) {
    return vec4<f32>(17.0 / 255.0, 16.0 / 255.0, 14.0 / 255.0, 1.0);
  }
  // Subtle linear-tone HDR sheen on dense ember caustics & bright ivory filaments,
  // preserving the exact obsidian background RGB(17, 16, 14) untouched.
  let luma = dot(c, vec3<f32>(0.2126, 0.7152, 0.0722));
  let highlight = smoothstep(0.42, 0.96, luma);
  let warmLift = vec3<f32>(1.035, 1.015, 0.995);
  let lifted = min(
    c * warmLift + vec3<f32>(0.014, 0.007, 0.003) * highlight,
    vec3<f32>(1.0),
  );
  let outRgb = mix(c, lifted, highlight * 0.42);
  return vec4<f32>(outRgb, 1.0);
}
`;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function getDevicePixelRatio(): number {
  if (typeof window !== "undefined" && Number.isFinite(window.devicePixelRatio)) {
    return clamp(window.devicePixelRatio, 1, 2);
  }
  return 1;
}

function renderKey(p: TapestryParams): string {
  return [p.k, p.a2, p.omMin, p.omMax, p.thMin, p.thMax, p.width, p.height].join("|");
}

function computeNiceTicks(minVal: number, maxVal: number, targetCount: number): number[] {
  const span = maxVal - minVal;
  if (!Number.isFinite(span) || span <= 1e-12 || targetCount < 2) {
    return [];
  }
  const rawStep = span / targetCount;
  const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const norm = rawStep / mag;
  const niceFactor = norm <= 1.5 ? 1 : norm <= 3.5 ? 2 : norm <= 7.5 ? 5 : 10;
  const step = niceFactor * mag;

  const first = Math.ceil((minVal - 1e-12) / step) * step;
  const ticks: number[] = [];
  for (let v = first; v <= maxVal + 1e-12 && ticks.length < 24; v += step) {
    const clean = Math.abs(v) < 1e-12 ? 0 : v;
    if (clean >= minVal - 1e-12 && clean <= maxVal + 1e-12) {
      ticks.push(clean);
    }
  }
  return ticks;
}

function formatAxisNumber(value: number, span: number): string {
  const decimals =
    span >= 0.4 ? 2 : span >= 0.08 ? 3 : span >= 0.008 ? 4 : 5;
  return value.toFixed(decimals);
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rad = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

export class TapestryRenderer {
  public backend: "webgpu" | "canvas2d" = "canvas2d";

  private readonly gpuCanvas: HTMLCanvasElement;
  private readonly overlayCanvas: HTMLCanvasElement;
  private readonly onBackendChange?: (b: "webgpu" | "canvas2d") => void;

  private cssW: number;
  private cssH: number;
  private dpr: number;

  // WebGPU resources
  private gpuCtx: GPUCanvasContext | null = null;
  private gpuDevice: GPUDevice | null = null;
  private gpuFormat: GPUTextureFormat | null = null;
  private gpuPipeline: GPURenderPipeline | null = null;
  private gpuSampler: GPUSampler | null = null;
  private gpuViewBuffer: GPUBuffer | null = null;
  private uploadedGpuFrame: PresentedFrame | null = null;
  private gpuTexture: GPUTexture | null = null;
  private gpuBindGroup: GPUBindGroup | null = null;
  private gpuTexW = 0;
  private gpuTexH = 0;
  private gpuRecoveryAttempts = 0;
  private gpuContextClaimed = false;

  // Canvas2D parity fallback resources
  private canvas2dCtx: CanvasRenderingContext2D | null = null;
  private offscreenCanvas: HTMLCanvasElement | null = null;
  private offscreenCtx: CanvasRenderingContext2D | null = null;
  private uploadedCanvasFrame: PresentedFrame | null = null;
  private fallbackToOverlayCanvas = false;

  // Overlay 2D context
  private overlayCtx: CanvasRenderingContext2D | null = null;
  private landmarkLayoutCache: LandmarkLayoutCache | null = null;

  // Frame retention + progressive refinement state
  private lastPresentedFrame: PresentedFrame | null = null;
  private displayedViewKey = "";
  private readonly viewTransform = new Float32Array([0, 0, 1, 1]);
  private readonly frameCache = new Map<string, PresentedFrame>();
  private readonly recentPinchFrames: PresentedFrame[] = [];
  private workers: TapestryWorkerPool | null = null;
  private activeJob: (RenderTarget & { motion: boolean; followsPinch?: boolean }) | null = null;
  private latestMotion: { target: RenderTarget; mode: TapestryMotion } | null = null;
  private motionRung = 0;
  private fastMotionFrames = 0;
  private refiningOnMain = false;
  private refineProgress = 1;
  private referenceFrame: PresentedFrame | null = null;
  private referenceAbort: AbortController | null = null;

  // Reference image compare curtain
  private compareImage: HTMLImageElement | null = null;
  private referenceLayer: ReferenceLayer | null = null;
  private destroyed = false;

  constructor(
    gpuCanvas: HTMLCanvasElement,
    overlayCanvas: HTMLCanvasElement,
    private readonly assetBase = "/",
    onBackendChange?: (b: "webgpu" | "canvas2d") => void,
  ) {
    this.gpuCanvas = gpuCanvas;
    this.overlayCanvas = overlayCanvas;
    this.onBackendChange = onBackendChange;
    this.dpr = getDevicePixelRatio();

    const initW = gpuCanvas.clientWidth || gpuCanvas.width || 800;
    const initH = gpuCanvas.clientHeight || gpuCanvas.height || 450;
    this.cssW = Math.max(1, initW);
    this.cssH = Math.max(1, initH);

    if (typeof overlayCanvas.getContext === "function") {
      this.overlayCtx = overlayCanvas.getContext("2d");
    }
  }

  setWorkers(workers: TapestryWorkerPool): void {
    this.workers = workers;
  }

  preloadReference(): void {
    if (this.referenceAbort || this.destroyed) return;
    this.referenceAbort = new AbortController();
    void loadReferenceTapestry(this.assetBase, this.referenceAbort.signal).then((rgba) => {
      if (!rgba || this.destroyed) return;
      const frame = { ...REFERENCE_TAPESTRY, rgba };
      this.referenceFrame = frame;
      const job = this.activeJob;
      if (job?.key === renderKey(REFERENCE_TAPESTRY) &&
          (!this.latestMotion || this.latestMotion.target.key === job.key)) {
        this.workers?.cancel();
        this.completeFrame(job.key, frame);
      }
    });
  }

  async init(): Promise<"webgpu" | "canvas2d"> {
    const ok = await this.initWebGpu();
    if (this.destroyed) return this.backend;
    if (ok) {
      this.setBackend("webgpu");
      this.presentStoredFrame();
      return "webgpu";
    }
    this.initCanvas2dFallback();
    this.setBackend("canvas2d");
    this.presentStoredFrame();
    return "canvas2d";
  }

  private setBackend(next: "webgpu" | "canvas2d"): void {
    const changed = this.backend !== next;
    this.backend = next;
    if (changed) {
      this.onBackendChange?.(next);
    }
  }

  private async initWebGpu(): Promise<boolean> {
    if (this.destroyed) {
      return false;
    }
    if (typeof navigator === "undefined" || !("gpu" in navigator) || !navigator.gpu) {
      return false;
    }
    if (typeof this.gpuCanvas.getContext !== "function") {
      return false;
    }

    try {
      const adapter =
        (await navigator.gpu.requestAdapter({ powerPreference: "high-performance" })) ??
        (await navigator.gpu.requestAdapter());
      if (!adapter) {
        return false;
      }

      const device = await adapter.requestDevice();
      if (this.destroyed) {
        device.destroy();
        return false;
      }
      const format = navigator.gpu.getPreferredCanvasFormat();

      const shaderModule = device.createShaderModule({
        label: "tapestry-present-shader",
        code: TAPESTRY_WGSL,
      });

      const pipeline = device.createRenderPipeline({
        label: "tapestry-present-pipeline",
        layout: "auto",
        vertex: {
          module: shaderModule,
          entryPoint: "vs_main",
        },
        fragment: {
          module: shaderModule,
          entryPoint: "fs_main",
          targets: [{ format }],
        },
        primitive: {
          topology: "triangle-list",
        },
      });

      const sampler = device.createSampler({
        label: "tapestry-linear-sampler",
        magFilter: "linear",
        minFilter: "linear",
        addressModeU: "clamp-to-edge",
        addressModeV: "clamp-to-edge",
      });

      // Claim the WebGPU canvas context only AFTER adapter, device, and pipeline succeed
      // so fallback to Canvas2D on gpuCanvas stays unobstructed if WebGPU isn't supported.
      const ctx = this.gpuCtx ?? this.gpuCanvas.getContext("webgpu");
      if (!ctx) {
        device.destroy();
        return false;
      }
      this.gpuContextClaimed = true;
      ctx.configure({
        device,
        format,
        alphaMode: "opaque",
      });

      this.gpuCtx = ctx;
      this.gpuDevice = device;
      this.gpuFormat = format;
      this.gpuPipeline = pipeline;
      this.gpuSampler = sampler;
      this.gpuViewBuffer = device.createBuffer({
        label: "tapestry-view-transform",
        size: this.viewTransform.byteLength,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      this.gpuTexture = null;
      this.gpuBindGroup = null;
      this.gpuTexW = 0;
      this.gpuTexH = 0;
      this.fallbackToOverlayCanvas = false;

      this.attachDeviceLostHandler(device);
      return true;
    } catch {
      return false;
    }
  }

  private attachDeviceLostHandler(device: GPUDevice): void {
    void device.lost.then(async (info) => {
      if (this.destroyed || this.gpuDevice !== device) {
        return;
      }
      if (info.reason === "destroyed") {
        return;
      }
      this.releaseWebGpuHandles();

      if (this.gpuRecoveryAttempts < MAX_DEVICE_RECOVERY_ATTEMPTS) {
        this.gpuRecoveryAttempts += 1;
        const recovered = await this.initWebGpu();
        if (recovered) {
          this.setBackend("webgpu");
          this.presentStoredFrame();
          return;
        }
      }

      this.initCanvas2dFallback();
      this.setBackend("canvas2d");
      this.presentStoredFrame();
    });
  }

  private releaseWebGpuHandles(): void {
    try {
      this.gpuTexture?.destroy();
      this.gpuViewBuffer?.destroy();
    } catch {
      // Ignore already-lost texture errors.
    }
    this.gpuTexture = null;
    this.gpuBindGroup = null;
    this.gpuPipeline = null;
    this.gpuSampler = null;
    this.gpuViewBuffer = null;
    this.gpuDevice = null;
    this.uploadedGpuFrame = null;
    this.gpuTexW = 0;
    this.gpuTexH = 0;
  }

  private initCanvas2dFallback(): void {
    if (!this.gpuContextClaimed && typeof this.gpuCanvas.getContext === "function") {
      this.canvas2dCtx = this.gpuCanvas.getContext("2d", { alpha: false });
    } else {
      this.canvas2dCtx = null;
    }
    // If gpuCanvas was previously bound to WebGPU, it cannot yield a 2D context;
    // transparently paint the tapestry onto overlayCanvas underneath overlay marks.
    this.fallbackToOverlayCanvas = !this.canvas2dCtx;
    if (this.fallbackToOverlayCanvas && this.referenceLayer) {
      this.referenceLayer.element.hidden = true;
    }
  }

  private ensureOffscreenBuffer(width: number, height: number): boolean {
    if (typeof document === "undefined") {
      return false;
    }
    if (!this.offscreenCanvas) {
      this.offscreenCanvas = document.createElement("canvas");
      this.offscreenCtx = this.offscreenCanvas.getContext("2d");
    }
    if (!this.offscreenCanvas || !this.offscreenCtx) {
      return false;
    }
    if (this.offscreenCanvas.width !== width || this.offscreenCanvas.height !== height) {
      this.offscreenCanvas.width = width;
      this.offscreenCanvas.height = height;
      this.uploadedCanvasFrame = null;
    }
    return true;
  }

  resize(cssW: number, cssH: number): void {
    if (!Number.isFinite(cssW) || !Number.isFinite(cssH) || cssW <= 0 || cssH <= 0) {
      return;
    }
    const dpr = getDevicePixelRatio();
    const nextCssW = Math.max(1, cssW);
    const nextCssH = Math.max(1, cssH);
    const bw = Math.max(1, Math.round(nextCssW * dpr));
    const bh = Math.max(1, Math.round(nextCssH * dpr));

    this.cssW = nextCssW;
    this.cssH = nextCssH;
    this.dpr = dpr;

    let backingChanged = false;
    if (this.gpuCanvas.width !== bw || this.gpuCanvas.height !== bh) {
      this.gpuCanvas.width = bw;
      this.gpuCanvas.height = bh;
      backingChanged = true;
    }
    if (this.overlayCanvas.width !== bw || this.overlayCanvas.height !== bh) {
      this.overlayCanvas.width = bw;
      this.overlayCanvas.height = bh;
    }

    if (backingChanged) {
      if (this.backend === "webgpu" && this.gpuCtx && this.gpuDevice && this.gpuFormat) {
        try {
          this.gpuCtx.configure({
            device: this.gpuDevice,
            format: this.gpuFormat,
            alphaMode: "opaque",
          });
        } catch {
          // Device loss handler manages recovery if configure fails.
        }
      }
      // Immediately repaint the last crisp frame so resizing never flashes blank.
      this.presentStoredFrame();
    }
  }

  scheduleRender(
    wasm: CircleWasmBridge,
    k: number,
    a2: number,
    view: TapestryView,
    followPinch = false,
  ): void {
    if (this.destroyed || wasm.isDisposed) return;
    this.latestMotion = null;
    this.motionRung = 0;
    this.fastMotionFrames = 0;
    const target = this.renderTarget(k, a2, view);
    if (this.presentCached(target)) return;
    this.presentForTarget(wasm, target, followPinch);
    this.startExact(wasm, target);
  }

  scheduleMotion(
    wasm: CircleWasmBridge,
    k: number,
    a2: number,
    view: TapestryView,
    mode: TapestryMotion,
  ): void {
    if (this.destroyed || wasm.isDisposed) return;
    const target = this.renderTarget(k, a2, view);
    this.latestMotion = { target, mode };
    if (this.presentCached(target)) return;
    const presented = this.lastPresentedFrame;
    if (!MOTION_POLICY[mode].movesView && !this.activeJob &&
        presented && renderKey(presented) === target.key) return;
    this.presentForTarget(wasm, target, mode === "pinch");

    if (!this.workers?.isAvailable) {
      // Finish a full frame during a slider drag, then pick up the newest input.
      if (mode === "slider") {
        if (!this.refiningOnMain) this.startExact(wasm, target);
      } else if (this.activeJob?.key !== target.key) {
        this.activeJob = null;
        this.refiningOnMain = false;
      }
      return;
    }
    if (this.activeJob?.motion) return;
    if (mode === "pinch" && this.activeJob?.followsPinch &&
        this.projectedDetail(this.lastPresentedFrame, target.params) >= MIN_MOTION_DETAIL) return;
    this.continueMotion(wasm, target, mode);
  }

  private renderTarget(k: number, a2: number, view: TapestryView): RenderTarget {
    const params = isReferenceTapestry(k, a2, view) ? REFERENCE_TAPESTRY : {
      ...REFERENCE_TAPESTRY,
      ...view,
      k,
      a2,
      width: clamp(Math.round(this.cssW * this.dpr), 128, REFERENCE_TAPESTRY.width),
      height: clamp(Math.round(this.cssH * this.dpr), 128, REFERENCE_TAPESTRY.height),
    };
    return { key: renderKey(params), params };
  }

  private presentCached({ key }: RenderTarget): boolean {
    const cached = (key === renderKey(REFERENCE_TAPESTRY) ? this.referenceFrame : null) ??
      this.frameCache.get(key);
    if (!cached) return false;

    if (this.lastPresentedFrame !== cached || this.displayedViewKey !== key || this.activeJob) {
      this.workers?.cancel();
      this.completeFrame(key, cached);
    }
    return true;
  }

  private presentForTarget(
    wasm: CircleWasmBridge,
    { key, params }: RenderTarget,
    followPinch = false,
  ): void {
    if (this.displayedViewKey === key) return;
    if (key === renderKey(REFERENCE_TAPESTRY)) this.preloadReference();

    const source = this.findProjectionSource(params, followPinch);
    if (source) {
      this.showFrame(key, source, params);
    } else if (!this.lastPresentedFrame && key !== renderKey(REFERENCE_TAPESTRY)) {
      this.presentBootstrap(wasm, { key, params });
    }
  }

  private findProjectionSource(target: TapestryParams, followPinch: boolean): PresentedFrame | null {
    const previous = this.lastPresentedFrame;
    if (this.projectedDetail(previous, target) >= MIN_MOTION_DETAIL) return previous;

    // Pinch geometry follows the current input while the workers render more detail.
    const minDetail = followPinch ? 0 : MIN_REPROJECTED_DETAIL;
    const previousDetail = this.projectionScore(previous, target, followPinch);

    // A wider cached view can cover a zoom-out or a newly exposed part of a pan.
    let best = previousDetail >= minDetail ? previous : null;
    let bestDetail = Math.max(minDetail, previousDetail);
    const candidates = [this.referenceFrame, ...this.frameCache.values()];
    if (followPinch) candidates.push(...this.recentPinchFrames);
    for (const frame of candidates) {
      const detail = this.projectionScore(frame, target, followPinch);
      if (detail > bestDetail) {
        best = frame;
        bestDetail = detail;
      }
    }
    return best;
  }

  private startExact(wasm: CircleWasmBridge, target: RenderTarget, followsPinch = false): void {
    const { key, params } = target;
    if (this.activeJob?.key === key && !this.activeJob.motion) return;
    const job = { ...target, motion: false, followsPinch };
    this.activeJob = job;
    this.refiningOnMain = false;
    this.refineProgress = 0;

    const startFallback = (): void => {
      if (this.activeJob !== job || this.destroyed || wasm.isDisposed) return;
      if (!this.lastPresentedFrame) this.presentBootstrap(wasm, target);
      wasm.beginTapestry(params);
      this.refiningOnMain = true;
    };
    const accepted = this.workers?.render(params, {
      onFrame: (rgba) => {
        if (this.activeJob !== job || wasm.isDisposed) return;
        const frame = { ...params, rgba };
        const latest = this.latestMotion;
        if (followsPinch && latest?.mode === "pinch" && latest.target.key !== key) {
          this.activeJob = null;
          this.presentMotionFrame(latest.target, frame, true);
          this.continueMotion(wasm, latest.target, "pinch");
        } else {
          this.completeFrame(key, frame);
        }
      },
      onProgress: (progress) => {
        if (this.activeJob === job) this.refineProgress = progress;
      },
      onError: startFallback,
    });
    if (!accepted) startFallback();
  }

  private continueMotion(wasm: CircleWasmBridge, target: RenderTarget, mode: TapestryMotion): void {
    const { key, params } = target;
    const { movesView, samples } = MOTION_POLICY[mode];
    if (movesView && this.projectedDetail(this.lastPresentedFrame, params) >= MIN_MOTION_DETAIL) {
      this.startExact(wasm, target, mode === "pinch");
      return;
    }

    // Finish one full-size raster before taking the latest position. Restarting on
    // every input can leave the same texture stretched throughout a fast gesture.
    const job = { ...target, motion: true };
    this.activeJob = job;
    this.refiningOnMain = false;
    this.refineProgress = 0;
    const rung = Math.min(this.motionRung, samples.length - 1);
    const motionParams = { ...params, ...samples[rung] };
    const startedAt = performance.now();
    const failed = (): void => {
      if (this.activeJob !== job) return;
      this.activeJob = null;
      if (this.latestMotion?.mode === "slider") this.startExact(wasm, this.latestMotion.target);
    };
    const accepted = this.workers?.render(motionParams, {
      onFrame: (rgba) => {
        if (this.activeJob !== job || wasm.isDisposed) return;
        this.activeJob = null;
        const latest = this.latestMotion;
        if (!latest) return;

        const frame = { ...motionParams, rgba };
        if (latest.mode === mode && samples.length > 1) {
          const elapsed = performance.now() - startedAt;
          if (elapsed > MOTION_FRAME_BUDGET_MS) {
            this.motionRung = Math.min(rung + 1, samples.length - 1);
          }
          // Require sustained headroom for the more expensive sample budget.
          this.fastMotionFrames = rung > 0 && elapsed < 0.7 * MOTION_FRAME_BUDGET_MS
            ? this.fastMotionFrames + 1 : 0;
          if (this.fastMotionFrames >= 3) {
            this.motionRung = rung - 1;
            this.fastMotionFrames = 0;
          }
        }
        if (!MOTION_POLICY[latest.mode].movesView) {
          this.showFrame(key, frame);
        } else {
          this.presentMotionFrame(latest.target, frame, latest.mode === "pinch");
        }

        if (latest.target.key !== key) {
          this.continueMotion(wasm, latest.target, latest.mode);
        } else if (latest.mode === "navigation") {
          this.startExact(wasm, latest.target);
        }
      },
      onError: failed,
    });
    if (!accepted) failed();
  }

  private presentMotionFrame({ key, params }: RenderTarget, frame: PresentedFrame, followPinch: boolean): void {
    if (followPinch && frame.k === params.k && frame.a2 === params.a2) {
      this.recentPinchFrames.push(frame);
      if (this.recentPinchFrames.length > PINCH_FRAME_CACHE_SIZE) this.recentPinchFrames.shift();
    }
    const detail = this.projectionScore(frame, params, followPinch);
    if (detail > 0 && detail >= (followPinch ? 0 : MIN_REPROJECTED_DETAIL) &&
        detail >= this.projectionScore(this.lastPresentedFrame, params, followPinch)) {
      this.showFrame(key, frame, params);
    }
  }

  private projectionScore(frame: PresentedFrame | null, target: TapestryParams, followPinch: boolean): number {
    const coveredDetail = this.projectedDetail(frame, target);
    if (!followPinch) return coveredDetail;
    // Favor a covering raster when zooming out, before comparing their sample densities.
    return coveredDetail > 0 ? 1 + coveredDetail : this.projectedDetail(frame, target, 0);
  }

  private projectedDetail(
    frame: PresentedFrame | null,
    target: TapestryParams,
    minCoverage = MIN_REPROJECTED_COVERAGE,
  ): number {
    if (!frame || frame.k !== target.k || frame.a2 !== target.a2) return 0;
    const omSpan = target.omMax - target.omMin;
    const thSpan = target.thMax - target.thMin;
    const omOverlap = Math.min(frame.omMax, target.omMax) - Math.max(frame.omMin, target.omMin);
    const thOverlap = Math.min(frame.thMax, target.thMax) - Math.max(frame.thMin, target.thMin);
    const coverage = Math.max(0, omOverlap / omSpan) * Math.max(0, thOverlap / thSpan);
    if (coverage < minCoverage) return 0;
    const omDetail = frame.width * omSpan / ((frame.omMax - frame.omMin) * target.width);
    const thDetail = frame.height * thSpan / ((frame.thMax - frame.thMin) * target.height);
    return coverage * Math.min(1, omDetail, thDetail);
  }

  private presentBootstrap(wasm: CircleWasmBridge, { key, params }: RenderTarget): void {
    const preview = {
      ...params,
      width: clamp(Math.round(this.cssW), 64, 320),
      height: clamp(Math.round(this.cssH), 64, 180),
      nTrans: 300,
      nPlot: 240,
    };
    wasm.computeTapestry(preview);
    this.showFrame(key, { ...preview, rgba: wasm.copyTapestryRgba() });
  }

  private completeFrame(key: string, frame: PresentedFrame): void {
    this.activeJob = null;
    this.refiningOnMain = false;
    this.refineProgress = 1;
    if (frame !== this.referenceFrame) {
      this.frameCache.delete(key);
      this.frameCache.set(key, frame);
      if (this.frameCache.size > FRAME_CACHE_SIZE) {
        const oldest = this.frameCache.keys().next();
        if (!oldest.done) this.frameCache.delete(oldest.value);
      }
    }
    this.showFrame(key, frame);
  }

  /** Keep rendering on browsers where dedicated workers are unavailable. */
  tickRefinement(wasm: CircleWasmBridge): boolean {
    if (wasm.isDisposed && this.activeJob) {
      this.workers?.cancel();
      this.activeJob = null;
      this.refiningOnMain = false;
    }
    const job = this.activeJob;
    if (!job || !this.refiningOnMain || this.destroyed) return false;

    const remaining = wasm.stepTapestry(FALLBACK_COLS_PER_TICK);
    this.refineProgress = 1 - remaining / job.params.width;
    if (remaining === 0) {
      this.completeFrame(job.key, { ...job.params, rgba: wasm.copyTapestryRgba() });
      const latest = this.latestMotion;
      if (latest?.mode === "slider" && latest.target.key !== job.key && !this.presentCached(latest.target)) {
        this.startExact(wasm, latest.target);
      }
    }
    return true;
  }

  isRefining(): boolean {
    return this.activeJob !== null;
  }

  getRefinementProgress(): number {
    return this.isRefining() ? clamp(this.refineProgress, 0, 1) : 1;
  }

  setCompareImage(img: HTMLImageElement | null): void {
    if (this.compareImage === img) return;
    this.referenceLayer?.element.remove();
    this.referenceLayer = null;
    this.compareImage = img;
  }

  getCssSize(): { width: number; height: number } {
    return { width: this.cssW, height: this.cssH };
  }

  screenToCoords(
    lx: number,
    ly: number,
    view: TapestryView,
  ): { omega: number; theta: number } {
    const w = Math.max(1, this.cssW);
    const h = Math.max(1, this.cssH);
    const u = lx / w;
    const v = ly / h;
    const omega =
      u === 0
        ? view.omMin
        : u === 1
          ? view.omMax
          : view.omMin + u * (view.omMax - view.omMin);
    const theta =
      v === 0
        ? view.thMax
        : v === 1
          ? view.thMin
          : view.thMax - v * (view.thMax - view.thMin);
    return { omega, theta };
  }

  /** Only trace a raster in the same coordinate system as the active view. */
  snapshot(view: TapestryView): ImageData | null {
    const f = this.lastPresentedFrame;
    if (!f || f.omMin !== view.omMin || f.omMax !== view.omMax ||
        f.thMin !== view.thMin || f.thMax !== view.thMax) return null;
    return new ImageData(f.rgba, f.width, f.height);
  }

  coordsToScreen(
    omega: number,
    theta: number,
    view: TapestryView,
  ): { lx: number; ly: number } {
    return {
      lx: this.omegaToX(omega, view),
      ly: this.thetaToY(theta, view),
    };
  }

  zoomViewAround(
    view: TapestryView,
    lx: number,
    ly: number,
    spanScale: number,
    minOmSpan: number,
    minThSpan: number,
    destination?: { lx: number; ly: number },
  ): TapestryView {
    const w = Math.max(1, this.cssW);
    const h = Math.max(1, this.cssH);
    const fx = clamp(lx / w, 0, 1);
    const fy = clamp(ly / h, 0, 1);
    const anchor = this.screenToCoords(fx * w, fy * h, view);
    const toX = destination ? clamp(destination.lx / w, 0, 1) : fx;
    const toY = destination ? clamp(destination.ly / h, 0, 1) : fy;

    const omSpan = Math.max(1e-12, view.omMax - view.omMin);
    const thSpan = Math.max(1e-12, view.thMax - view.thMin);

    const newOmSpan = clamp(omSpan * spanScale, Math.max(1e-12, minOmSpan), 1.0);
    const newThSpan = clamp(thSpan * spanScale, Math.max(1e-12, minThSpan), 1.0);

    let newOmMin = anchor.omega - toX * newOmSpan;
    let newOmMax = newOmMin + newOmSpan;
    if (newOmMin < 0) {
      newOmMin = 0;
      newOmMax = newOmSpan;
    } else if (newOmMax > 1) {
      newOmMax = 1;
      newOmMin = 1 - newOmSpan;
    }

    let newThMax = anchor.theta + toY * newThSpan;
    let newThMin = newThMax - newThSpan;
    if (newThMin < 0) {
      newThMin = 0;
      newThMax = newThSpan;
    } else if (newThMax > 1) {
      newThMax = 1;
      newThMin = 1 - newThSpan;
    }

    return {
      omMin: clamp(newOmMin, 0, 1),
      omMax: clamp(newOmMax, 0, 1),
      thMin: clamp(newThMin, 0, 1),
      thMax: clamp(newThMax, 0, 1),
    };
  }

  private omegaToX(omega: number, view: TapestryView): number {
    const span = view.omMax - view.omMin;
    if (Math.abs(span) < 1e-15) {
      return 0;
    }
    return ((omega - view.omMin) / span) * this.cssW;
  }

  private thetaToY(theta: number, view: TapestryView): number {
    const span = view.thMax - view.thMin;
    if (Math.abs(span) < 1e-15) {
      return 0;
    }
    return ((view.thMax - theta) / span) * this.cssH;
  }

  private setViewTransform(frame: TapestryView, view: TapestryView): void {
    const omegaSpan = frame.omMax - frame.omMin;
    const thetaSpan = frame.thMax - frame.thMin;
    this.viewTransform.set([
      (view.omMin - frame.omMin) / omegaSpan,
      (frame.thMax - view.thMax) / thetaSpan,
      (view.omMax - view.omMin) / omegaSpan,
      (view.thMax - view.thMin) / thetaSpan,
    ]);
  }

  private showFrame(key: string, frame: PresentedFrame, view: TapestryView = frame): void {
    this.displayedViewKey = key;
    this.lastPresentedFrame = frame;
    this.setViewTransform(frame, view);
    this.presentStoredFrame();
  }

  private presentStoredFrame(): void {
    const frame = this.lastPresentedFrame;
    if (!frame) {
      this.fillEmptyObsidian();
      return;
    }
    if (this.backend === "webgpu" && this.gpuDevice && this.gpuCtx && this.gpuPipeline) {
      this.presentWebGpu(frame);
      return;
    }
    this.presentCanvas2d(frame);
  }

  private fillEmptyObsidian(): void {
    if (this.canvas2dCtx && this.gpuCanvas.width > 0 && this.gpuCanvas.height > 0) {
      this.canvas2dCtx.fillStyle = OBSIDIAN_BG;
      this.canvas2dCtx.fillRect(0, 0, this.gpuCanvas.width, this.gpuCanvas.height);
    }
  }

  private presentWebGpu(frame: PresentedFrame): void {
    const device = this.gpuDevice;
    const ctx = this.gpuCtx;
    const pipeline = this.gpuPipeline;
    const sampler = this.gpuSampler;
    const viewBuffer = this.gpuViewBuffer;
    if (
      !device ||
      !ctx ||
      !pipeline ||
      !sampler ||
      !viewBuffer ||
      this.gpuCanvas.width <= 0 ||
      this.gpuCanvas.height <= 0
    ) {
      return;
    }

    try {
      if (
        !this.gpuTexture ||
        !this.gpuBindGroup ||
        this.gpuTexW !== frame.width ||
        this.gpuTexH !== frame.height
      ) {
        const nextTex = device.createTexture({
          label: "tapestry-rgba-tex",
          size: { width: frame.width, height: frame.height, depthOrArrayLayers: 1 },
          format: "rgba8unorm",
          usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
        });
        const nextBindGroup = device.createBindGroup({
          label: "tapestry-bind-group",
          layout: pipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: sampler },
            { binding: 1, resource: nextTex.createView() },
            { binding: 2, resource: { buffer: viewBuffer } },
          ],
        });
        const oldTex = this.gpuTexture;
        this.gpuTexture = nextTex;
        this.gpuBindGroup = nextBindGroup;
        this.gpuTexW = frame.width;
        this.gpuTexH = frame.height;
        this.uploadedGpuFrame = null;
        oldTex?.destroy();
      }

      if (this.uploadedGpuFrame !== frame) {
        device.queue.writeTexture(
          { texture: this.gpuTexture },
          frame.rgba,
          { bytesPerRow: frame.width * 4, rowsPerImage: frame.height },
          { width: frame.width, height: frame.height, depthOrArrayLayers: 1 },
        );
        this.uploadedGpuFrame = frame;
      }
      device.queue.writeBuffer(viewBuffer, 0, this.viewTransform);

      const encoder = device.createCommandEncoder({ label: "tapestry-present-enc" });
      const pass = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: ctx.getCurrentTexture().createView(),
            clearValue: { r: 17 / 255, g: 16 / 255, b: 14 / 255, a: 1 },
            loadOp: "clear",
            storeOp: "store",
          },
        ],
      });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, this.gpuBindGroup);
      pass.draw(3, 1, 0, 0);
      pass.end();

      device.queue.submit([encoder.finish()]);
    } catch {
      // Transient swapchain/context errors are handled cleanly on the next resize or lost event.
    }
  }

  private presentCanvas2d(frame: PresentedFrame): void {
    if (!this.ensureOffscreenBuffer(frame.width, frame.height) || !this.offscreenCtx) return;
    if (this.uploadedCanvasFrame !== frame) {
      this.offscreenCtx.putImageData(new ImageData(frame.rgba, frame.width, frame.height), 0, 0);
      this.uploadedCanvasFrame = frame;
    }

    if (this.canvas2dCtx) {
      this.drawCanvasFrame(this.canvas2dCtx, this.gpuCanvas.width, this.gpuCanvas.height);
    }
  }

  private drawCanvasFrame(ctx: CanvasRenderingContext2D, width: number, height: number): void {
    const image = this.offscreenCanvas;
    if (!image) return;

    const [x, y, sx, sy] = this.viewTransform;
    const left = Math.max(0, x);
    const top = Math.max(0, y);
    const right = Math.min(1, x + sx);
    const bottom = Math.min(1, y + sy);
    if (left !== x || top !== y || right !== x + sx || bottom !== y + sy) {
      ctx.fillStyle = OBSIDIAN_BG;
      ctx.fillRect(0, 0, width, height);
    }
    if (right <= left || bottom <= top) return;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(
      image,
      left * image.width, top * image.height,
      (right - left) * image.width, (bottom - top) * image.height,
      (left - x) * width / sx, (top - y) * height / sy,
      (right - left) * width / sx, (bottom - top) * height / sy,
    );
  }

  private measurePillTextWidth(label: string): number {
    if (this.overlayCtx) {
      this.overlayCtx.save();
      this.overlayCtx.font =
        '600 11px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
      const w = this.overlayCtx.measureText(label).width;
      this.overlayCtx.restore();
      return w;
    }
    return label.length * 6.3;
  }

  private getLandmarkLayouts(opts: TapestryOverlayOptions): readonly LandmarkLayoutItem[] {
    if (!opts.showLandmarks || opts.landmarks.length === 0) {
      return NO_LANDMARK_LAYOUTS;
    }
    const w = this.cssW;
    const h = this.cssH;
    const { omMin, omMax } = opts.view;
    const cached = this.landmarkLayoutCache;
    if (
      cached?.landmarks === opts.landmarks &&
      cached.width === w && cached.height === h &&
      cached.omMin === omMin && cached.omMax === omMax
    ) {
      return cached.items;
    }

    const visible = opts.landmarks
      .filter((lm) => lm.omega >= omMin && lm.omega <= omMax)
      .map((lm) => ({
        lm,
        anchorX: this.omegaToX(lm.omega, opts.view),
      }))
      .sort((a, b) => a.anchorX - b.anchorX);

    const baseY = h < 300 ? 38 : 48;
    const pillH = 22;
    const rowGap = 26;
    const edgePad = 8;
    const minGap = 6;
    const allowSecondRow = h >= 220;

    let row0Right = -Infinity;
    let row1Right = -Infinity;
    const items: LandmarkLayoutItem[] = [];

    for (const entry of visible) {
      const textW = this.measurePillTextWidth(entry.lm.label);
      const pillW = Math.min(w - edgePad * 2, Math.ceil(textW + 22));
      const clampedX = clamp(
        entry.anchorX - pillW * 0.5,
        edgePad,
        Math.max(edgePad, w - pillW - edgePad),
      );

      if (clampedX >= row0Right + minGap) {
        row0Right = clampedX + pillW;
        items.push({
          id: entry.lm.id,
          label: entry.lm.label,
          omega: entry.lm.omega,
          anchorX: entry.anchorX,
          mode: "pill",
          x: clampedX,
          y: baseY,
          w: pillW,
          h: pillH,
        });
      } else if (allowSecondRow && clampedX >= row1Right + minGap) {
        row1Right = clampedX + pillW;
        items.push({
          id: entry.lm.id,
          label: entry.lm.label,
          omega: entry.lm.omega,
          anchorX: entry.anchorX,
          mode: "pill",
          x: clampedX,
          y: baseY + rowGap,
          w: pillW,
          h: pillH,
        });
      } else {
        // Place compact fallback dot cleanly beneath occupied pill rows so it never paints over text.
        const dotSize = 14;
        const dotX = clamp(entry.anchorX - dotSize * 0.5, edgePad, w - dotSize - edgePad);
        const dotY = allowSecondRow ? baseY + rowGap * 2 + 2 : baseY + rowGap + 2;
        items.push({
          id: entry.lm.id,
          label: entry.lm.label,
          omega: entry.lm.omega,
          anchorX: entry.anchorX,
          mode: "dot",
          x: dotX,
          y: dotY,
          w: dotSize,
          h: dotSize,
        });
      }
    }

    this.landmarkLayoutCache = { landmarks: opts.landmarks, width: w, height: h, omMin, omMax, items };
    return items;
  }

  hitTestLandmark(
    lx: number,
    ly: number,
    opts: TapestryOverlayOptions,
  ): string | null {
    const items = this.getLandmarkLayouts(opts);
    if (items.length === 0) {
      return null;
    }

    const hitPad = 4;
    let bestId: string | null = null;
    let bestDist = Infinity;

    for (const item of items) {
      if (item.mode === "pill") {
        if (
          lx >= item.x - hitPad &&
          lx <= item.x + item.w + hitPad &&
          ly >= item.y - hitPad &&
          ly <= item.y + item.h + hitPad
        ) {
          const cx = item.x + item.w * 0.5;
          const cy = item.y + item.h * 0.5;
          const dist = Math.hypot(lx - cx, ly - cy);
          if (dist < bestDist) {
            bestDist = dist;
            bestId = item.id;
          }
        }
      } else {
        const cx = item.x + item.w * 0.5;
        const cy = item.y + item.h * 0.5;
        const dist = Math.hypot(lx - cx, ly - cy);
        if (dist <= 13 && dist < bestDist) {
          bestDist = dist;
          bestId = item.id;
        }
      }
    }

    return bestId;
  }

  drawOverlay(opts: TapestryOverlayOptions): void {
    const ctx = this.overlayCtx;
    if (!ctx) {
      return;
    }

    const w = this.cssW;
    const h = this.cssH;
    const dpr = this.dpr;
    const scaleX = this.overlayCanvas.width > 0 ? this.overlayCanvas.width / w : dpr;
    const scaleY = this.overlayCanvas.height > 0 ? this.overlayCanvas.height / h : dpr;

    ctx.save();
    ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // Resilient fallback if WebGPU context was lost permanently after binding gpuCanvas.
    if (this.fallbackToOverlayCanvas && this.lastPresentedFrame) {
      this.drawCanvasFrame(ctx, w, h);
    }

    // 1. Reference Split-Compare Curtain
    const referenceComposited = this.updateReferenceLayer(opts);
    if (opts.compareSplit !== null) {
      this.drawCompareCurtain(ctx, opts, w, h, referenceComposited);
    }

    // 2. Subtle Hover Ghost Hairline
    if (opts.hoverOmega !== null) {
      this.drawHoverHairline(ctx, opts, w, h);
    }

    // 3. Active Probe Hairline & Glowing Orbit Dots
    if (!opts.building) this.drawProbeHairline(ctx, opts, w, h);

    // 4. Clickable Landmark Pins
    if (opts.showLandmarks && opts.landmarks.length > 0) {
      this.drawLandmarks(ctx, opts, w);
    }

    // 5. Conceptual / Math Lens Axis Labels
    this.drawAxes(ctx, opts, w, h);

    // 6. Subtle 2px Bottom Ultra-HD Refinement Progress Glow
    if (this.isRefining() && this.refineProgress < 1) {
      this.drawRefinementGlow(ctx, w, h);
    }

    ctx.restore();
  }

  private updateReferenceLayer(opts: TapestryOverlayOptions): boolean {
    let layer = this.referenceLayer;
    if (opts.compareSplit === null || this.fallbackToOverlayCanvas) {
      if (layer && !layer.element.hidden) layer.element.hidden = true;
      return false;
    }

    const image = this.compareImage;
    const parent = this.overlayCanvas.parentElement;
    const split = clamp(opts.compareSplit, 0, 1);
    if (
      !(split * this.cssW > 0.5) ||
      !image?.complete || !image.naturalWidth || !image.naturalHeight ||
      !parent || parent !== this.gpuCanvas.parentElement
    ) {
      if (layer && !layer.element.hidden) layer.element.hidden = true;
      return false;
    }

    if (!layer) {
      if (!globalThis.CSS?.supports("clip-path", "inset(0 50% 0 0)")) return false;
      const element = this.overlayCanvas.ownerDocument.createElement("div");
      element.className = "stage-reference-layer";
      element.setAttribute("aria-hidden", "true");
      image.alt = "";
      image.draggable = false;
      element.append(image);
      parent.insertBefore(element, this.overlayCanvas);
      layer = { element, view: null, split: null };
      this.referenceLayer = layer;
    }

    const { omMin, omMax, thMin, thMax } = opts.view;
    const view = layer.view;
    if (view?.omMin !== omMin || view.omMax !== omMax || view.thMin !== thMin || view.thMax !== thMax) {
      const omSpan = omMax - omMin;
      const thSpan = thMax - thMin;
      const x = (REF_OM_MIN - omMin) / omSpan;
      const y = (thMax - REF_TH_MAX) / thSpan;
      const width = (REF_OM_MAX - REF_OM_MIN) / omSpan;
      const height = (REF_TH_MAX - REF_TH_MIN) / thSpan;
      image.style.transform = `translate(${x * 100}%, ${y * 100}%) scale(${width}, ${height})`;
      layer.view = { omMin, omMax, thMin, thMax };
    }
    if (layer.split !== split) {
      layer.element.style.clipPath = `inset(0 ${(1 - split) * 100}% 0 0)`;
      layer.split = split;
    }
    if (layer.element.hidden) layer.element.hidden = false;
    return true;
  }

  private drawCompareCurtain(
    ctx: CanvasRenderingContext2D,
    opts: TapestryOverlayOptions,
    w: number,
    h: number,
    referenceComposited: boolean,
  ): void {
    const splitFrac = clamp(opts.compareSplit ?? 0.5, 0, 1);
    const splitX = splitFrac * w;

    // Keep the clipped Canvas2D path for surfaces that cannot use a separate reference layer.
    if (
      !referenceComposited &&
      this.compareImage &&
      this.compareImage.complete &&
      this.compareImage.naturalWidth > 0 &&
      this.compareImage.naturalHeight > 0 &&
      splitX > 0.5
    ) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, splitX, h);
      ctx.clip();

      ctx.fillStyle = OBSIDIAN_BG;
      ctx.fillRect(0, 0, splitX, h);

      const refX = this.omegaToX(REF_OM_MIN, opts.view);
      const refRight = this.omegaToX(REF_OM_MAX, opts.view);
      const refY = this.thetaToY(REF_TH_MAX, opts.view);
      const refBottom = this.thetaToY(REF_TH_MIN, opts.view);
      const refW = refRight - refX;
      const refH = refBottom - refY;

      if (refW > 1 && refH > 1) {
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(this.compareImage, refX, refY, refW, refH);
      }
      ctx.restore();
    }

    // Crisp vertical divider line with dark contrast casing
    ctx.save();
    ctx.strokeStyle = "rgba(17, 16, 14, 0.75)";
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(splitX, 0);
    ctx.lineTo(splitX, h);
    ctx.stroke();

    ctx.strokeStyle = "rgba(235, 230, 222, 0.9)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(splitX, 0);
    ctx.lineTo(splitX, h);
    ctx.stroke();

    // Mid-height divider grip emblem
    const midY = h * 0.5;
    ctx.fillStyle = "rgba(23, 21, 19, 0.92)";
    ctx.strokeStyle = "#e8b85b";
    ctx.lineWidth = 1.25;
    drawRoundedRectPath(ctx, splitX - 11, midY - 13, 22, 26, 11);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = "#ebe6de";
    ctx.beginPath();
    ctx.moveTo(splitX - 3, midY - 4);
    ctx.lineTo(splitX - 7, midY);
    ctx.lineTo(splitX - 3, midY + 4);
    ctx.moveTo(splitX + 3, midY - 4);
    ctx.lineTo(splitX + 7, midY);
    ctx.lineTo(splitX + 3, midY + 4);
    ctx.fill();

    // Labeled flanking pills ("Reference" | "Live Simulation") positioned safely above bottom axis
    const labelY = Math.max(46, h - 56);
    const pillH = 22;
    ctx.font = '600 11px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
    ctx.textBaseline = "middle";

    const refLabel = "Reference";
    const refPillW = Math.ceil(ctx.measureText(refLabel).width + 16);
    if (splitX >= refPillW + 14) {
      const rx = splitX - refPillW - 10;
      ctx.fillStyle = "rgba(17, 16, 14, 0.86)";
      ctx.strokeStyle = "rgba(235, 230, 222, 0.35)";
      ctx.lineWidth = 1;
      drawRoundedRectPath(ctx, rx, labelY, refPillW, pillH, 6);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#ebe6de";
      ctx.textAlign = "center";
      ctx.fillText(refLabel, rx + refPillW * 0.5, labelY + pillH * 0.5 + 0.5);
    }

    const liveLabel = "Live Simulation";
    const livePillW = Math.ceil(ctx.measureText(liveLabel).width + 16);
    if (w - splitX >= livePillW + 14) {
      const lx = splitX + 10;
      ctx.fillStyle = "rgba(17, 16, 14, 0.86)";
      ctx.strokeStyle = "rgba(232, 184, 91, 0.55)";
      ctx.lineWidth = 1;
      drawRoundedRectPath(ctx, lx, labelY, livePillW, pillH, 6);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#e8b85b";
      ctx.textAlign = "center";
      ctx.fillText(liveLabel, lx + livePillW * 0.5, labelY + pillH * 0.5 + 0.5);
    }

    ctx.restore();
  }

  private drawHoverHairline(
    ctx: CanvasRenderingContext2D,
    opts: TapestryOverlayOptions,
    w: number,
    h: number,
  ): void {
    const hoverOm = opts.hoverOmega;
    if (hoverOm === null) {
      return;
    }
    const omSpan = Math.max(1e-9, opts.view.omMax - opts.view.omMin);
    if (Math.abs(hoverOm - opts.probeOmega) < omSpan * 0.0025) {
      return;
    }
    const hx = this.omegaToX(hoverOm, opts.view);
    if (hx < -2 || hx > w + 2) {
      return;
    }

    ctx.save();
    ctx.strokeStyle = "rgba(235, 230, 222, 0.34)";
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 5]);
    ctx.beginPath();
    ctx.moveTo(hx, 0);
    ctx.lineTo(hx, h - 24);
    ctx.stroke();
    ctx.setLineDash([]);

    if (opts.mathLens) {
      const text = `Ω ${formatAxisNumber(hoverOm, omSpan)}`;
      ctx.font = '600 10.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      const tw = Math.ceil(ctx.measureText(text).width + 12);
      const bx = clamp(hx - tw * 0.5, 8, Math.max(8, w - tw - 8));
      const by = h - 44;
      ctx.fillStyle = "rgba(17, 16, 14, 0.84)";
      ctx.strokeStyle = "rgba(235, 230, 222, 0.3)";
      ctx.lineWidth = 1;
      drawRoundedRectPath(ctx, bx, by, tw, 18, 4);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#ebe6de";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(text, bx + tw * 0.5, by + 9.5);
    }

    ctx.restore();
  }

  private drawProbeHairline(
    ctx: CanvasRenderingContext2D,
    opts: TapestryOverlayOptions,
    w: number,
    h: number,
  ): void {
    const px = this.omegaToX(opts.probeOmega, opts.view);
    if (px < -6 || px > w + 6) {
      return;
    }

    const palette = TONE_PALETTES[opts.probeTone] ?? TONE_PALETTES.gold;
    const pulse = 0.88 + 0.12 * Math.sin(opts.pulsePhase * Math.PI * 2);

    ctx.save();

    // Soft golden ambient halo around probe column
    ctx.strokeStyle = opts.isLockedPin
      ? "rgba(232, 184, 91, 0.18)"
      : "rgba(232, 184, 91, 0.11)";
    ctx.lineWidth = opts.isLockedPin ? 6 : 4;
    ctx.beginPath();
    ctx.moveTo(px, 0);
    ctx.lineTo(px, h - 22);
    ctx.stroke();

    // Crisp vertical golden probe hairline
    ctx.strokeStyle = opts.isLockedPin
      ? "rgba(232, 184, 91, 0.88)"
      : "rgba(232, 184, 91, 0.62)";
    ctx.lineWidth = opts.isLockedPin ? 1.5 : 1.15;
    if (!opts.isLockedPin) {
      ctx.setLineDash([6, 4]);
    }
    ctx.beginPath();
    ctx.moveTo(px, 0);
    ctx.lineTo(px, h - 22);
    ctx.stroke();
    ctx.setLineDash([]);

    // Top pinhead diamond indicator
    const capY = 9;
    ctx.fillStyle = opts.isLockedPin ? "#e8b85b" : "rgba(232, 184, 91, 0.72)";
    ctx.strokeStyle = "#11100e";
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(px, capY - 5);
    ctx.lineTo(px + 5, capY);
    ctx.lineTo(px, capY + 5);
    ctx.lineTo(px - 5, capY);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Glowing settled orbit phase dots along the probe hairline
    const orbit = opts.probeOrbitPoints;
    if (orbit.length > 0) {
      const { thMin, thMax } = opts.view;
      // Deduplicate closely stacked pixel positions so periodic attractors stay crisp
      const ys: number[] = [];
      const seenBuckets = new Set<number>();
      for (let i = 0; i < orbit.length; i++) {
        const th = orbit[i]!;
        if (!Number.isFinite(th) || th < thMin || th > thMax) {
          continue;
        }
        const y = this.thetaToY(th, opts.view);
        const bucket = Math.round(y / 2);
        if (!seenBuckets.has(bucket)) {
          seenBuckets.add(bucket);
          ys.push(y);
        }
      }

      const isSparse = ys.length <= 16;
      const haloR = (isSparse ? 6.2 : 3.8) * pulse;
      const dotR = isSparse ? 2.8 : 1.7;
      const coreR = isSparse ? 1.3 : 0.85;

      for (const y of ys) {
        ctx.fillStyle = palette.glow;
        ctx.beginPath();
        ctx.arc(px, y, haloR, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = palette.stroke;
        ctx.beginPath();
        ctx.arc(px, y, dotR, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = palette.core;
        ctx.beginPath();
        ctx.arc(px, y, coreR, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.restore();
  }

  private drawLandmarks(
    ctx: CanvasRenderingContext2D,
    opts: TapestryOverlayOptions,
    w: number,
  ): void {
    const items = this.getLandmarkLayouts(opts);
    if (items.length === 0) {
      return;
    }

    const omSpan = Math.max(1e-9, opts.view.omMax - opts.view.omMin);
    const activeThresh = Math.min(0.01, omSpan * 0.02);

    ctx.save();
    ctx.font = '600 11px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
    ctx.textBaseline = "middle";

    for (const item of items) {
      const isActive = Math.abs(item.omega - opts.probeOmega) <= activeThresh;
      const stemTopY = item.y + item.h;
      const stemBotY = stemTopY + 12;

      // Subtle guide stem anchored to the exact landmark omega column
      ctx.strokeStyle = isActive
        ? "rgba(232, 184, 91, 0.75)"
        : "rgba(235, 230, 222, 0.28)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(item.anchorX, stemTopY);
      ctx.lineTo(item.anchorX, stemBotY);
      ctx.stroke();

      // Tiny anchor bead
      ctx.fillStyle = isActive ? "#e8b85b" : "rgba(235, 230, 222, 0.65)";
      ctx.beginPath();
      ctx.arc(item.anchorX, stemBotY, 2.2, 0, Math.PI * 2);
      ctx.fill();

      if (item.mode === "pill") {
        // Connect clamped pill center to exact anchorX if clamped near edge
        const pillCx = clamp(item.anchorX, item.x + 8, item.x + item.w - 8);
        if (Math.abs(pillCx - item.anchorX) > 2 && item.anchorX >= 0 && item.anchorX <= w) {
          ctx.beginPath();
          ctx.moveTo(pillCx, stemTopY);
          ctx.lineTo(item.anchorX, stemTopY + 5);
          ctx.stroke();
        }

        ctx.fillStyle = isActive
          ? "rgba(38, 31, 20, 0.92)"
          : "rgba(23, 21, 19, 0.84)";
        ctx.strokeStyle = isActive
          ? "rgba(232, 184, 91, 0.85)"
          : "rgba(235, 230, 222, 0.24)";
        ctx.lineWidth = 1;
        drawRoundedRectPath(ctx, item.x, item.y, item.w, item.h, 11);
        ctx.fill();
        ctx.stroke();

        // Status dot inside pill
        ctx.fillStyle = isActive ? "#e8b85b" : "#ebe6de";
        ctx.beginPath();
        ctx.arc(item.x + 9, item.y + item.h * 0.5, 2.4, 0, Math.PI * 2);
        ctx.fill();

        // Crisp label text
        ctx.fillStyle = isActive ? "#f5d792" : "#ebe6de";
        ctx.textAlign = "left";
        ctx.fillText(item.label, item.x + 15, item.y + item.h * 0.5 + 0.5);
      } else {
        const cx = item.x + item.w * 0.5;
        const cy = item.y + item.h * 0.5;
        ctx.fillStyle = isActive ? "rgba(38, 31, 20, 0.94)" : "rgba(23, 21, 19, 0.88)";
        ctx.strokeStyle = isActive ? "#e8b85b" : "rgba(235, 230, 222, 0.55)";
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.arc(cx, cy, 5.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = isActive ? "#e8b85b" : "#ebe6de";
        ctx.beginPath();
        ctx.arc(cx, cy, 2, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.restore();
  }

  private drawAxes(
    ctx: CanvasRenderingContext2D,
    opts: TapestryOverlayOptions,
    w: number,
    h: number,
  ): void {
    ctx.save();

    // Subtle dark gradient scrim at bottom so axis labels keep >= 4.5:1 contrast over bright bands
    const scrimH = 28;
    const grad = ctx.createLinearGradient(0, h - scrimH, 0, h);
    grad.addColorStop(0, "rgba(17, 16, 14, 0)");
    grad.addColorStop(1, "rgba(17, 16, 14, 0.82)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, h - scrimH, w, scrimH);

    if (!opts.mathLens) {
      // Conceptual everyday labels only — zero Greek symbols or raw floats
      ctx.font =
        '600 11.5px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
      ctx.fillStyle = "rgba(235, 230, 222, 0.86)";
      ctx.textAlign = "center";
      ctx.textBaseline = "bottom";
      const bottomLabel =
        w >= 330 ? "Slower  ←  Natural Pace  →  Faster" : "← Natural Pace →";
      ctx.fillText(bottomLabel, w * 0.5, h - 6);

      if (h >= 190 && w >= 280) {
        ctx.save();
        ctx.translate(14, h * 0.5);
        ctx.rotate(-Math.PI * 0.5);
        ctx.font =
          '600 11px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
        ctx.fillStyle = "rgba(235, 230, 222, 0.72)";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("Cycle Position", 0, 0);
        ctx.restore();
      }
    } else {
      // Math Lens active: exact numeric Ω & θ ticks that never clip off edges
      const omSpan = opts.view.omMax - opts.view.omMin;
      const thSpan = opts.view.thMax - opts.view.thMin;
      const targetXCount = w < 420 ? 3 : w < 720 ? 5 : 7;
      const omTicks = computeNiceTicks(opts.view.omMin, opts.view.omMax, targetXCount);

      ctx.font = '600 11px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textBaseline = "bottom";
      ctx.textAlign = "center";

      let lastLabelRight = 24;
      const rightReserve = 28;
      for (const om of omTicks) {
        const tx = this.omegaToX(om, opts.view);
        const txt = formatAxisNumber(om, omSpan);
        const tw = ctx.measureText(txt).width;
        const leftEdge = tx - tw * 0.5;
        const rightEdge = tx + tw * 0.5;
        if (leftEdge < lastLabelRight + 8 || rightEdge > w - rightReserve) {
          continue;
        }
        ctx.strokeStyle = "rgba(235, 230, 222, 0.45)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(tx, h - 22);
        ctx.lineTo(tx, h - 17);
        ctx.stroke();

        ctx.fillStyle = "rgba(235, 230, 222, 0.88)";
        ctx.fillText(txt, tx, h - 4);
        lastLabelRight = rightEdge;
      }

      // Bottom-right Ω badge
      ctx.fillStyle = "#e8b85b";
      ctx.textAlign = "right";
      ctx.fillText("Ω", w - 8, h - 4);

      // Left vertical θ ticks inside safe middle band
      if (h >= 160) {
        const targetYCount = h < 280 ? 3 : 5;
        const thTicks = computeNiceTicks(opts.view.thMin, opts.view.thMax, targetYCount);
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";

        const topSafe = 54;
        const botSafe = h - 34;
        for (const th of thTicks) {
          const ty = this.thetaToY(th, opts.view);
          if (ty < topSafe || ty > botSafe) {
            continue;
          }
          const txt = formatAxisNumber(th, thSpan);
          const tw = ctx.measureText(txt).width;

          // Subtle dark backing pill for readability over bright ribbons
          ctx.fillStyle = "rgba(17, 16, 14, 0.72)";
          drawRoundedRectPath(ctx, 6, ty - 7.5, tw + 8, 15, 4);
          ctx.fill();

          ctx.fillStyle = "rgba(235, 230, 222, 0.88)";
          ctx.fillText(txt, 10, ty + 0.5);
        }

        // Top-left θ badge below top overlay pills
        ctx.fillStyle = "#e8b85b";
        ctx.textAlign = "left";
        ctx.fillText("θ", 10, Math.min(botSafe, topSafe - 14));
      }
    }

    ctx.restore();
  }

  private drawRefinementGlow(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
  ): void {
    const progressW = clamp(this.refineProgress, 0.02, 1) * w;
    ctx.save();
    const grad = ctx.createLinearGradient(0, 0, progressW, 0);
    grad.addColorStop(0, "rgba(232, 100, 82, 0.55)");
    grad.addColorStop(0.75, "rgba(232, 184, 91, 0.85)");
    grad.addColorStop(1, "#fff2cc");
    ctx.fillStyle = grad;
    ctx.fillRect(0, h - 2, progressW, 2);
    ctx.restore();
  }

  destroy(): void {
    this.destroyed = true;
    this.referenceAbort?.abort();
    this.referenceLayer?.element.remove();
    this.referenceLayer = null;
    this.workers?.destroy();
    this.gpuDevice?.destroy();
    this.releaseWebGpuHandles();
    this.gpuCtx = null;
    this.canvas2dCtx = null;
    this.offscreenCanvas = null;
    this.offscreenCtx = null;
    this.uploadedCanvasFrame = null;
    this.landmarkLayoutCache = null;
    this.frameCache.clear();
    this.recentPinchFrames.length = 0;
    this.referenceFrame = null;
    this.activeJob = null;
    this.latestMotion = null;
    this.lastPresentedFrame = null;
  }
}
