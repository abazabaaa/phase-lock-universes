import type { AtlasFrame } from "./atlasWorkerClient";
import atlasConfig from "./referenceAtlas.json";
import { loadRasterAsset } from "./referenceRaster";
import type { AtlasParams } from "./wasmBridge";

export const REFERENCE_ATLAS: Readonly<Required<AtlasParams>> = atlasConfig.params;
const ATLAS_FRAME_CACHE_SIZE = 8;

const { tiltScale, minTiltStep, maxTiltStep } = atlasConfig;

/** The precomputed tilt step that is exactly `a2`, or null between steps and out of range. */
function exactTiltStep(a2: number): number | null {
  const step = Math.round(a2 * tiltScale);
  return step >= minTiltStep && step <= maxTiltStep && a2 === step / tiltScale ? step : null;
}

function getPrecomputedAtlasIndex(params: AtlasParams): number | null {
  const reference = REFERENCE_ATLAS;
  if (params.width !== reference.width || params.height !== reference.height ||
    (params.kMin ?? 0) !== reference.kMin || (params.kMax ?? 3.2) !== reference.kMax) {
    return null;
  }
  const step = exactTiltStep(params.a2);
  return step === null ? null : step - minTiltStep;
}

export function hasPrecomputedAtlas(params: AtlasParams): boolean {
  return getPrecomputedAtlasIndex(params) !== null;
}

export async function loadReferenceAtlas(
  assetBase: string,
  params: AtlasParams,
  signal?: AbortSignal,
): Promise<AtlasFrame | null> {
  const index = getPrecomputedAtlasIndex(params);
  if (index === null) return null;
  const { width, height } = REFERENCE_ATLAS;
  const rgba = await loadRasterAsset(`${assetBase}wasm/reference-atlas-${index}.bin`, width * height * 4, signal);
  return rgba && { width, height, doneRows: height, rgba };
}

/** Preview and release share decoded anchors and in-flight requests. */
export function createAtlasScrubber(assetBase: string, present: (frame: AtlasFrame, tilt: number) => void) {
  const cache = new Map<number, AtlasFrame>();
  const missing = new Set<number>();
  const loads = new Map<number, { abort: AbortController; frame: Promise<AtlasFrame | null> }>();
  let wanted = 0;
  let batch: { step: number; canPresent: boolean } | null = null;

  function cached(step: number): AtlasFrame | undefined {
    const frame = cache.get(step);
    if (frame) {
      cache.delete(step);
      cache.set(step, frame);
    }
    return frame;
  }

  function getOrLoad(step: number): Promise<AtlasFrame | null> {
    const hit = cached(step);
    if (hit || missing.has(step)) return Promise.resolve(hit ?? null);
    const pending = loads.get(step);
    if (pending) return pending.frame;

    const abort = new AbortController();
    const frame = loadReferenceAtlas(assetBase, { ...REFERENCE_ATLAS, a2: step / tiltScale }, abort.signal).then((loaded) => {
      if (abort.signal.aborted) return null;
      loads.delete(step);
      if (loaded) {
        cache.set(step, loaded);
        if (cache.size > ATLAS_FRAME_CACHE_SIZE) cache.delete(cache.keys().next().value!);
      } else {
        missing.add(step);
      }
      return loaded;
    });
    loads.set(step, { abort, frame });
    return frame;
  }

  function show(step: number): boolean {
    const low = Math.floor(step);
    const lower = cached(low);
    const upper = cached(Math.ceil(step));
    if (lower && upper) {
      if (lower === upper) {
        present(lower, low / tiltScale);
      } else {
        const rgba = new Uint8ClampedArray(lower.rgba.length);
        const fraction = step - low;
        for (let i = 0; i < rgba.length; i++) {
          rgba[i] = lower.rgba[i]! + (upper.rgba[i]! - lower.rgba[i]!) * fraction;
        }
        present({ ...lower, rgba }, step / tiltScale);
      }
      return true;
    }
    const nearLower = step - low <= 0.5;
    const nearest = nearLower ? lower : upper;
    if (nearest) present(nearest, (nearLower ? low : Math.ceil(step)) / tiltScale);
    return !!nearest;
  }

  // Finish at most one pair at a time. Coalesce intervening inputs to the newest
  // tilt so a fast sweep still shows completed frames on a slow connection.
  function loadWanted(): void {
    const low = Math.floor(wanted);
    const high = Math.ceil(wanted);
    const needsLoad = (step: number) => !cache.has(step) && !missing.has(step);
    if (batch || (!needsLoad(low) && !needsLoad(high))) return;

    const current = { step: wanted, canPresent: true };
    batch = current;
    void Promise.all([getOrLoad(low), getOrLoad(high)]).then(() => {
      if (batch !== current) return;
      batch = null;
      const passedPair = high < Math.floor(wanted) || low > Math.ceil(wanted);
      if (!show(wanted) && passedPair && current.canPresent && cache.has(low) && cache.has(high)) {
        show(current.step);
      }
      loadWanted();
    });
  }

  return {
    preview(a2: number): void {
      if (!Number.isFinite(a2)) return;
      const step = exactTiltStep(a2) ?? Math.max(minTiltStep, Math.min(maxTiltStep, a2 * tiltScale));
      const shown = show(step);
      if (batch && (shown || (step - wanted) * (wanted - batch.step) < 0)) {
        // A newer frame or a reversal takes precedence over the in-flight preview.
        batch.canPresent = false;
      }
      wanted = step;
      loadWanted();
    },
    exact(a2: number): Promise<AtlasFrame | null> {
      const step = exactTiltStep(a2);
      return step === null ? Promise.resolve(null) : getOrLoad(step);
    },
    cancel(keepA2?: number): void {
      batch = null;
      const keep = keepA2 === undefined ? null : exactTiltStep(keepA2);
      for (const [step, request] of loads) {
        if (step === keep) continue;
        loads.delete(step);
        request.abort.abort();
      }
    },
  };
}
