import { mkdir, cp, copyFile, readFile } from "node:fs/promises";
import { resolve, join } from "node:path";

const output = resolve(process.argv[2] || 'web-dist');
const vendor = join(output, "vendor");
await mkdir(vendor, {recursive:true});
await cp("web", output, {recursive:true});
for (const file of ["transformers.min.js", "ort-wasm-simd-threaded.jsep.mjs", "ort-wasm-simd-threaded.jsep.wasm"]) {
  await copyFile("node_modules/@huggingface/transformers/dist/" + file, join(vendor, file));
}
await copyFile("node_modules/fflate/esm/browser.js", join(vendor, "fflate.js"));
await copyFile("node_modules/fflate/LICENSE", join(vendor, "fflate-license.txt"));
await copyFile("node_modules/@huggingface/transformers/LICENSE", join(vendor, "transformers-license.txt"));
await copyFile("LICENSE",join(output, "license.txt"));
const ort = JSON.parse(await readFile("node_modules/onnxruntime-web/package.json"));
console.log("Static app built at", output, "with ONNX Runtime Web", ort.version);
