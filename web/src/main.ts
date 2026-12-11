import { setupExperiments } from "./experimentPanel";
import { AtlasWorkerClient, type AtlasFrame } from "./atlasWorkerClient";
import {
  BOOKMARK_ITEM_PREFIX,
  BOOKMARKS_STORAGE_KEY,
  DogfoodStore,
  decodeStateHash,
  encodeStateHash,
  sanitizeSimUrlState,
  type DogfoodBookmark,
  type SimUniverseId,
  type SimUrlState,
} from "./dogfoodStore";
import {
  FIELD_GUIDE_STORAGE_KEY,
  FieldGuide,
  type FieldGuideGoalId,
  type FieldGuideState,
} from "./fieldGuide";
import {
  SurfaceGestureController,
  type DragMoveInfo,
  type WheelGestureInfo,
} from "./gestureController";
import {
  A2_DIGITS,
  A2_STEP,
  K_DIGITS,
  K_STEP,
  TAPESTRY_LANDMARKS,
  UNIVERSE_PRESETS,
  criticalPullForTilt,
  describeMathLens,
  describePaceZone,
  describeProbe,
  describePullStage,
  formatFixed,
  formatSigned,
  getTapestryLandmark,
  getUniversePreset,
  type AccentTone,
  type CropMode,
  type UniversePreset,
} from "./ontology";
import { BeatClockPanel } from "./panels/beatClockPanel";
import { FoldingCurvePanel } from "./panels/foldingCurvePanel";
import { UniverseAtlasPanel } from "./panels/universeAtlasPanel";
import { createAtlasScrubber, REFERENCE_ATLAS } from "./referenceAtlas";
import { isReferenceTapestry } from "./referenceTapestry";
import {
  TapestryRenderer,
  type TapestryMotion,
  type TapestryOverlayOptions,
  type TapestryView,
} from "./tapestryRenderer";
import { TapestryWorkerPool } from "./tapestryWorkerPool";
import {
  CircleWasmBridge,
  type ProbeTelemetry,
  type TwinSnapshot,
} from "./wasmBridge";

const REF_PRESET: UniversePreset = UNIVERSE_PRESETS[0]!;
const REF_OM_MIN = REF_PRESET.omMin;
const REF_OM_MAX = REF_PRESET.omMax;
const REF_OM_SPAN = REF_OM_MAX - REF_OM_MIN;

const { height: ATLAS_HEIGHT, kMin: ATLAS_K_MIN, kMax: ATLAS_K_MAX } = REFERENCE_ATLAS;
const ATLAS_FALLBACK_ROWS_PER_FRAME = 2;

const MAX_ZOOM = 2000;
const TWIN_EPS0 = 1e-4;
const BEAT_STEP_INTERVAL_SEC = 0.145;
const PREVIEW_SETTLE_MS = 48;
const HASH_SYNC_DEBOUNCE_MS = 180;

const DOUBLE_CLICK_RESTORE_WINDOW_MS = 450;

interface CompareSnapshot {
  k: number;
  a2: number;
  view: TapestryView;
  universeId: SimUniverseId;
  cropMode: CropMode;
}

interface TapPinSnapshot {
  omega: number;
  wasLocked: boolean;
  clientX: number;
  clientY: number;
  timestampMs: number;
}

const OVERLAY_LANDMARKS: readonly { id: string; label: string; omega: number }[] =
  TAPESTRY_LANDMARKS.map((lm) => ({
    id: lm.id,
    label: lm.shortLabel,
    omega: lm.omega,
  }));

interface AppState {
  universeId: SimUniverseId;
  k: number;
  a2: number;
  view: TapestryView;
  probeOmega: number;
  hoverOmega: number | null;
  isLockedPin: boolean;
  cropMode: CropMode;
  mathLens: boolean;
  compareSplit: number | null;
  isPaused: boolean;
  activeDrawer: "guide" | "notes" | null;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function requireEl<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`Missing required DOM element: #${id}`);
  }
  return el as T;
}

function matchPresetId(k: number, a2: number): SimUniverseId {
  for (const preset of UNIVERSE_PRESETS) {
    // Within half a slider step, so only the preset's own slider position matches.
    if (Math.abs(k - preset.k) < K_STEP / 2 && Math.abs(a2 - preset.a2) < A2_STEP / 2) {
      return preset.id;
    }
  }
  return "custom";
}

function isNearReferenceUniverse(k: number, a2: number): boolean {
  return Math.abs(k - REF_PRESET.k) <= 0.18 && Math.abs(a2 - REF_PRESET.a2) <= 0.08;
}

function describeTiltBadge(a2: number): { label: string; tone: AccentTone } {
  if (Math.abs(a2) < 0.015) {
    return { label: "Symmetric Pulse", tone: "ivory" };
  }
  return a2 > 0
    ? { label: "Forward-Leaning Pulse", tone: "amber" }
    : { label: "Backward-Leaning Pulse", tone: "cyan" };
}

function formatZoom(zoom: number): string {
  if (!Number.isFinite(zoom) || zoom <= 1.04) {
    return "1.0×";
  }
  if (zoom < 10) {
    return `${zoom.toFixed(1)}×`;
  }
  return `${Math.round(zoom)}×`;
}

let timestampFormat: Intl.DateTimeFormat | undefined;

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  timestampFormat ??= new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
  return timestampFormat.format(date);
}

function buildInitialState(hash: string): AppState {
  const decoded = decodeStateHash(hash);
  let base: UniversePreset = REF_PRESET;

  if (decoded?.universeId && decoded.universeId !== "custom") {
    base = getUniversePreset(decoded.universeId) ?? REF_PRESET;
  }

  const inferredCrop: CropMode =
    decoded?.cropMode ??
    (decoded && (decoded.omMin !== undefined || decoded.omMax !== undefined)
      ? Math.abs((decoded.omMin ?? 0) - REF_OM_MIN) < 0.01 &&
        Math.abs((decoded.omMax ?? 1) - REF_OM_MAX) < 0.01
        ? "reference"
        : "full"
      : base.cropMode);

  const defaultOmMin = inferredCrop === "reference" ? REF_OM_MIN : 0;
  const defaultOmMax = inferredCrop === "reference" ? REF_OM_MAX : 1;

  const clean = sanitizeSimUrlState({
    universeId: decoded?.universeId ?? base.id,
    k: decoded?.k ?? base.k,
    a2: decoded?.a2 ?? base.a2,
    omMin: decoded?.omMin ?? defaultOmMin,
    omMax: decoded?.omMax ?? defaultOmMax,
    thMin: decoded?.thMin ?? base.thMin,
    thMax: decoded?.thMax ?? base.thMax,
    probeOmega: decoded?.probeOmega ?? base.probeOmega,
    cropMode: inferredCrop,
    mathLens: decoded?.mathLens ?? false,
    compareSplit: decoded?.compareSplit ?? null,
    paused: decoded?.paused ?? false,
    pinLocked: decoded?.pinLocked ?? true,
  });

  return {
    universeId: matchPresetId(clean.k, clean.a2),
    k: clean.k,
    a2: clean.a2,
    view: {
      omMin: clean.omMin,
      omMax: clean.omMax,
      thMin: clean.thMin,
      thMax: clean.thMax,
    },
    probeOmega: clean.probeOmega,
    hoverOmega: null,
    isLockedPin: typeof clean.pinLocked === "boolean" ? clean.pinLocked : true,
    cropMode: clean.cropMode ?? inferredCrop,
    mathLens: Boolean(clean.mathLens),
    compareSplit:
      typeof clean.compareSplit === "number"
        ? clamp(clean.compareSplit, 0.05, 0.95)
        : null,
    isPaused: Boolean(clean.paused),
    activeDrawer: null,
  };
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall back below when clipboard permission is unavailable.
  }

  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "true");
    area.style.position = "fixed";
    area.style.opacity = "0";
    area.style.pointerEvents = "none";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

