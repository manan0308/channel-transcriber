// Register early for offline reloads. No model or runtime is fetched here.
export const shell = (async () => {
  if (!('serviceWorker' in navigator) || !window.isSecureContext) return
  try {
    await navigator.serviceWorker.register('./sw.js', { scope: './', updateViaCache: 'none' })
    await navigator.serviceWorker.ready
    if (!navigator.serviceWorker.controller) {
      await new Promise(resolve => navigator.serviceWorker.addEventListener('controllerchange', resolve, {once:true}))
    }
  } catch { /* Browsers without storage access can still transcribe in this tab. */ }
})()

export const prepare = () => Promise.race([shell, new Promise(resolve => setTimeout(resolve, 4000))])

export async function cached(app, repo, revision) {
  const required = ['config.json','tokenizer.json','tokenizer_config.json','preprocessor_config.json',
    'generation_config.json','onnx/decoder_model_merged_quantized.onnx','onnx/encoder_model_quantized.onnx']
  const base = 'https://huggingface.co/' + repo + '/resolve/' + revision + '/'
  let model = false
  try {
    const cache = await caches.open('transformers-cache')
    const keys = new Set((await cache.keys()).map(request => request.url))
    model = required.every(name => keys.has(base + name))
    if (model && navigator.serviceWorker?.controller) {
      const prefix = app + '-app-' + new URL('./', location.href).href + '-'
      const assets = new Set()
      for (const key of (await caches.keys()).filter(key => key.startsWith(prefix))) {
        for (const entry of await (await caches.open(key)).keys()) assets.add(entry.url.split('/').pop())
      }
      return { model, offline: ['app.js','transformers.min.js','ort-wasm-simd-threaded.jsep.mjs',
        'ort-wasm-simd-threaded.jsep.wasm'].every(file => assets.has(file)) }
    }
  } catch { /* Private tabs can restrict Cache Storage. */ }
  return { model, offline: false }
}
