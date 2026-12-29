// Cache only this app's exact static URLs. The model library manages its own
// cache. Recordings, app state and transcript exports never enter this cache.
const scope = self.registration.scope
const app = '__APP__'
const prefix = app + '-app-' + scope + '-'
const shellId = prefix + 'shell-__SHELL_ID__'
const runtimeId = prefix + 'runtime-__RUNTIME_ID__'
const url = file => new URL(file, scope).href
const shell = __SHELL_FILES__.map(file => file === 'index.html' ? scope : url(file))
const runtime = __RUNTIME_FILES__.map(url)
const requests = files => files.map(src => new Request(src, { cache: 'reload' }))

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const names = (await caches.keys()).filter(name => name.startsWith(prefix))
    const shellCache = await caches.open(shellId)
    await shellCache.addAll(requests(shell))
    // Keep previously installed speech engines usable through upgrades.
    // A first-time visitor downloads this large runtime only after choosing it.
    if (!names.includes(runtimeId)) {
      for (const old of names) {
        const cache = await caches.open(old)
        if ((await cache.keys()).some(request => request.url.endsWith('.wasm'))) {
          const next = await caches.open(runtimeId)
          await next.addAll(requests(runtime))
          break
        }
      }
    }
    await self.skipWaiting()
  })())
})
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const stale = (await caches.keys()).filter(name =>
      name.startsWith(prefix) && name !== shellId && name !== runtimeId)
    await Promise.all(stale.map(name => caches.delete(name)))
    await self.clients.claim()
  })())
})
self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return
  const path = new URL(event.request.url)
  if (path.origin !== self.location.origin) return
  path.search = ''
  const key = path.href === url('index.html') ? scope : path.href
  const id = shell.includes(key) ? shellId : runtime.includes(key) ? runtimeId : null
  if (!id) return
  event.respondWith((async () => {
    const cache = await caches.open(id)
    const saved = await cache.match(key)
    if (saved) return saved
    const response = await fetch(event.request)
    if (response.ok) {
      try { await cache.put(key, response.clone()) } catch { /* Limited browser storage. */ }
    }
    return response
  })())
})
