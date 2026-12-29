import { pipeline, env } from "./vendor/transformers.min.js";
import { windows, normalizeSegments } from "./shared.js";

env.allowLocalModels = false;
env.backends.onnx.wasm.wasmPaths = new URL("./vendor/", self.location.href).href;
env.backends.onnx.wasm.numThreads = 1;
env.backends.onnx.wasm.proxy = false;
const revisions = {
  tiny: "5332fcc35e32a33b86612b9a57a89be7906102b1",
  base: "64da57285918e20ea79ea5c88eed7197933abaa8"
};
let asr, current;
async function load(model) {
  if (asr && current === model) return;
  if (!Object.hasOwn(revisions, model)) throw Error("Unsupported model");
  if (asr) await asr.dispose();
  asr = null;
  const files = new Map();
  self.postMessage({type:"load", bytes:0});
  asr = await pipeline("automatic-speech-recognition", "Xenova/whisper-" + model, {
    dtype:"q8", device:"wasm", revision:revisions[model],
    progress_callback(info) {
      if (info.status !== "progress") return;
      files.set(info.file, info.loaded || 0);
      const bytes = [...files.values()].reduce((n,b) => n+b,0);
      self.postMessage({type:"load", bytes});
    },
  });
  current = model;
}
self.onmessage = async ({data:{audio,model,language}}) => {
  let stage = "load";
  try {
    await load(model);
    stage = "recognition";
    const segments = [];
    for (const {start,end} of windows(audio)) {
      self.postMessage({type:"progress", seconds:start/16000});
      const part = audio.subarray(start, end);
      if (!part.some(x => Math.abs(x) > 0.0001)) continue;
      const result = await asr(part, {
        return_timestamps:true,task:"transcribe", ...(language ? {language} : {}),
        do_sample:false
      });
      const lines = normalizeSegments(result,start/16000,end/16000);
      segments.push(...lines);
      self.postMessage({type:"partial", seconds:end/16000, lines});
    }
    self.postMessage({type:"complete",segments});
  } catch (err) {
    self.postMessage({type:"error", stage, message:String(err?.message || err).split('?')[0].slice(0,150)});
  }
};
