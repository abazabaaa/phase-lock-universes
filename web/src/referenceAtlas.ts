import type { AtlasFrame } from "./atlasWorkerClient";
import atlasConfig from "./referenceAtlas.json";
import { loadRasterAsset } from "./referenceRaster";
import type { AtlasParams } from "./wasmBridge";

export const REFERENCE_ATLAS: Readonly<Required<AtlasParams>> = atlasConfig.params;
/** Most Atlas frames that each in-memory frame cache keeps. */
export const ATLAS_FRAME_CACHE_SIZE = 8;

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

async function loadAtlasRaster(assetBase: string, index: number, signal?: AbortSignal): Promise<AtlasFrame | null> {
  const { width, height } = REFERENCE_ATLAS;
  const rgba = await loadRasterAsset(`${assetBase}wasm/reference-atlas-${index}.bin`, width * height * 4, signal);
  return rgba && { width, height, doneRows: height, rgba };
}

export async function loadReferenceAtlas(
  assetBase: string,
  params: AtlasParams,
  signal?: AbortSignal,
): Promise<AtlasFrame | null> {
  const index = getPrecomputedAtlasIndex(params);
  return index === null ? null : loadAtlasRaster(assetBase, index, signal);
}

/** Blend the cached Atlas rasters surrounding a fine slider step during a drag. */
export function createAtlasScrubber(assetBase: string): {
  preview(a2: number): Promise<AtlasFrame | null>;
  cancel(): void;
} {
  const cache = new Map<number, AtlasFrame>();
  const loads = new Map<number, { abort: AbortController; frame: Promise<AtlasFrame | null> }>();
  let revision = 0;

  function getOrLoad(step: number): Promise<AtlasFrame | null> {
    const cached = cache.get(step);
    if (cached) {
      cache.delete(step);
      cache.set(step, cached);
      return Promise.resolve(cached);
    }
    const pending = loads.get(step);
    if (pending) return pending.frame;

    const abort = new AbortController();
    const frame = loadAtlasRaster(assetBase, step - minTiltStep, abort.signal).then((loaded) => {
      // Every path that drops a load from `loads` also aborts it.
      if (abort.signal.aborted) return null;
      loads.delete(step);
      if (loaded) {
        cache.set(step, loaded);
        if (cache.size > ATLAS_FRAME_CACHE_SIZE) cache.delete(cache.keys().next().value!);
      }
      return loaded;
    });
    loads.set(step, { abort, frame });
    return frame;
  }

  function sample(lower: AtlasFrame | null | undefined, upper: AtlasFrame | null | undefined, fraction: number) {
    if (!lower || !upper || lower === upper) return lower ?? upper ?? null;
    const from = lower.rgba;
    const to = upper.rgba;
    const rgba = new Uint8ClampedArray(from.length);
    for (let i = 0; i < rgba.length; i += 1) {
      rgba[i] = from[i]! + (to[i]! - from[i]!) * fraction;
    }
    return { ...lower, rgba };
  }

  return {
    async preview(a2) {
      if (!Number.isFinite(a2)) return null;
      const current = ++revision;
      // Snap exact steps first: 0.29 * 100 is 28.999999999999996, not 29.
      const step = exactTiltStep(a2) ?? Math.max(minTiltStep, Math.min(maxTiltStep, a2 * tiltScale));
      const low = Math.floor(step);
      const high = Math.ceil(step);
      const fraction = step - low;
      for (const [index, request] of loads) {
        if (index !== low && index !== high) {
          loads.delete(index);
          request.abort.abort();
        }
      }

      const lower = getOrLoad(low);
      const upper = getOrLoad(high);
      const cached = sample(cache.get(low), cache.get(high), fraction);
      if (cached) return cached;

      const [lowerFrame, upperFrame] = await Promise.all([lower, upper]);
      return current === revision ? sample(lowerFrame, upperFrame, fraction) : null;
    },
    cancel() {
      revision += 1;
      for (const { abort } of loads.values()) abort.abort();
      loads.clear();
    },
  };
}
