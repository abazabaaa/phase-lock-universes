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