async function boot(): Promise<void> {
  // Core DOM bindings
  const appShell = requireEl<HTMLDivElement>("app-shell");
  const tapestryStage = requireEl<HTMLDivElement>("tapestry-stage");
  const gpuCanvas = requireEl<HTMLCanvasElement>("gpu-canvas");
  const overlayCanvas = requireEl<HTMLCanvasElement>("overlay-canvas");
  const atlasCanvas = requireEl<HTMLCanvasElement>("atlas-canvas");
  const beatClockCanvas = requireEl<HTMLCanvasElement>("beat-clock-canvas");
  const foldingCurveCanvas = requireEl<HTMLCanvasElement>("folding-curve-canvas");
  const conceptCard = document.querySelector<HTMLElement>(".concept-card");

  const presetButtons = Array.from(
    document.querySelectorAll<HTMLButtonElement>(".preset-pill[data-preset-id]"),
  );
  const compactPresets = requireEl<HTMLSelectElement>("compact-presets");
  for (const btn of presetButtons) {
    compactPresets.add(new Option(btn.textContent?.trim(), btn.dataset.presetId));
  }
  const landmarkButtons = Array.from(
    document.querySelectorAll<HTMLButtonElement>(".landmark-chip[data-landmark-id]"),
  );

  const btnMathLens = requireEl<HTMLButtonElement>("btn-math-lens");
  const btnFieldGuide = requireEl<HTMLButtonElement>("btn-field-guide");
  const btnFieldNotes = requireEl<HTMLButtonElement>("btn-field-notes");
  const guideProgressBadge = requireEl<HTMLSpanElement>("guide-progress-badge");
  const notesCountBadge = requireEl<HTMLSpanElement>("notes-count-badge");
  const backendBadge = requireEl<HTMLSpanElement>("backend-badge");

  const liveStatusDot = requireEl<HTMLSpanElement>("live-status-dot");
  const liveStatusText = requireEl<HTMLSpanElement>("live-status-text");
  const btnCropMode = requireEl<HTMLButtonElement>("btn-crop-mode");
  const btnCompareRef = requireEl<HTMLButtonElement>("btn-compare-ref");
  const btnResetView = requireEl<HTMLButtonElement>("btn-reset-view");
  const btnResetUniverse = requireEl<HTMLButtonElement>("btn-reset-universe");
  const btnQuickBookmark = requireEl<HTMLButtonElement>("btn-quick-bookmark");
  const btnQuickCopyLink = requireEl<HTMLButtonElement>("btn-quick-copy-link");

  const compareBar = requireEl<HTMLDivElement>("compare-bar");
  const compareSplitInput = requireEl<HTMLInputElement>("compare-split-input");
  const compareSplitReadout = requireEl<HTMLSpanElement>("compare-split-readout");
  const toastBanner = requireEl<HTMLDivElement>("toast-banner");

  const sliderPull = requireEl<HTMLInputElement>("slider-pull");
  const sliderTilt = requireEl<HTMLInputElement>("slider-tilt");
  const pullScale = requireEl<HTMLDivElement>("pull-scale");
  const pullScaleStart = requireEl<HTMLSpanElement>("pull-scale-start");
  const pullScaleCritical = requireEl<HTMLSpanElement>("pull-scale-critical");
  const pullStageBadge = requireEl<HTMLSpanElement>("pull-stage-badge");
  const pullMathValue = requireEl<HTMLSpanElement>("pull-math-value");
  const tiltStageBadge = requireEl<HTMLSpanElement>("tilt-stage-badge");
  const tiltMathValue = requireEl<HTMLSpanElement>("tilt-math-value");
  const landmarkDockRow = requireEl<HTMLDivElement>("landmark-dock-row");
  const btnPinMode = requireEl<HTMLButtonElement>("btn-pin-mode");

  const conceptRegimeBadge = requireEl<HTMLSpanElement>("concept-regime-badge");
  const conceptPaceBadge = requireEl<HTMLSpanElement>("concept-pace-badge");
  const conceptHeadline = requireEl<HTMLHeadingElement>("concept-headline");
  const conceptStory = requireEl<HTMLParagraphElement>("concept-story");
  const conceptAnalogy = requireEl<HTMLParagraphElement>("concept-analogy");
  const conceptPaceNote = requireEl<HTMLParagraphElement>("concept-pace-note");

  const mathLensBox = requireEl<HTMLDivElement>("math-lens-box");
  const mathEquation = requireEl<HTMLElement>("math-equation");
  const mathOmega = requireEl<HTMLElement>("math-omega");
  const mathK = requireEl<HTMLElement>("math-k");
  const mathA2 = requireEl<HTMLElement>("math-a2");
  const mathStretch = requireEl<HTMLElement>("math-stretch");
  const mathSlope = requireEl<HTMLElement>("math-slope");
  const mathWinding = requireEl<HTMLElement>("math-winding");
  const mathFoldExplanation = requireEl<HTMLParagraphElement>("math-fold-explanation");

  const btnPlayPause = requireEl<HTMLButtonElement>("btn-play-pause");
  const btnStepBeat = requireEl<HTMLButtonElement>("btn-step-beat");
  const btnNudgeTwin = requireEl<HTMLButtonElement>("btn-nudge-twin");

  const drawerBackdrop = requireEl<HTMLDivElement>("drawer-backdrop");
  const drawerGuide = requireEl<HTMLElement>("drawer-field-guide");
  const drawerNotes = requireEl<HTMLElement>("drawer-field-notes");
  const btnCloseGuide = requireEl<HTMLButtonElement>("btn-close-guide");
  const btnCloseNotes = requireEl<HTMLButtonElement>("btn-close-notes");
  const guideDrawerSummary = requireEl<HTMLParagraphElement>("guide-drawer-summary");
  const guideProgressFill = requireEl<HTMLDivElement>("guide-progress-fill");
  const fieldGuideList = requireEl<HTMLDivElement>("field-guide-list");
  const btnResetGuide = requireEl<HTMLButtonElement>("btn-reset-guide");

  const noteComposeForm = requireEl<HTMLFormElement>("note-compose-form");
  const noteInput = requireEl<HTMLInputElement>("note-input");
  const btnDrawerCopyLink = requireEl<HTMLButtonElement>("btn-drawer-copy-link");
  const btnExportJson = requireEl<HTMLButtonElement>("btn-export-json");
  const bookmarksList = requireEl<HTMLDivElement>("bookmarks-list");

  // Persistent domain stores
  const fieldGuide = new FieldGuide();
  const dogfoodStore = new DogfoodStore();
  const state: AppState = buildInitialState(window.location.hash);

  // Toast helper
  let toastTimer: number | null = null;
  function showToast(message: string, durationMs = 2600): void {
    toastBanner.textContent = message;
    toastBanner.title = message;
    toastBanner.hidden = false;
    if (toastTimer !== null) {
      window.clearTimeout(toastTimer);
    }
    toastTimer = window.setTimeout(() => {
      toastBanner.hidden = true;
      toastTimer = null;
    }, durationMs);
  }

  // Backend badge helper
  function updateBackendBadge(backend: "webgpu" | "canvas2d"): void {
    backendBadge.dataset.backend = backend;
    backendBadge.textContent = backend === "webgpu" ? "WebGPU" : "Canvas2D";
    backendBadge.title =
      backend === "webgpu"
        ? "Presenting tapestry via WebGPU texture pipeline"
        : "Presenting tapestry via high-DPI Canvas2D fallback";
  }

  // Load WASM engine & initialize renderer + panels
  const metaEnv = (import.meta as ImportMeta & { env?: { BASE_URL?: string } }).env;
  const assetBase = metaEnv?.BASE_URL ?? "/";
  const wasmUrl = `${assetBase}wasm/circle_wasm.wasm`;

  const atlasScrubber = createAtlasScrubber(assetBase, presentAtlas);
  void atlasScrubber.exact(state.a2);
  const renderer = new TapestryRenderer(gpuCanvas, overlayCanvas, assetBase, updateBackendBadge);
  if (isReferenceTapestry(state.k, state.a2, state.view)) renderer.preloadReference();
  const backendReady = renderer.init();
  let module: WebAssembly.Module;
  let wasm: CircleWasmBridge;
  try {
    module = await CircleWasmBridge.compileFromUrl(wasmUrl);
    wasm = await CircleWasmBridge.fromModule(module);
  } catch (err) {
    atlasScrubber.cancel();
    renderer.destroy();
    const message = err instanceof Error ? err.message : String(err);
    conceptRegimeBadge.textContent = "Engine Error";
    conceptRegimeBadge.dataset.tone = "crimson";
    conceptHeadline.textContent = "Could not load the simulation engine";
    conceptStory.textContent = `Unable to fetch or instantiate ${wasmUrl}: ${message}`;
    backendBadge.textContent = "Offline";
    return;
  }

  renderer.setWorkers(new TapestryWorkerPool(module));
  const atlasWorker = new AtlasWorkerClient(module);
  const activeBackend = await backendReady;
  updateBackendBadge(activeBackend);

  // Load original reference image for Compare Ref curtain
  const refImg = new Image();
  refImg.decoding = "async";
  refImg.addEventListener("load", () => {
    renderer.setCompareImage(refImg);
    overlayDirty = true;
  });
  refImg.src = `${assetBase}reference_tapestry.jpg`;

  const beatClock = new BeatClockPanel(beatClockCanvas);
  const foldingCurve = new FoldingCurvePanel(foldingCurveCanvas);

  let currentProbe: ProbeTelemetry = wasm.probeColumn(
    state.probeOmega,
    state.k,
    state.a2,
  );
  let currentTwin: TwinSnapshot = wasm.resetTwin(
    state.probeOmega,
    state.k,
    state.a2,
    TWIN_EPS0,
  );
  let currentTone: AccentTone = describeProbe(currentProbe).accentTone;

  let pulsePhase = 0;
  let overlayDirty = true;
  let probesDirty = true;
  let atlasDirty = true;
  let atlasFrame: AtlasFrame | null = null;
  let atlasCriticalPull = criticalPullForTilt(state.a2);
  let atlasRemainingRows = 0;
  let requestedAtlasA2 = Number.NaN;
  let lastExactAtlas: { a2: number; frame: AtlasFrame } | null = null;
  let atlasRevision = 0;

  let renderRequestId: number | null = null;
  let previewSettleTimer: number | null = null;
  let tapestryMotion: TapestryMotion = "navigation";
  let probeRefreshPending = false;
  const sliderPointers = new Map<number, HTMLInputElement>();
  let sliderNeedsSettle = false;
  let tiltNeedsSettle = false;
  let tiltPreviewDirty = false;
  let hashDebounceTimer: number | null = null;
  let draggingCompareDivider = false;
  let isDisposed = false;
  let rafId: number | null = null;
  let compareSnapshot: CompareSnapshot | null = null;
  let lastPinBeforeTap: TapPinSnapshot | null = null;
  let lastDrawerOpener: HTMLElement | null = null;
  let renderedGuideCompletion = "";

  function isEngineReady(): boolean {
    return !isDisposed && !wasm.isDisposed;
  }

  function getBaseOmSpan(): number {
    return state.cropMode === "reference" ? REF_OM_SPAN : 1.0;
  }

  function getZoomFactor(): number {
    const omSpan = Math.max(1e-6, state.view.omMax - state.view.omMin);
    const thSpan = Math.max(1e-6, state.view.thMax - state.view.thMin);
    const baseOm = getBaseOmSpan();
    return Math.max(1, Math.max(baseOm / omSpan, 1.0 / thSpan));
  }

  function buildSimUrlState(): SimUrlState {
    return sanitizeSimUrlState({
      universeId: state.universeId,
      k: state.k,
      a2: state.a2,
      omMin: state.view.omMin,
      omMax: state.view.omMax,
      thMin: state.view.thMin,
      thMax: state.view.thMax,
      probeOmega: state.probeOmega,
      cropMode: state.cropMode,
      mathLens: state.mathLens,
      compareSplit: state.compareSplit,
      paused: state.isPaused,
      pinLocked: state.isLockedPin,
    });
  }

  function flushUrlHash(): void {
    if (hashDebounceTimer !== null) {
      window.clearTimeout(hashDebounceTimer);
      hashDebounceTimer = null;
    }
    const nextHash = encodeStateHash(buildSimUrlState()) + experiments.suffix;
    if (window.location.hash !== nextHash) {
      window.history.replaceState(null, "", nextHash);
    }
  }

  function scheduleUrlHashSync(): void {
    if (hashDebounceTimer !== null) {
      window.clearTimeout(hashDebounceTimer);
    }
    hashDebounceTimer = window.setTimeout(() => {
      flushUrlHash();
    }, HASH_SYNC_DEBOUNCE_MS);
  }

  function getOverlayOptions(): TapestryOverlayOptions {
    return {
      view: state.view,
      probeOmega: state.probeOmega,
      hoverOmega: state.hoverOmega,
      probeOrbitPoints: currentProbe.orbitPoints,
      building: experiments.building,
      probeTone: currentTone,
      mathLens: state.mathLens,
      showLandmarks: isNearReferenceUniverse(state.k, state.a2),
      landmarks: OVERLAY_LANDMARKS,
      compareSplit: state.compareSplit,
      pulsePhase,
      isLockedPin: state.isLockedPin,
    };
  }

  function scheduleInteractiveTapestryRender(mode: TapestryMotion): void {
    if (!isEngineReady()) return;
    clearPreviewSettleTimer();
    tapestryMotion = mode;
    if (mode === "slider" && sliderPointers.size) {
      // A held slider settles on release, not on a timer. Workers already keep only
      // the latest pending slider value, so start before the next paint.
      cancelScheduledRender();
      renderer.scheduleMotion(wasm, state.k, state.a2, state.view, mode);
      return;
    }
    // Keyboard slider steps get here too; their `change` event settles at once.
    previewSettleTimer = window.setTimeout(() => {
      previewSettleTimer = null;
      if (mode === "slider") settleSliders();
      else scheduleSettledTapestryRender(mode === "pinch");
    }, PREVIEW_SETTLE_MS);
    if (renderRequestId !== null) return;
    renderRequestId = window.requestAnimationFrame(() => {
      renderRequestId = null;
      renderer.scheduleMotion(wasm, state.k, state.a2, state.view, tapestryMotion);
      overlayDirty = true;
      updateLiveStatusPill();
    });
  }

  function clearPreviewSettleTimer(): void {
    if (previewSettleTimer === null) return;
    window.clearTimeout(previewSettleTimer);
    previewSettleTimer = null;
  }

  function cancelScheduledRender(): void {
    if (renderRequestId === null) return;
    window.cancelAnimationFrame(renderRequestId);
    renderRequestId = null;
  }

  function scheduleSettledTapestryRender(followPinch = false): void {
    if (!isEngineReady()) return;
    clearPreviewSettleTimer();
    cancelScheduledRender();
    flushPendingProbe();
    renderer.scheduleRender(wasm, state.k, state.a2, state.view, followPinch);
    overlayDirty = true;
    updateLiveStatusPill();
  }

  function presentAtlas(frame: AtlasFrame, tilt: number): void {
    atlasFrame = frame;
    atlasCriticalPull = criticalPullForTilt(tilt);
    atlasDirty = true;
  }

  function presentExactAtlas(frame: AtlasFrame): void {
    if (frame.doneRows === frame.height) lastExactAtlas = { a2: requestedAtlasA2, frame };
    presentAtlas(frame, requestedAtlasA2);
  }

  /** Stop the Atlas render in flight, keeping an asset download for `keepA2`. */
  function cancelAtlasRender(keepA2?: number): void {
    requestedAtlasA2 = Number.NaN;
    atlasRemainingRows = 0;
    atlasWorker.cancel();
    atlasRevision++;
    atlasScrubber.cancel(keepA2);
  }

  function startAtlasRender(): void {
    if (!isEngineReady()) return;
    const a2 = state.a2;
    tiltPreviewDirty = false;
    tiltNeedsSettle = false;
    if (a2 === requestedAtlasA2) return;

    cancelAtlasRender(a2);
    requestedAtlasA2 = a2;
    if (lastExactAtlas?.a2 === a2) {
      presentAtlas(lastExactAtlas.frame, a2);
      return;
    }
    const revision = atlasRevision;
    void atlasScrubber.exact(a2).then((frame) => {
      if (!isEngineReady() || revision !== atlasRevision) return;
      if (frame) {
        presentExactAtlas(frame);
        return;
      }

      const params = { ...REFERENCE_ATLAS, a2 };
      const fallback = (): void => {
        if (!isEngineReady()) return;
        wasm.beginAtlas(params);
        atlasRemainingRows = ATLAS_HEIGHT;
      };
      if (!atlasWorker.render(params, presentExactAtlas, fallback)) fallback();
    });
  }

  function updateLiveStatusPill(): void {
    const matchedPreset =
      state.universeId !== "custom" ? getUniversePreset(state.universeId) : undefined;
    let universeLabel: string;
    if (matchedPreset) {
      universeLabel = matchedPreset.name;
    } else {
      const pullStage = describePullStage(
        state.k,
        state.a2,
        currentProbe.minSlope,
      ).label;
      universeLabel =
        Math.abs(state.a2) >= 0.02 ? `${pullStage} (Tilted)` : pullStage;
    }

    const refining = renderer.isRefining();
    liveStatusDot.classList.toggle("is-refining", refining);
    liveStatusText.textContent = `${universeLabel} · ${formatZoom(getZoomFactor())}`;
  }

  function syncControlStates(): void {
    state.universeId = matchPresetId(state.k, state.a2);

    compactPresets.value = state.universeId;
    // Preset pills
    for (const btn of presetButtons) {
      const isMatch = btn.dataset.presetId === state.universeId;
      btn.setAttribute("aria-pressed", isMatch ? "true" : "false");
    }

    // Sliders & conceptual badges (tilt-aware!)
    sliderPull.value = String(state.k);
    sliderTilt.value = String(state.a2);
    const critical = criticalPullForTilt(state.a2);
    pullScale.classList.toggle("tilted-scale", state.a2 !== 0);
    pullScaleStart.textContent = state.a2 === 0 ? "Free" : "Min";
    pullScaleStart.hidden = critical / ATLAS_K_MAX < 0.12;
    pullScaleCritical.style.left = `${(100 * critical) / ATLAS_K_MAX}%`;


    const pullStage = describePullStage(
      state.k,
      state.a2,
      currentProbe.minSlope,
    );
    pullStageBadge.textContent = pullStage.label;
    pullStageBadge.dataset.tone = pullStage.tone;

    const tiltInfo = describeTiltBadge(state.a2);
    tiltStageBadge.textContent = tiltInfo.label;
    tiltStageBadge.dataset.tone = tiltInfo.tone;

    pullMathValue.textContent = (state.mathLens ? "K = " : "") + formatFixed(state.k, K_DIGITS);
    tiltMathValue.textContent = (state.mathLens ? "a₂ = " : "") + formatSigned(state.a2, A2_DIGITS);

    // Landmark dock visibility, active highlight & aria-pressed
    const showLandmarks = isNearReferenceUniverse(state.k, state.a2);
    landmarkDockRow.hidden = !showLandmarks;
    for (const chip of landmarkButtons) {
      const lm = getTapestryLandmark(chip.dataset.landmarkId ?? "");
      const active =
        showLandmarks &&
        lm !== undefined &&
        Math.abs(state.probeOmega - lm.omega) < 0.012;
      chip.classList.toggle("is-active", active);
      chip.setAttribute("aria-pressed", active ? "true" : "false");
    }

    // Crop mode toggle (accessible name starts with visible label)
    const isFull = state.cropMode === "full";
    btnCropMode.textContent = isFull ? "Ref Crop" : "Full Cycle";
    btnCropMode.setAttribute("aria-pressed", isFull ? "true" : "false");
    btnCropMode.setAttribute(
      "aria-label",
      isFull
        ? "Ref Crop — switch back to reference tapestry crop"
        : "Full Cycle — switch to full cycle span",
    );

    // Compare Ref toggle & bar
    const compareActive = state.compareSplit !== null;
    btnCompareRef.setAttribute("aria-pressed", compareActive ? "true" : "false");
    compareBar.hidden = !compareActive;
    if (state.compareSplit !== null) {
      compareSplitInput.value = state.compareSplit.toFixed(2);
      compareSplitReadout.textContent = `${Math.round(state.compareSplit * 100)}%`;
    }

    // Math Lens button & box
    btnMathLens.setAttribute("aria-pressed", state.mathLens ? "true" : "false");
    mathLensBox.hidden = !state.mathLens;
    conceptCard?.classList.toggle("has-math-lens", state.mathLens);

    // Pin mode button (accessible name starts with visible label)
    btnPinMode.setAttribute("aria-pressed", state.isLockedPin ? "true" : "false");
    btnPinMode.textContent = state.isLockedPin ? "Pin Locked" : "Hover Preview";
    btnPinMode.setAttribute(
      "aria-label",
      state.isLockedPin
        ? "Pin Locked — switch to live hover preview"
        : "Hover Preview — lock probe pin",
    );

    // Play/Pause button (accessible name starts with visible label)
    btnPlayPause.setAttribute("aria-pressed", state.isPaused ? "true" : "false");
    btnPlayPause.textContent = state.isPaused ? "Play" : "Pause";
    btnPlayPause.setAttribute(
      "aria-label",
      state.isPaused
        ? "Play — resume live beat probes"
        : "Pause — pause live beat probes",
    );

    // Drawer button states
    btnFieldGuide.setAttribute(
      "aria-pressed",
      state.activeDrawer === "guide" ? "true" : "false",
    );
    btnFieldNotes.setAttribute(
      "aria-pressed",
      state.activeDrawer === "notes" ? "true" : "false",
    );

    updateLiveStatusPill();
  }

  function renderConceptCard(): void {
    const desc = describeProbe(currentProbe);
    const pace = describePaceZone(
      currentProbe.omega,
      currentProbe.k,
      currentProbe.windingNum,
      currentProbe.windingDen,
      {
        a2: currentProbe.a2,
        period: currentProbe.period,
        lyapunov: currentProbe.lyapunov,
        regimeId: desc.regimeId,
      },
    );

    currentTone = desc.accentTone;

    conceptRegimeBadge.textContent = desc.badge;
    conceptRegimeBadge.dataset.tone = desc.accentTone;
    conceptPaceBadge.textContent = `${pace.zoneName} · ${pace.ratioBadge}`;
    conceptHeadline.textContent = desc.headline;
    conceptStory.textContent = desc.story;
    conceptAnalogy.textContent = desc.analogy;
    conceptPaceNote.textContent = pace.paceNote;

    mathLensBox.hidden = !state.mathLens;
    conceptCard?.classList.toggle("has-math-lens", state.mathLens);
    if (state.mathLens) {
      const sheet = describeMathLens(currentProbe);
      mathEquation.textContent = sheet.equation;
      mathOmega.textContent = sheet.omegaLabel;
      mathK.textContent = sheet.kLabel;
      mathA2.textContent = sheet.a2Label;
      mathStretch.textContent = sheet.stretchRateLabel;
      mathSlope.textContent = sheet.slopeLabel;
      mathWinding.textContent = sheet.windingLabel;
      mathFoldExplanation.textContent = sheet.foldExplanation;
    }
  }

  function renderFieldGuideUI(guideState: FieldGuideState): void {
    const completion = guideState.items.map((item) => item.completed ? "1" : "0").join("");
    if (completion === renderedGuideCompletion) return;
    renderedGuideCompletion = completion;

    guideProgressBadge.textContent = `${guideState.completedCount}/${guideState.totalCount}`;
    guideDrawerSummary.textContent = `${guideState.completedCount} / ${guideState.totalCount} discoveries complete`;
    const pct =
      guideState.totalCount > 0
        ? (guideState.completedCount / guideState.totalCount) * 100
        : 0;
    guideProgressFill.style.width = `${pct.toFixed(1)}%`;

    fieldGuideList.replaceChildren();
    for (const item of guideState.items) {
      const card = document.createElement("article");
      card.className = item.completed ? "guide-card is-complete" : "guide-card";

      const top = document.createElement("div");
      top.className = "guide-card-top";

      const title = document.createElement("h3");
      title.className = "guide-card-title";
      title.textContent = item.title;

      const check = document.createElement("span");
      check.className = "guide-check";
      check.textContent = item.completed ? "✓ Discovered" : "Undiscovered";

      top.append(title, check);

      const prompt = document.createElement("p");
      prompt.className = "guide-card-prompt";
      prompt.textContent = item.prompt;

      const hint = document.createElement("p");
      hint.className = "guide-card-hint";
      hint.textContent = item.hint;

      const actions = document.createElement("div");
      actions.className = "guide-card-actions";

      const jumpBtn = document.createElement("button");
      jumpBtn.type = "button";
      jumpBtn.className = "secondary-btn";
      jumpBtn.textContent = "Jump Nearby";
      jumpBtn.setAttribute("aria-label", `Jump Nearby — ${item.title}`);
      jumpBtn.addEventListener("click", () => {
        jumpNearbyForGoal(item.id);
      });

      actions.append(jumpBtn);
      card.append(top, prompt, hint, actions);
      fieldGuideList.append(card);
    }
  }

  function evaluateFieldGuideProgress(): void {
    const result = fieldGuide.evaluate({
      probe: currentProbe,
      zoom: getZoomFactor(),
      paused: state.isPaused,
    });
    renderFieldGuideUI(result);
    if (result.newlyCompleted.length > 0) {
      const firstId = result.newlyCompleted[0]!;
      const matched = result.items.find((it) => it.id === firstId);
      const label = matched ? matched.title : "New discovery";
      showToast(
        `Field Guide unlocked: ${label} (${result.completedCount}/${result.totalCount})`,
        3200,
      );
    }
  }

  interface BookmarkCard {
    bookmark: DogfoodBookmark;
    element: HTMLElement;
    jump: HTMLButtonElement;
    remove: HTMLButtonElement;
    labelDetail: string;
  }

  let bookmarkCards = new Map<string, BookmarkCard>();

  function createBookmarkCard(bookmark: DogfoodBookmark): BookmarkCard {
    const card = document.createElement("article");
    card.className = "bookmark-card";

    const top = document.createElement("div");
    top.className = "bookmark-top";

    const title = document.createElement("h3");
    title.className = "bookmark-title";
    title.textContent = bookmark.title;

    const time = document.createElement("span");
    time.className = "bookmark-time";
    time.textContent = formatTimestamp(bookmark.createdAt);

    top.append(title, time);

    const summary = document.createElement("p");
    summary.className = "bookmark-summary";
    summary.textContent = bookmark.conceptualSummary;
    card.append(top, summary);

    if (bookmark.note.trim() !== "") {
      const note = document.createElement("p");
      note.className = "bookmark-note";
      note.textContent = bookmark.note;
      card.append(note);
    }

    const actions = document.createElement("div");
    actions.className = "bookmark-actions";

    const jump = document.createElement("button");
    jump.type = "button";
    jump.className = "secondary-btn";
    jump.textContent = "Jump";

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "danger-ghost-btn";
    remove.textContent = "Delete";

    const entry: BookmarkCard = { bookmark, element: card, jump, remove, labelDetail: "" };
    jump.addEventListener("click", () => restoreBookmark(entry.bookmark));
    remove.addEventListener("click", () => {
      dogfoodStore.remove(entry.bookmark.id);
      renderBookmarksUI();
      showToast("Removed saved moment.");
    });
    actions.append(jump, remove);
    card.append(actions);
    return entry;
  }

  function renderBookmarksUI(items = dogfoodStore.list()): void {
    const count = String(items.length);
    if (notesCountBadge.textContent !== count) notesCountBadge.textContent = count;
    if (state.activeDrawer !== "notes") return;

    if (items.length === 0) {
      if (!bookmarkCards.size && bookmarksList.firstElementChild) return;
      bookmarkCards.clear();
      const empty = document.createElement("p");
      empty.className = "empty-state";
      empty.textContent =
        "No moments saved yet. Click Bookmark on the tapestry or Save Current Moment above to record a finding.";
      bookmarksList.replaceChildren(empty);
      return;
    }

    const updatedCards = new Map<string, BookmarkCard>();
    items.forEach((bookmark, index) => {
      const previous = bookmarkCards.get(bookmark.id);
      const data = previous?.bookmark;
      const entry = previous && data?.title === bookmark.title &&
          data.note === bookmark.note && data.createdAt === bookmark.createdAt &&
          data.conceptualSummary === bookmark.conceptualSummary
        ? previous
        : createBookmarkCard(bookmark);
      entry.bookmark = bookmark;
      const noteSnippet = bookmark.note.trim().slice(0, 40);
      const label = `#${index + 1}: ${bookmark.title}${noteSnippet ? ` — ${noteSnippet}` : ""}`;
      if (entry.labelDetail !== label) {
        entry.labelDetail = label;
        entry.jump.setAttribute("aria-label", `Jump — saved moment ${label}`);
        entry.remove.setAttribute("aria-label", `Delete — saved moment ${label}`);
      }
      updatedCards.set(bookmark.id, entry);
    });

    if (!bookmarkCards.size) bookmarksList.replaceChildren();
    for (const [id, entry] of bookmarkCards) {
      if (updatedCards.get(id) !== entry) entry.element.remove();
    }
    let cursor = bookmarksList.firstElementChild;
    for (const { element } of updatedCards.values()) {
      if (element === cursor) {
        cursor = cursor.nextElementSibling;
      } else {
        bookmarksList.insertBefore(element, cursor);
      }
    }
    bookmarkCards = updatedCards;
  }

  function getDrawerFocusBounds(container: HTMLElement): [HTMLElement, HTMLElement] | null {
    const selector =
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    const elements = Array.from(container.querySelectorAll<HTMLElement>(selector));
    const visible = (element: HTMLElement): boolean => !element.hidden && element.offsetParent !== null;
    const first = elements.find(visible);
    const last = elements.reverse().find(visible);
    return first && last ? [first, last] : null;
  }

  function setDrawer(
    next: "guide" | "notes" | null,
    restoreFocus = true,
  ): void {
    if (next) experiments.stop();
    const prev = state.activeDrawer;
    if (next !== null) {
      if (prev === null) {
        const focused = document.activeElement;
        lastDrawerOpener = focused instanceof HTMLElement && appShell.contains(focused)
          ? focused
          : next === "guide" ? btnFieldGuide : btnFieldNotes;
      }
      if (next === "guide") {
        renderFieldGuideUI(fieldGuide.syncFromStorage());
      }
    }

    state.activeDrawer = next;
    if (next === "notes") renderBookmarksUI(dogfoodStore.syncFromStorage());
    drawerGuide.hidden = next !== "guide";
    drawerGuide.setAttribute("aria-modal", next === "guide" ? "true" : "false");
    drawerNotes.hidden = next !== "notes";
    drawerNotes.setAttribute("aria-modal", next === "notes" ? "true" : "false");
    drawerBackdrop.hidden = next === null;

    if (next !== null) {
      appShell.setAttribute("aria-hidden", "true");
      (appShell as HTMLElement & { inert?: boolean }).inert = true;
    } else {
      appShell.removeAttribute("aria-hidden");
      (appShell as HTMLElement & { inert?: boolean }).inert = false;
    }

    syncControlStates();

    if (next === "notes") {
      noteInput.focus();
    } else if (next === "guide") {
      btnCloseGuide.focus();
    } else if (restoreFocus && prev !== null) {
      const opener =
        lastDrawerOpener ?? (prev === "guide" ? btnFieldGuide : btnFieldNotes);
      lastDrawerOpener = null;
      opener.focus();
    } else if (next === null) {
      lastDrawerOpener = null;
    }
  }

  function refreshProbeAndUI(
    resetTwinWalkers: boolean,
    evaluateGuide: boolean,
  ): void {
    if (!isEngineReady()) return;
    probeRefreshPending = false;
    currentProbe = wasm.probeColumn(state.probeOmega, state.k, state.a2);
    if (resetTwinWalkers) {
      currentTwin = wasm.resetTwin(state.probeOmega, state.k, state.a2, TWIN_EPS0);
    }
    updateProbeUI(evaluateGuide);
  }

  function flushPendingProbe(): void {
    if (probeRefreshPending) refreshProbeAndUI(true, true);
  }

  function updateProbeUI(evaluateGuide: boolean): void {
    renderConceptCard();
    syncControlStates();
    overlayDirty = true;
    probesDirty = true;
    atlasDirty = true;
    if (evaluateGuide) {
      evaluateFieldGuideProgress();
    }
  }

  function applyUniversePreset(preset: UniversePreset, evaluateGuide: boolean): void {
    compareSnapshot = null;
    state.universeId = preset.id;
    state.k = preset.k;
    state.a2 = preset.a2;
    state.cropMode = preset.cropMode;
    state.view = {
      omMin: preset.omMin,
      omMax: preset.omMax,
      thMin: preset.thMin,
      thMax: preset.thMax,
    };
    state.probeOmega = preset.probeOmega;
    state.isLockedPin = true;
    state.compareSplit = null;

    refreshProbeAndUI(true, evaluateGuide);
    startAtlasRender();
    scheduleSettledTapestryRender();
    flushUrlHash();
  }

  function jumpToLandmark(landmarkId: string): void {
    const lm = getTapestryLandmark(landmarkId);
    if (!lm) return;

    compareSnapshot = null;
    state.k = lm.k;
    state.a2 = lm.a2;
    state.cropMode = "reference";
    state.view = {
      omMin: lm.zoomRange.omMin,
      omMax: lm.zoomRange.omMax,
      thMin: lm.zoomRange.thMin,
      thMax: lm.zoomRange.thMax,
    };
    state.probeOmega = lm.omega;
    state.isLockedPin = true;
    state.compareSplit = null;

    refreshProbeAndUI(true, true);
    startAtlasRender();
    scheduleSettledTapestryRender();
    flushUrlHash();
  }

  function jumpNearbyForGoal(goalId: FieldGuideGoalId): void {
    experiments.close();
    setDrawer(null, false);
    compareSnapshot = null;
    state.compareSplit = null;
    let lockPin = true;

    switch (goalId) {
      case "calm-bridge": {
        state.k = REF_PRESET.k;
        state.a2 = 0;
        state.cropMode = "reference";
        state.view = { omMin: 0.32, omMax: 0.68, thMin: 0, thMax: 1 };
        // 0.41 sits cleanly inside the crimson overlap away from the bridge cliff edge
        state.probeOmega = 0.41;
        showToast("Framed near 1:2 Bridge — click the bright central twin arches!");
        break;
      }
      case "cliff-edge": {
        state.k = REF_PRESET.k;
        state.a2 = 0;
        state.cropMode = "reference";
        state.view = { omMin: 0.13, omMax: 0.28, thMin: 0, thMax: 1 };
        state.probeOmega = 0.195;
        // Unlock pin to Hover Preview so gliding across the cliff edge works immediately!
        lockPin = false;
        showToast(
          "Hover Preview active near Cliff Edge — glide slowly across the ivory drop-off!",
        );
        break;
      }
      case "hidden-island": {
        state.k = REF_PRESET.k;
        state.a2 = 0;
        state.cropMode = "reference";
        state.view = { omMin: 0.26, omMax: 0.42, thMin: 0, thMax: 1 };
        state.probeOmega = 0.326;
        showToast(
          "Zoomed past 5× — click an ivory thread inside 1:4 Island or 1:3 Eyes!",
        );
        break;
      }
      case "critical-crossing": {
        const gentle = getUniversePreset("gentle")!;
        applyUniversePreset(gentle, true);
        showToast(
          "Started in Gentle Sync — drag Pull Strength past Critical into overlap!",
        );
        return;
      }
      case "shatter-bridge": {
        state.k = 1.65;
        state.a2 = 0;
        state.cropMode = "full";
        state.view = { omMin: 0.3, omMax: 0.7, thMin: 0, thMax: 1 };
        state.probeOmega = 0.4;
        showToast("Switched to Fractured Bridge — click the split center band!");
        break;
      }
    }

    state.isLockedPin = lockPin;
    refreshProbeAndUI(true, true);
    startAtlasRender();
    scheduleSettledTapestryRender();
    flushUrlHash();
  }

  function restoreBookmark(bm: DogfoodBookmark): void {
    experiments.close();
    const clean = sanitizeSimUrlState(bm.state);
    compareSnapshot = null;
    state.k = clean.k;
    state.a2 = clean.a2;
    state.view = {
      omMin: clean.omMin,
      omMax: clean.omMax,
      thMin: clean.thMin,
      thMax: clean.thMax,
    };
    state.probeOmega = clean.probeOmega;
    state.cropMode = clean.cropMode ?? "full";
    if (typeof clean.mathLens === "boolean") {
      state.mathLens = clean.mathLens;
    }
    state.isLockedPin = typeof clean.pinLocked === "boolean" ? clean.pinLocked : true;
    state.compareSplit =
      typeof clean.compareSplit === "number"
        ? clamp(clean.compareSplit, 0.05, 0.95)
        : null;
    state.isPaused = Boolean(clean.paused);

    setDrawer(null, false);
    refreshProbeAndUI(true, true);
    startAtlasRender();
    scheduleSettledTapestryRender();
    flushUrlHash();
    showToast(`Restored: ${bm.title}`);
  }

  function saveMoment(noteText: string): void {
    flushPendingProbe();
    const desc = describeProbe(currentProbe);
    const pace = describePaceZone(
      currentProbe.omega,
      currentProbe.k,
      currentProbe.windingNum,
      currentProbe.windingDen,
      {
        a2: currentProbe.a2,
        period: currentProbe.period,
        lyapunov: currentProbe.lyapunov,
        regimeId: desc.regimeId,
      },
    );
    const stage = describePullStage(state.k, state.a2, currentProbe.minSlope);
    const title = `${pace.zoneName} · ${desc.badge}`;
    const conceptualSummary = `${stage.label} · ${pace.ratioText} · ${formatZoom(getZoomFactor())} — ${desc.headline}`;

    dogfoodStore.add({
      title,
      note: noteText,
      conceptualSummary,
      state: buildSimUrlState(),
    });
    renderBookmarksUI();
    showToast("Saved current moment to Field Notes.");
  }

  async function copyShareLink(): Promise<void> {
    flushUrlHash();
    const url = window.location.href;
    const copied = await copyTextToClipboard(url);
    showToast(
      copied
        ? "Shareable state link copied to clipboard."
        : "URL updated in address bar — copy directly from your browser.",
    );
  }

  function resetView(): void {
    if (state.cropMode === "reference") {
      state.view = {
        omMin: REF_OM_MIN,
        omMax: REF_OM_MAX,
        thMin: 0,
        thMax: 1,
      };
    } else {
      state.view = {
        omMin: 0,
        omMax: 1,
        thMin: 0,
        thMax: 1,
      };
    }
    syncControlStates();
    overlayDirty = true;
    scheduleSettledTapestryRender();
    flushUrlHash();
  }

  function resetUniverse(): void {
    const targetPreset =
      state.universeId !== "custom"
        ? getUniversePreset(state.universeId) ?? REF_PRESET
        : REF_PRESET;
    applyUniversePreset(targetPreset, false);
    showToast(`Reset universe to ${targetPreset.name}.`);
  }

  function getPlotScalePerPixel(): { omPerPx: number; thPerPx: number } {
    const size = renderer.getCssSize();
    const w = Math.max(2, size.width);
    const h = Math.max(2, size.height);
    const a = renderer.screenToCoords(w * 0.25, h * 0.25, state.view);
    const b = renderer.screenToCoords(w * 0.75, h * 0.75, state.view);
    const dOm = b.omega - a.omega;
    const dTh = a.theta - b.theta;
    const omSpan = Math.max(1e-6, state.view.omMax - state.view.omMin);
    const thSpan = Math.max(1e-6, state.view.thMax - state.view.thMin);
    return {
      omPerPx: dOm > 1e-9 ? dOm / (w * 0.5) : omSpan / w,
      thPerPx: dTh > 1e-9 ? dTh / (h * 0.5) : thSpan / h,
    };
  }

  function panViewByPixels(dx: number, dy: number): void {
    const { omPerPx, thPerPx } = getPlotScalePerPixel();
    const omSpan = state.view.omMax - state.view.omMin;
    const thSpan = state.view.thMax - state.view.thMin;

    let omMin = state.view.omMin - dx * omPerPx;
    let omMax = omMin + omSpan;
    if (omMin < 0) {
      omMin = 0;
      omMax = omSpan;
    } else if (omMax > 1) {
      omMax = 1;
      omMin = 1 - omSpan;
    }

    let thMin = state.view.thMin + dy * thPerPx;
    let thMax = thMin + thSpan;
    if (thMin < 0) {
      thMin = 0;
      thMax = thSpan;
    } else if (thMax > 1) {
      thMax = 1;
      thMin = 1 - thSpan;
    }

    state.view = {
      omMin: clamp(omMin, 0, 1),
      omMax: clamp(omMax, 0, 1),
      thMin: clamp(thMin, 0, 1),
      thMax: clamp(thMax, 0, 1),
    };
  }

  function ensureOmegaVisibleInView(omega: number): boolean {
    const omSpan = Math.max(1e-6, state.view.omMax - state.view.omMin);
    const margin = Math.min(omSpan * 0.04, 0.01);
    if (omega >= state.view.omMin + margin && omega <= state.view.omMax - margin) {
      return false;
    }
    let nextMin = omega - omSpan * 0.5;
    let nextMax = nextMin + omSpan;
    if (nextMin < 0) {
      nextMin = 0;
      nextMax = Math.min(1, omSpan);
    } else if (nextMax > 1) {
      nextMax = 1;
      nextMin = Math.max(0, 1 - omSpan);
    }
    state.view = {
      ...state.view,
      omMin: clamp(nextMin, 0, 1),
      omMax: clamp(nextMax, 0, 1),
    };
    return true;
  }

  function zoomAroundLocalPoint(
    lx: number,
    ly: number,
    spanScale: number,
    destination?: { lx: number; ly: number },
  ): void {
    state.view = renderer.zoomViewAround(
      state.view,
      lx,
      ly,
      spanScale,
      getBaseOmSpan() / MAX_ZOOM,
      1.0 / MAX_ZOOM,
      destination,
    );
  }

  function clientToStageLocal(
    clientX: number,
    clientY: number,
    rect = overlayCanvas.getBoundingClientRect(),
  ): {
    lx: number;
    ly: number;
  } {
    // Measure directly from overlayCanvas (excluding .tapestry-stage's 1px border!)
    // and normalize into TapestryRenderer's exact CSS coordinate space so deep zoom has zero drift.
    const { width: cssW, height: cssH } = renderer.getCssSize();
    const scaleX = rect.width > 0 ? cssW / rect.width : 1;
    const scaleY = rect.height > 0 ? cssH / rect.height : 1;
    return {
      lx: (clientX - rect.left) * scaleX,
      ly: (clientY - rect.top) * scaleY,
    };
  }

  function snapAtlasK(k: number): number {
    const stepsPerUnit = 1 / K_STEP;
    return clamp(Math.round(k * stepsPerUnit) / stepsPerUnit, ATLAS_K_MIN, ATLAS_K_MAX);
  }

  // Interactive 2D Universe Atlas panel
  const atlasPanel = new UniverseAtlasPanel(
    atlasCanvas,
    (omega: number, k: number, dragging: boolean) => {
      state.probeOmega = clamp(omega, 0, 1);
      state.k = snapAtlasK(k);
      state.isLockedPin = true;
      ensureOmegaVisibleInView(state.probeOmega);

      probeRefreshPending = true;
      if (dragging) {
        scheduleInteractiveTapestryRender("parameters");
      } else {
        scheduleSettledTapestryRender();
        flushUrlHash();
      }
    },
  );

  // Interactive Tapestry gesture controller
  const stageGesture = new SurfaceGestureController(tapestryStage, {
    shouldIgnoreTarget: (target) => {
      if (experiments.mode === "many") return true;
      if (!(target instanceof Element)) return false;
      return (
        target.closest('[data-gesture-ignore="true"], button, input, a, label') !==
        null
      );
    },
    onStart: (clientX) => {
      if (state.compareSplit !== null) {
        const { lx } = clientToStageLocal(clientX, 0);
        const dividerX = state.compareSplit * renderer.getCssSize().width;
        if (Math.abs(lx - dividerX) <= 18) {
          draggingCompareDivider = true;
          return;
        }
      }
      draggingCompareDivider = false;
    },
    onDrag: (info: DragMoveInfo) => {
      if (draggingCompareDivider) {
        const { lx } = clientToStageLocal(info.clientX, info.clientY);
        const cssW = Math.max(1, renderer.getCssSize().width);
        state.compareSplit = clamp(lx / cssW, 0.05, 0.95);
        syncControlStates();
        overlayDirty = true;
        scheduleUrlHashSync();
        return;
      }

      panViewByPixels(info.dx, info.dy);
      overlayDirty = true;
      scheduleInteractiveTapestryRender("navigation");
      scheduleUrlHashSync();
    },
    onPinchPan: (cdx, cdy, scale, cx, cy) => {
      draggingCompareDivider = false;
      const rect = overlayCanvas.getBoundingClientRect();
      const previous = clientToStageLocal(cx - cdx, cy - cdy, rect);
      const current = clientToStageLocal(cx, cy, rect);
      const spanScale = Number.isFinite(scale) && scale > 0.1 && scale < 10 ? 1 / scale : 1;
      zoomAroundLocalPoint(previous.lx, previous.ly, spanScale, current);
      overlayDirty = true;
      flushPendingProbe();
      evaluateFieldGuideProgress();
      scheduleInteractiveTapestryRender("pinch");
      scheduleUrlHashSync();
    },
    onWheel: (info: WheelGestureInfo) => {
      const { lx, ly } = clientToStageLocal(info.clientX, info.clientY);
      const factor = info.isPinch ? 0.0085 : 0.0018;
      const spanScale = Math.exp(clamp(info.deltaY * factor, -0.65, 0.65));
      zoomAroundLocalPoint(lx, ly, spanScale);
      overlayDirty = true;
      flushPendingProbe();
      evaluateFieldGuideProgress();
      scheduleInteractiveTapestryRender(info.isPinch ? "pinch" : "navigation");
      scheduleUrlHashSync();
    },
    onTap: (clientX, clientY) => {
      const { lx, ly } = clientToStageLocal(clientX, clientY);
      const overlayOpts = getOverlayOptions();
      if (overlayOpts.showLandmarks) {
        const hitId = renderer.hitTestLandmark(lx, ly, overlayOpts);
        if (hitId) {
          lastPinBeforeTap = null;
          jumpToLandmark(hitId);
          return;
        }
      }

      const now = performance.now();
      const isSecondClickOfDoubleClick =
        lastPinBeforeTap !== null &&
        now - lastPinBeforeTap.timestampMs <= DOUBLE_CLICK_RESTORE_WINDOW_MS &&
        Math.hypot(
          clientX - lastPinBeforeTap.clientX,
          clientY - lastPinBeforeTap.clientY,
        ) <= 16;

      if (!isSecondClickOfDoubleClick) {
        lastPinBeforeTap = {
          omega: state.probeOmega,
          wasLocked: state.isLockedPin,
          clientX,
          clientY,
          timestampMs: now,
        };
      }

      const coords = renderer.screenToCoords(lx, ly, state.view);
      state.probeOmega = clamp(coords.omega, 0, 1);
      state.isLockedPin = true;
      refreshProbeAndUI(true, true);
      scheduleUrlHashSync();
    },
    onDoubleClick: () => {
      const now = performance.now();
      if (
        lastPinBeforeTap !== null &&
        now - lastPinBeforeTap.timestampMs <= DOUBLE_CLICK_RESTORE_WINDOW_MS
      ) {
        state.probeOmega = lastPinBeforeTap.omega;
        state.isLockedPin = lastPinBeforeTap.wasLocked;
        lastPinBeforeTap = null;
        refreshProbeAndUI(true, false);
      }
      resetView();
    },
    onEnd: () => {
      if (draggingCompareDivider) {
        draggingCompareDivider = false;
        flushUrlHash();
        return;
      }
      scheduleSettledTapestryRender(tapestryMotion === "pinch");
      flushUrlHash();
    },
  });

  // Live hover ghost hairline & unlocked live hover preview
  tapestryStage.addEventListener("pointermove", (ev: PointerEvent) => {
    if (experiments.mode === "many" || ev.pointerType === "touch" || stageGesture.isDragging() || draggingCompareDivider) {
      return;
    }
    if (
      ev.target instanceof Element &&
      ev.target.closest('[data-gesture-ignore="true"], button, input')
    ) {
      if (state.hoverOmega !== null) {
        state.hoverOmega = null;
        overlayDirty = true;
      }
      tapestryStage.classList.remove("is-landmark-hover", "is-compare-hover");
      return;
    }

    const { lx, ly } = clientToStageLocal(ev.clientX, ev.clientY);
    const nearDivider =
      state.compareSplit !== null &&
      Math.abs(lx - state.compareSplit * renderer.getCssSize().width) <= 16;
    tapestryStage.classList.toggle("is-compare-hover", nearDivider);

    const overlayOpts = getOverlayOptions();
    const hitLandmark =
      !nearDivider &&
      overlayOpts.showLandmarks &&
      renderer.hitTestLandmark(lx, ly, overlayOpts) !== null;
    tapestryStage.classList.toggle("is-landmark-hover", hitLandmark);

    const coords = renderer.screenToCoords(lx, ly, state.view);
    const omega = clamp(coords.omega, 0, 1);
    state.hoverOmega = omega;
    overlayDirty = true;

    if (!state.isLockedPin && state.probeOmega !== omega) {
      state.probeOmega = omega;
      probeRefreshPending = true;
    }
  });

  tapestryStage.addEventListener("pointerleave", () => {
    state.hoverOmega = null;
    tapestryStage.classList.remove("is-landmark-hover", "is-compare-hover");
    overlayDirty = true;
  });

  // Keyboard direct navigation on Tapestry & 2D Universe Atlas canvases
  tapestryStage.addEventListener("keydown", (ev: KeyboardEvent) => {
    if (ev.target !== tapestryStage || ev.metaKey || ev.ctrlKey || ev.altKey || state.activeDrawer !== null) return;
    if (ev.key === "ArrowLeft" || ev.key === "ArrowRight") {
      ev.preventDefault();
      const step = ev.shiftKey ? 0.0005 : 0.005;
      const dir = ev.key === "ArrowRight" ? 1 : -1;
      state.probeOmega = clamp(state.probeOmega + dir * step, 0, 1);
      state.isLockedPin = true;
      const movedView = ensureOmegaVisibleInView(state.probeOmega);
      refreshProbeAndUI(true, true);
      if (movedView) {
        scheduleSettledTapestryRender();
      }
      scheduleUrlHashSync();
    } else if (ev.key === "+" || ev.key === "=" || ev.key === "-" || ev.key === "_") {
      ev.preventDefault();
      const zoomIn = ev.key === "+" || ev.key === "=";
      const spanScale = zoomIn ? 0.75 : 1 / 0.75;
      ensureOmegaVisibleInView(state.probeOmega);
      const midTheta = 0.5 * (state.view.thMin + state.view.thMax);
      const anchor = renderer.coordsToScreen(state.probeOmega, midTheta, state.view);
      zoomAroundLocalPoint(anchor.lx, anchor.ly, spanScale);
      overlayDirty = true;
      evaluateFieldGuideProgress();
      scheduleSettledTapestryRender();
      scheduleUrlHashSync();
    }
  });

  atlasCanvas.addEventListener("keydown", (ev: KeyboardEvent) => {
    if (ev.metaKey || ev.ctrlKey || ev.altKey || state.activeDrawer !== null) return;
    if (ev.key === "ArrowLeft" || ev.key === "ArrowRight") {
      ev.preventDefault();
      const step = ev.shiftKey ? 0.0005 : 0.005;
      const dir = ev.key === "ArrowRight" ? 1 : -1;
      state.probeOmega = clamp(state.probeOmega + dir * step, 0, 1);
      state.isLockedPin = true;
      const movedView = ensureOmegaVisibleInView(state.probeOmega);
      refreshProbeAndUI(true, true);
      if (movedView) {
        scheduleSettledTapestryRender();
      }
      scheduleUrlHashSync();
    } else if (ev.key === "ArrowUp" || ev.key === "ArrowDown") {
      ev.preventDefault();
      const step = ev.shiftKey ? 0.005 : 0.02;
      const dir = ev.key === "ArrowUp" ? 1 : -1;
      state.k = snapAtlasK(state.k + dir * step);
      refreshProbeAndUI(true, true);
      scheduleSettledTapestryRender();
      scheduleUrlHashSync();
    }
  });

  // Top bar & preset controls
  compactPresets.addEventListener("change", () => {
    const preset = getUniversePreset(compactPresets.value);
    if (preset) applyUniversePreset(preset, true);
  });
  for (const btn of presetButtons) {
    btn.addEventListener("click", () => {
      const preset = getUniversePreset(btn.dataset.presetId ?? "");
      if (preset) {
        applyUniversePreset(preset, true);
      }
    });
  }

  for (const chip of landmarkButtons) {
    chip.addEventListener("click", () => {
      const id = chip.dataset.landmarkId;
      if (id) {
        jumpToLandmark(id);
      }
    });
  }

  btnMathLens.addEventListener("click", () => {
    state.mathLens = !state.mathLens;
    renderConceptCard();
    syncControlStates();
    overlayDirty = true;
    probesDirty = true;
    atlasDirty = true;
    scheduleUrlHashSync();
  });

  btnFieldGuide.addEventListener("click", () => {
    setDrawer(state.activeDrawer === "guide" ? null : "guide");
  });

  btnFieldNotes.addEventListener("click", () => {
    setDrawer(state.activeDrawer === "notes" ? null : "notes");
  });

  btnCloseGuide.addEventListener("click", () => setDrawer(null));
  btnCloseNotes.addEventListener("click", () => setDrawer(null));
  drawerBackdrop.addEventListener("click", () => setDrawer(null));

  btnResetGuide.addEventListener("click", () => {
    const resetState = fieldGuide.reset();
    renderFieldGuideUI(resetState);
    showToast("Field Guide progress reset.");
  });

  // Stage HUD quick actions
  btnCropMode.addEventListener("click", () => {
    state.cropMode = state.cropMode === "reference" ? "full" : "reference";
    if (state.cropMode === "full") {
      state.compareSplit = null;
      compareSnapshot = null;
    }
    resetView();
  });

  btnCompareRef.addEventListener("click", () => {
    if (state.compareSplit === null) experiments.close();
    if (state.compareSplit !== null) {
      state.compareSplit = null;
      if (compareSnapshot !== null) {
        const snap = compareSnapshot;
        compareSnapshot = null;
        state.k = snap.k;
        state.a2 = snap.a2;
        state.view = { ...snap.view };
        state.universeId = snap.universeId;
        state.cropMode = snap.cropMode;
        refreshProbeAndUI(true, false);
        startAtlasRender();
        scheduleSettledTapestryRender();
      } else {
        syncControlStates();
        overlayDirty = true;
      }
      flushUrlHash();
      return;
    }

    // Snapshot active experiment so turning Compare Ref off restores it non-destructively!
    compareSnapshot = {
      k: state.k,
      a2: state.a2,
      view: { ...state.view },
      universeId: state.universeId,
      cropMode: state.cropMode,
    };

    if (!isReferenceTapestry(state.k, state.a2, state.view)) {
      state.k = REF_PRESET.k;
      state.a2 = 0;
      state.cropMode = "reference";
      state.view = {
        omMin: REF_OM_MIN,
        omMax: REF_OM_MAX,
        thMin: 0,
        thMax: 1,
      };
      refreshProbeAndUI(true, false);
      startAtlasRender();
      scheduleSettledTapestryRender();
    }

    state.compareSplit = 0.5;
    syncControlStates();
    overlayDirty = true;
    flushUrlHash();
  });

  compareSplitInput.addEventListener("input", () => {
    const v = Number(compareSplitInput.value);
    if (Number.isFinite(v)) {
      state.compareSplit = clamp(v, 0.05, 0.95);
      compareSplitReadout.textContent = `${Math.round(state.compareSplit * 100)}%`;
      overlayDirty = true;
      scheduleUrlHashSync();
    }
  });

  compareSplitInput.addEventListener("change", () => {
    flushUrlHash();
  });

  btnResetView.addEventListener("click", () => {
    resetView();
  });

  btnResetUniverse.addEventListener("click", () => {
    resetUniverse();
  });

  btnQuickBookmark.addEventListener("click", () => {
    saveMoment("");
  });

  btnQuickCopyLink.addEventListener("click", () => {
    void copyShareLink();
  });

  btnPinMode.addEventListener("click", () => {
    state.isLockedPin = !state.isLockedPin;
    syncControlStates();
    overlayDirty = true;
    scheduleUrlHashSync();
  });

  // Direct Control Dock sliders
  function settleSliders(): void {
    if (!isEngineReady() || !sliderNeedsSettle || sliderPointers.size) return;
    sliderNeedsSettle = false;
    scheduleSettledTapestryRender();
    if (tiltNeedsSettle) startAtlasRender();
    flushUrlHash();
  }

  function endSliderPointer(ev: PointerEvent): void {
    if (sliderPointers.delete(ev.pointerId)) queueMicrotask(settleSliders);
  }

  function endSliderDrag(): void {
    sliderPointers.clear();
    settleSliders();
  }

  for (const slider of [sliderPull, sliderTilt]) {
    slider.addEventListener("pointerdown", (ev) => {
      if (ev.button === 0) sliderPointers.set(ev.pointerId, slider);
    });
    slider.addEventListener("lostpointercapture", endSliderPointer);
    slider.addEventListener("change", () => {
      for (const [id, owner] of sliderPointers) {
        if (owner === slider) sliderPointers.delete(id);
      }
      settleSliders();
    });
  }
  window.addEventListener("pointerup", endSliderPointer, true);
  window.addEventListener("pointercancel", endSliderPointer, true);
  window.addEventListener("blur", endSliderDrag);

  sliderPull.addEventListener("input", () => {
    const nextK = sliderPull.valueAsNumber;
    if (!Number.isFinite(nextK) || nextK === state.k) return;
    state.k = clamp(nextK, ATLAS_K_MIN, ATLAS_K_MAX);
    probeRefreshPending = true;
    sliderNeedsSettle = true;
    scheduleInteractiveTapestryRender("slider");
    scheduleUrlHashSync();
  });

  sliderTilt.addEventListener("input", () => {
    const nextA2 = sliderTilt.valueAsNumber;
    if (!Number.isFinite(nextA2) || nextA2 === state.a2) return;
    if (!tiltNeedsSettle) {
      cancelAtlasRender();
    }
    state.a2 = clamp(nextA2, -0.45, 0.45);
    probeRefreshPending = true;
    sliderNeedsSettle = true;
    tiltNeedsSettle = true;
    tiltPreviewDirty = true;
    scheduleInteractiveTapestryRender("slider");
    scheduleUrlHashSync();
  });

  // Live Beat Probe controls
  btnPlayPause.addEventListener("click", () => {
    state.isPaused = !state.isPaused;
    syncControlStates();
    scheduleUrlHashSync();
  });

  btnStepBeat.addEventListener("click", () => {
    if (!isEngineReady()) return;
    flushPendingProbe();
    currentTwin = wasm.stepTwin(1);
    probesDirty = true;
  });

  btnNudgeTwin.addEventListener("click", () => {
    if (!isEngineReady()) return;
    flushPendingProbe();
    currentTwin = wasm.resetTwin(state.probeOmega, state.k, state.a2, TWIN_EPS0);
    probesDirty = true;
  });

  // Field Notes drawer actions
  noteComposeForm.addEventListener("submit", (ev) => {
    ev.preventDefault();
    saveMoment(noteInput.value);
    noteInput.value = "";
  });

  btnDrawerCopyLink.addEventListener("click", () => {
    void copyShareLink();
  });

  btnExportJson.addEventListener("click", () => {
    const json = dogfoodStore.exportJson(true);
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "phase-lock-field-notes.json";
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    showToast("Exported Team Field Notes JSON.");
  });

  // URL hash external navigation support
  window.addEventListener("hashchange", () => {
    if (!isEngineReady()) return;
    const hash = window.location.hash;
    experiments.close();
    const next = buildInitialState(hash);
    compareSnapshot = null;
    state.universeId = next.universeId;
    state.k = next.k;
    state.a2 = next.a2;
    state.view = next.view;
    state.probeOmega = next.probeOmega;
    state.cropMode = next.cropMode;
    state.mathLens = next.mathLens;
    state.isLockedPin = next.isLockedPin;
    state.compareSplit = next.compareSplit;
    state.isPaused = next.isPaused;

    refreshProbeAndUI(true, false);
    startAtlasRender();
    scheduleSettledTapestryRender();
    experiments.restore(hash);
  });

  // Cross-tab persistence sync via browser storage events
  const handleStorageSync = (ev: StorageEvent): void => {
    if (isDisposed) return;
    if (ev.key === null || ev.key === FIELD_GUIDE_STORAGE_KEY) {
      const synced = fieldGuide.syncFromStorage();
      renderFieldGuideUI(synced);
    }
    if (
      ev.key === null ||
      ev.key === BOOKMARKS_STORAGE_KEY ||
      ev.key.startsWith(BOOKMARK_ITEM_PREFIX)
    ) {
      renderBookmarksUI(dogfoodStore.syncFromStorage());
    }
  };
  window.addEventListener("storage", handleStorageSync);

  // Keyboard shortcuts + modal drawer Tab/Shift+Tab focus trap
  window.addEventListener("keydown", (ev: KeyboardEvent) => {
    if (state.activeDrawer !== null && ev.key === "Tab") {
      const activeDrawerEl =
        state.activeDrawer === "guide" ? drawerGuide : drawerNotes;
      const focusBounds = getDrawerFocusBounds(activeDrawerEl);
      if (!focusBounds) {
        ev.preventDefault();
        return;
      }
      const [first, last] = focusBounds;
      const activeEl = document.activeElement as HTMLElement | null;
      if (!activeEl || !activeDrawerEl.contains(activeEl)) {
        ev.preventDefault();
        (ev.shiftKey ? last : first).focus();
        return;
      }
      if (ev.shiftKey && activeEl === first) {
        ev.preventDefault();
        last.focus();
        return;
      }
      if (!ev.shiftKey && activeEl === last) {
        ev.preventDefault();
        first.focus();
        return;
      }
      return;
    }

    if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
    const target = ev.target;
    const isTypingTarget =
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLSelectElement ||
      (target instanceof HTMLInputElement && target.type !== "range") ||
      (target instanceof HTMLElement && target.isContentEditable);

    if (ev.key === "Escape") {
      if (state.activeDrawer !== null) {
        ev.preventDefault();
        setDrawer(null, true);
      }
      return;
    }

    if (isTypingTarget || (target instanceof Element && target.closest("#lab"))) return;
    const key = ev.key.toLowerCase();
    if (state.activeDrawer !== null && key !== "g" && key !== "n") return;

    if (ev.code === "Space") {
      if (target instanceof HTMLButtonElement) return;
      ev.preventDefault();
      state.isPaused = !state.isPaused;
      syncControlStates();
      scheduleUrlHashSync();
      return;
    }

    if (key === "m") {
      ev.preventDefault();
      state.mathLens = !state.mathLens;
      renderConceptCard();
      syncControlStates();
      overlayDirty = true;
      probesDirty = true;
      atlasDirty = true;
      scheduleUrlHashSync();
    } else if (key === "g") {
      ev.preventDefault();
      setDrawer(state.activeDrawer === "guide" ? null : "guide");
    } else if (key === "n") {
      ev.preventDefault();
      setDrawer(state.activeDrawer === "notes" ? null : "notes");
    } else if (key === "r") {
      ev.preventDefault();
      resetView();
    }
  });

  // Responsive canvas sizing via ResizeObserver
  let lastStageW = 0;
  let lastStageH = 0;
  let lastPixelRatio = 0;

  function syncCanvasSizes(triggerTapestryRender: boolean): void {
    if (!isEngineReady()) return;
    const stageRect = overlayCanvas.getBoundingClientRect();
    const sW = Math.max(
      1,
      stageRect.width > 1 ? stageRect.width : tapestryStage.clientWidth,
    );
    const sH = Math.max(
      1,
      stageRect.height > 1 ? stageRect.height : tapestryStage.clientHeight,
    );
    if (Math.abs(sW - lastStageW) > 0.25 || Math.abs(sH - lastStageH) > 0.25 || lastPixelRatio !== window.devicePixelRatio) {
      lastPixelRatio = window.devicePixelRatio;
      lastStageW = sW;
      lastStageH = sH;
      renderer.resize(sW, sH);
      overlayDirty = true;
      if (triggerTapestryRender) {
        scheduleSettledTapestryRender();
      }
    }

    const aRect = atlasCanvas.getBoundingClientRect();
    if (aRect && aRect.width > 1 && aRect.height > 1) {
      atlasPanel.resize(Math.round(aRect.width), Math.round(aRect.height));
      atlasDirty = true;
    }

    const bRect = beatClockCanvas.getBoundingClientRect();
    if (bRect && bRect.width > 1 && bRect.height > 1) {
      beatClock.resize(Math.round(bRect.width), Math.round(bRect.height));
      probesDirty = true;
    }

    const fRect = foldingCurveCanvas.getBoundingClientRect();
    if (fRect && fRect.width > 1 && fRect.height > 1) {
      foldingCurve.resize(Math.round(fRect.width), Math.round(fRect.height));
      probesDirty = true;
    }
  }

  const resizeObserver = new ResizeObserver(() => {
    syncCanvasSizes(true);
  });
  resizeObserver.observe(tapestryStage);
  if (atlasCanvas.parentElement) resizeObserver.observe(atlasCanvas.parentElement);
  if (beatClockCanvas.parentElement) {
    resizeObserver.observe(beatClockCanvas.parentElement);
  }
  if (foldingCurveCanvas.parentElement) {
    resizeObserver.observe(foldingCurveCanvas.parentElement);
  }

  const experiments = setupExperiments(wasm, {
    state,
    probe: () => currentProbe,
    prepare() {
      if (state.compareSplit !== null) btnCompareRef.click();
      flushPendingProbe();
      state.isLockedPin = true;
      if (experiments.mode === "build" && ensureOmegaVisibleInView(state.probeOmega)) {
        scheduleSettledTapestryRender();
      }
      syncControlStates();
      scheduleUrlHashSync();
    },
    visit(slice) {
      Object.assign(state, slice);
      state.cropMode = "full";
      const inEye = slice.probeOmega > .31 && slice.probeOmega < .39;
      state.view = inEye && experiments.mode === "predict"
        ? { omMin: .31, omMax: .39, thMin: 0, thMax: 1 }
        : { omMin: 0, omMax: 1, thMin: 0, thMax: 1 };
      state.isLockedPin = true;
      refreshProbeAndUI(true, false);
      startAtlasRender();
      scheduleSettledTapestryRender();
      flushUrlHash();
    },
    apply({ k, a2 }, moving) {
      const tiltChanged = state.a2 !== a2;
      state.k = k;
      state.a2 = a2;
      refreshProbeAndUI(true, false);
      if (moving) {
        if (tiltChanged) {
          if (!tiltNeedsSettle) cancelAtlasRender();
          tiltNeedsSettle = true;
          tiltPreviewDirty = true;
        }
        cancelScheduledRender();
        clearPreviewSettleTimer();
        renderer.scheduleMotion(wasm, k, a2, state.view, "slider");
      } else {
        startAtlasRender();
        scheduleSettledTapestryRender();
        flushUrlHash();
      }
    },
    share: () => void copyShareLink(),
    redraw() { overlayDirty = true; scheduleUrlHashSync(); },
    snapshot: () => renderer.snapshot(state.view),
  });
  requireEl("guide-predict").onclick = () => {
    setDrawer(null, false);
    experiments.predict();
  };

  // Initial synchronous UI sync & render kickoff
  syncCanvasSizes(false);
  renderFieldGuideUI(fieldGuide.getState());
  renderBookmarksUI();
  updateProbeUI(false);
  scheduleSettledTapestryRender();
  startAtlasRender();

  experiments.restore(location.hash);

  // Main animation & progressive refinement loop
  let lastFrameMs = performance.now();
  let beatAccumulatorSec = 0;
  let lastRefinementProgress = -1;

  function frame(nowMs: number): void {
    if (!isEngineReady()) {
      rafId = null;
      return;
    }

    const dtSec = clamp((nowMs - lastFrameMs) / 1000, 0, 0.1);
    lastFrameMs = nowMs;

    // Moving between displays can change DPR without resizing any CSS box.
    if (window.devicePixelRatio !== lastPixelRatio) syncCanvasSizes(true);
    flushPendingProbe();
    if (!state.activeDrawer) experiments.tick(dtSec);
    renderer.tickRefinement(wasm);
    const refinementProgress = renderer.getRefinementProgress();
    if (refinementProgress !== lastRefinementProgress) {
      lastRefinementProgress = refinementProgress;
      overlayDirty = true;
    }
    if (refinementProgress === 1 && liveStatusDot.classList.contains("is-refining")) {
      updateLiveStatusPill();
    }

    if (tiltPreviewDirty) {
      tiltPreviewDirty = false;
      atlasScrubber.preview(state.a2);
    }
    if (atlasRemainingRows > 0) {
      atlasRemainingRows = wasm.stepAtlas(ATLAS_FALLBACK_ROWS_PER_FRAME);
      if (atlasRemainingRows % 8 === 0) {
        const { width, height, doneRows, rgba } = wasm.getAtlasBuffers();
        presentExactAtlas({ width, height, doneRows, rgba: rgba.slice() });
      }
    }

    // 3. Live beat clock & twin-walker stepping when unpaused
    if (!state.isPaused && isEngineReady()) {
      pulsePhase = (pulsePhase + dtSec * 0.45) % 1;
      beatAccumulatorSec += dtSec;
      let steps = 0;
      while (beatAccumulatorSec >= BEAT_STEP_INTERVAL_SEC && steps < 4) {
        beatAccumulatorSec -= BEAT_STEP_INTERVAL_SEC;
        steps += 1;
      }
      if (steps > 0) {
        currentTwin = wasm.stepTwin(steps);
      }
      overlayDirty = true;
      probesDirty = true;
      atlasDirty = true;
    }

    // 4. Present canvases cleanly when dirty
    if (overlayDirty) {
      renderer.drawOverlay(getOverlayOptions());
      overlayDirty = false;
    }

    if (probesDirty) {
      beatClock.render(currentProbe, currentTwin, state.mathLens, pulsePhase);
      foldingCurve.render(currentProbe, currentTwin, state.mathLens);
      probesDirty = false;
    }

    if (atlasDirty && isEngineReady()) {
      atlasPanel.render(
        atlasFrame,
        state.probeOmega,
        state.k,
        ATLAS_K_MIN,
        ATLAS_K_MAX,
        state.mathLens,
        pulsePhase,
        atlasCriticalPull,
      );
      atlasDirty = false;
    }

    if (isEngineReady()) {
      rafId = window.requestAnimationFrame(frame);
    } else {
      rafId = null;
    }
  }

  rafId = window.requestAnimationFrame(frame);

  // Clean teardown on page unload — stop RAF & timers BEFORE disposing WASM so reload throws zero errors!
  window.addEventListener("beforeunload", () => {
    isDisposed = true;
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    cancelScheduledRender();
    clearPreviewSettleTimer();
    if (hashDebounceTimer !== null) {
      window.clearTimeout(hashDebounceTimer);
      hashDebounceTimer = null;
    }
    if (toastTimer !== null) {
      window.clearTimeout(toastTimer);
      toastTimer = null;
    }
    window.removeEventListener("storage", handleStorageSync);
    window.removeEventListener("pointerup", endSliderPointer, true);
    window.removeEventListener("pointercancel", endSliderPointer, true);
    window.removeEventListener("blur", endSliderDrag);
    atlasScrubber.cancel();
    resizeObserver.disconnect();
    stageGesture.destroy();
    atlasPanel.destroy();
    atlasWorker.destroy();
    renderer.destroy();
    wasm.dispose();
  });
}

void boot();
