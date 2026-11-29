/** Decode a build-generated RGBA raster without exposing a partial frame. */
export async function loadRasterAsset(
  url: string,
  byteLength: number,
  signal?: AbortSignal,
): Promise<Uint8ClampedArray<ArrayBuffer> | null> {
  if (typeof DecompressionStream !== "function") return null;
  try {
    const response = await fetch(url, { signal });
    if (!response.ok || !response.body) return null;
    const decoded = response.body.pipeThrough(new DecompressionStream("gzip"));
    const pixels = await new Response(decoded).arrayBuffer();
    return pixels.byteLength === byteLength ? new Uint8ClampedArray(pixels) : null;
  } catch {
    return null;
  }
}
