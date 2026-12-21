const files = ASSET_MAP
const prefix = 'voice:' + self.registration.scope
const version = prefix + 'BUILD_ID'
async function verified(name) {
  const response = await fetch(name, { cache: 'no-store' })
  if (!response.ok) throw Error('Download failed')
  if (!(await matches(response.clone(), name)))
    throw Error('Asset verification failed')
  return response
}
async function matches(response, name) {
  const hash = await crypto.subtle.digest(
    'SHA-256',
    await response.arrayBuffer(),
  )
  const hex = Array.from(new Uint8Array(hash), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')
  return hex === files[name]
}
self.oninstall = (event) =>
  event.waitUntil(
    (async () => {
      const cache = await caches.open(version)
      for (const name of Object.keys(files)) {
        if (name.endsWith('.tar.gz') || name.startsWith('whisper/')) {
          // Carry forward verified model files across UI-only upgrades.
          const old = await caches.match(new URL(name, self.registration.scope))
          if (old && (await matches(old.clone(), name)))
            await cache.put(name, old)
          continue
        }
        await cache.put(name, await verified(name))
      }
    })(),
  )
self.onactivate = (event) =>
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) {
        if (key.startsWith(prefix) && key !== version) await caches.delete(key)
      }
      await self.clients.claim()
    })(),
  )
self.onfetch = (event) => {
  const url = event.request.url
  if (
    !url.startsWith(self.registration.scope) ||
    event.request.method !== 'GET'
  )
    return
  const name =
    url.slice(self.registration.scope.length).split('?')[0] || 'index.html'
  if (!Object.hasOwn(files, name)) return
  event.respondWith(
    (async () => {
      const cache = await caches.open(version)
      const hit = await cache.match(name)
      if (hit && !url.includes('?repair')) return hit
      const fresh = await verified(name)
      try {
        await cache.put(name, fresh.clone())
      } catch {}
      return fresh
    })(),
  )
}
