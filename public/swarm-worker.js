// Only handle media requests for this page's random playback token.
self.addEventListener('install', e => e.waitUntil(self.skipWaiting()))
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()))
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url)
  const match = /^\/__swarm\/([a-f0-9-]{36})\/(\d{1,15})\.(mp4|webm)$/.exec(url.pathname)
  if (url.origin === self.location.origin && match && e.request.destination === 'video') {
    e.respondWith(stream(e, match[1], Number(match[2]), match[3]))
  }
})

async function stream(event, token, size, ext) {
  const client = await self.clients.get(event.clientId)
  if (!client) return new Response(null, {status: 410})
  const range = event.request.headers.get('Range')
  const parts = range && /^bytes=(\d*)-(\d*)$/.exec(range)
  const start = !parts ? 0 : parts[1] ? Number(parts[1]) : Math.max(0, size - Number(parts[2]))
  const end = parts?.[1] && parts[2] ? Math.min(size - 1, Number(parts[2])) : size - 1
  if ((range && !parts) || start > end) return new Response(null, {
    status: 416, headers: {'Content-Range': 'bytes */' + size}
  })
  const headers = {
    'Accept-Ranges': 'bytes', 'Content-Type': 'video/' + ext,
    'Content-Length': String(end - start + 1), 'Cache-Control': 'no-store'
  }
  if (range) headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size
  let pos = start, stop
  const body = new ReadableStream({
    pull(controller) {
      return new Promise(resolve => {
        const {port1, port2} = new MessageChannel()
        const timer = setTimeout(() => finish(null), 30000)
        function finish(data, cancel) {
          clearTimeout(timer)
          port1.close()
          stop = null
          if (!cancel) {
            if (!data?.length) controller.error(Error('Missing block'))
            else {
              controller.enqueue(data)
              pos += data.length
              if (pos > end) controller.close()
            }
          }
          resolve()
        }
        stop = () => finish(null, true)
        port1.onmessage = e => finish(e.data)
        client.postMessage({type:'swarm-read', token, pos, end}, [port2])
      })
    },
    cancel() { stop?.() }
  })
  return new Response(body, {status: range ? 206 : 200, headers})
}
