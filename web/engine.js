import { pipeline, env, Tensor } from "./vendor/transformers.min.js";
import { windows, normalizeSegments, revisions, likelyLanguage } from "./shared.js";

env.allowLocalModels = false;
env.backends.onnx.wasm.wasmPaths = new URL("./vendor/", self.location.href).href;
env.backends.onnx.wasm.numThreads = 1;
env.backends.onnx.wasm.proxy = false;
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
// Transformers.js 3.8 defaults to English when no language is set. Query
// the first voiced window once per file so auto-detect works on multilingual batches.
async function detectLanguage(clip) {
  const { input_features } = await asr.processor(clip);
  const config = asr.model.generation_config;
  const decoder_input_ids = new Tensor("int64", BigInt64Array.of(BigInt(config.decoder_start_token_id)), [1,1]);
  const { logits } = await asr.model({ input_features, decoder_input_ids });
  return likelyLanguage(logits.data, config.lang_to_id);
}
self.onmessage = async ({data:{audio,model,language}}) => {
  let stage = "load";
  try {
    await load(model);
    stage = "recognition";
    let detected = language;
    const segments = [];
    for (const {start,end} of windows(audio)) {
      self.postMessage({type:"progress", seconds:start/16000});
      const part = audio.subarray(start, end);
      if (!part.some(x => Math.abs(x) > 0.0001)) continue;
      if (!detected) detected = await detectLanguage(part);
      const result = await asr(part, {
        return_timestamps:true,task:"transcribe", language:detected,
        do_sample:false
      });
      const lines = normalizeSegments(result,start/16000,end/16000);
      segments.push(...lines);
      self.postMessage({type:"partial", seconds:end/16000, lines});
    }
    self.postMessage({type:"complete",segments,language:detected});
  } catch (err) {
    self.postMessage({type:"error", stage, message:String(err?.message || err).split('?')[0].slice(0,150)});
  }
};
