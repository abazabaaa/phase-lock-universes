import type { AtlasFrame } from "./atlasWorkerClient";
import atlasConfig from "./referenceAtlas.json";
import { loadRasterAsset } from "./referenceRaster";
import type { AtlasParams } from "./wasmBridge";

export const REFERENCE_ATLAS: Readonly<Required<AtlasParams>> = atlasConfig.params;

function getPrecomputedAtlasIndex(params: AtlasParams): number | null {
  const reference = REFERENCE_ATLAS;
  if (params.width !== reference.width || params.height !== reference.height ||
    (params.kMin ?? 0) !== reference.kMin || (params.kMax ?? 3.2) !== reference.kMax) {
    return null;
  }
  const { tiltScale, minTiltStep, maxTiltStep } = atlasConfig;
  const step = Math.round(params.a2 * tiltScale);
  return step >= minTiltStep && step <= maxTiltStep && params.a2 === step / tiltScale
    ? step - minTiltStep
    : null;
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

/** Blend the cached Atlas rasters surrounding a fine slider step during a drag. */
export function createAtlasScrubber(assetBase: string): {
  preview(a2: number): Promise<AtlasFrame | null>;
  cancel(): void;
} {
  type PendingAnchor = { abort: AbortController; frame: Promise<AtlasFrame | null> };
  const { tiltScale, minTiltStep, maxTiltStep } = atlasConfig;
  const cache = new Map<number, AtlasFrame>();
  const loads = new Map<number, PendingAnchor>();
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
    const framePromise = loadReferenceAtlas(
      assetBase,
      { ...REFERENCE_ATLAS, a2: step / tiltScale },
      abort.signal,
    ).then((frame) => {
      if (loads.get(step) !== request) return null;
      loads.delete(step);
      if (frame) {
        cache.set(step, frame);
        if (cache.size > 8) {
          const oldest = cache.keys().next();
          if (!oldest.done) cache.delete(oldest.value);
        }
      }
      return frame;
    });
    const request: PendingAnchor = { abort, frame: framePromise };
    loads.set(step, request);
    return request.frame;
  }

  function sample(lower: AtlasFrame | null, upper: AtlasFrame | null, fraction: number): AtlasFrame | null {
    if (!lower || !upper || lower === upper) return lower ?? upper;
    const rgba = new Uint8ClampedArray(lower.rgba.length);
    for (let i = 0; i < rgba.length; i += 1) {
      rgba[i] = lower.rgba[i]! + (upper.rgba[i]! - lower.rgba[i]!) * fraction;
    }
    return { ...lower, rgba };
  }

  return {
    async preview(a2) {
      if (!Number.isFinite(a2)) return null;
      const current = ++revision;
      const scaled = Math.max(minTiltStep, Math.min(maxTiltStep, a2 * tiltScale));
      const nearest = Math.round(scaled);
      const step = a2 === nearest / tiltScale ? nearest : scaled;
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
      const upper = high === low ? lower : getOrLoad(high);
      const cached = sample(cache.get(low) ?? null, cache.get(high) ?? null, fraction);
      if (cached) return cached;

      const frames = await Promise.all([lower, upper]);
      return current === revision ? sample(frames[0], frames[1], fraction) : null;
    },
    cancel() {
      revision += 1;
      for (const { abort } of loads.values()) abort.abort();
      loads.clear();
    },
  };
}
