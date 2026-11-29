import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { gzipSync } from "node:zlib";

const outputDir = new URL("../public/wasm/", import.meta.url);
const config = JSON.parse(await readFile(new URL("../src/referenceTapestry.json", import.meta.url), "utf8"));
const wasm = await readFile(new URL("circle_wasm.wasm", outputDir));
const { instance } = await WebAssembly.instantiate(wasm);
const engine = instance.exports;
const handle = engine.engine_create();
if (!handle) throw new Error("Could not initialize the reference tapestry engine");

let compressed;
try {
  const { k, a2, omMin, omMax, thMin, thMax, width, height, nTrans, nPlot } = config;
  engine.tapestry_compute(handle, k, a2, omMin, omMax, thMin, thMax, width, height, nTrans, nPlot);
  const length = engine.tapestry_rgba_len(handle) >>> 0;
  if (length !== width * height * 4) throw new Error("Unexpected reference tapestry byte count");
  const pixels = Buffer.from(engine.memory.buffer, engine.tapestry_rgba_ptr(handle) >>> 0, length);
  compressed = gzipSync(pixels, { level: 4 });
} finally {
  engine.engine_destroy(handle);
}

const output = new URL("reference-tapestry.bin", outputDir);
const temporary = new URL(`reference-tapestry.${process.pid}.tmp`, outputDir);
try {
  await writeFile(temporary, compressed);
  await rename(temporary, output);
} finally {
  await rm(temporary, { force: true });
}
