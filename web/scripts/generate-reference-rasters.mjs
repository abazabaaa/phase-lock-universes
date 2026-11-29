import { createHash } from "node:crypto";
import { access, readFile, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import { isMainThread, Worker, workerData } from "node:worker_threads";
import { gzipSync } from "node:zlib";

const script = new URL(import.meta.url);
const outputDir = new URL("../public/wasm/", script);
const cacheStamp = new URL("../../target/reference-rasters.sha256", script);
const tapestryAsset = new URL("reference-tapestry.bin", outputDir);
const atlasAsset = (index) => new URL(`reference-atlas-${index}.bin`, outputDir);

async function atomicWrite(output, contents) {
  const temporary = new URL(`${output.href}.${process.pid}.tmp`);
  try {
    await writeFile(temporary, contents);
    await rename(temporary, output);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function withEngine(module, render) {
  const { exports: engine } = await WebAssembly.instantiate(module);
  const handle = engine.engine_create();
  if (!handle) throw new Error("Could not initialize the reference raster engine");
  try {
    await render(engine, handle);
  } finally {
    engine.engine_destroy(handle);
  }
}

async function writeRaster(output, engine, width, height, pixelPointer, length) {
  if (length !== width * height * 4) throw new Error(`Unexpected raster byte count for ${output.pathname}`);
  const pixels = Buffer.from(engine.memory.buffer, pixelPointer >>> 0, length);
  await atomicWrite(output, gzipSync(pixels, { level: 4 }));
}

async function renderTapestry(module, config) {
  const { k, a2, omMin, omMax, thMin, thMax, width, height, nTrans, nPlot } = config;
  await withEngine(module, async (engine, handle) => {
    engine.tapestry_compute(handle, k, a2, omMin, omMax, thMin, thMax, width, height, nTrans, nPlot);
    await writeRaster(tapestryAsset, engine, width, height, engine.tapestry_rgba_ptr(handle), engine.tapestry_rgba_len(handle));
  });
}

async function renderAtlasBatch({ module, indexes, config }) {
  const { width, height, kMin, kMax } = config.params;
  await withEngine(module, async (engine, handle) => {
    for (const index of indexes) {
      const a2 = (index + config.minTiltStep) / config.tiltScale;
      engine.atlas_compute(handle, a2, width, height, kMin, kMax);
      await writeRaster(atlasAsset(index), engine, width, height, engine.atlas_rgba_ptr(handle), engine.atlas_rgba_len(handle));
    }
  });
}

async function renderAtlases(module, count, config) {
  const available = os.availableParallelism?.() ?? os.cpus().length;
  const workerCount = Math.min(8, Math.max(1, available - 1), count);
  const batches = Array.from({ length: workerCount }, () => []);
  for (let index = 0; index < count; index += 1) {
    batches[index % workerCount].push(index);
  }
  await Promise.all(batches.map((indexes) => new Promise((resolve, reject) => {
    const worker = new Worker(script, { workerData: { module, indexes, config } });
    worker.once("error", reject);
    worker.once("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`Atlas raster worker exited with code ${code}`));
    });
  })));
}

async function build() {
  const [tapestryJson, atlasJson, wasm, source] = await Promise.all([
    readFile(new URL("../src/referenceTapestry.json", script)),
    readFile(new URL("../src/referenceAtlas.json", script)),
    readFile(new URL("circle_wasm.wasm", outputDir)),
    readFile(script),
  ]);
  const atlas = JSON.parse(atlasJson);
  const count = atlas.maxTiltStep - atlas.minTiltStep + 1;
  const outputs = [tapestryAsset, ...Array.from({ length: count }, (_, index) => atlasAsset(index))];

  const hash = createHash("sha256").update(wasm).update(source).update(tapestryJson).update(atlasJson).digest("hex");
  const currentStamp = await readFile(cacheStamp, "utf8").catch(() => null);
  if (currentStamp === hash) {
    const allPresent = await Promise.all(outputs.map((url) => access(url).then(() => true, () => false)));
    if (allPresent.every(Boolean)) return;
  }

  const module = await WebAssembly.compile(wasm);
  await Promise.all([renderTapestry(module, JSON.parse(tapestryJson)), renderAtlases(module, count, atlas)]);
  await atomicWrite(cacheStamp, hash);
}

if (isMainThread) await build();
else await renderAtlasBatch(workerData);
