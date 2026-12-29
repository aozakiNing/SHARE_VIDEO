export function fileURL(id, file) {
  const ext = file.name.split('.').pop().toLowerCase()
  if (!['mp4','webm','svpack'].includes(ext) || !file.size || file.size >= 1e15) throw Error('请选择 MP4、WebM 或 SVPACK 视频')
  if (!globalThis.isSecureContext) throw Error('请使用 HTTPS 或 localhost')
  return 'p2p:' + id + ':' + crypto.randomUUID().replaceAll('-', '') + ':' + file.size + ':' + ext
}

export async function mountStream(engine, ext, signal) {
  const BLOCK = engine.blockSize
  const sw = navigator.serviceWorker
  if (!sw) throw Error('观看本地共享需要 HTTPS 和 Service Worker')
  if (sw.controller && new URL(sw.controller.scriptURL).pathname !== '/swarm-worker.js')
    throw Error('当前站点已有其他 Service Worker，请先整合视频路由')
  await sw.register('/swarm-worker.js')
  await sw.ready
  if (!sw.controller) await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('请刷新页面后重新加入')), 6000)
    sw.addEventListener('controllerchange', () => { clearTimeout(timer); resolve() }, {once:true})
  })
  const token = crypto.randomUUID()
  sw.addEventListener('message', async e => {
    const { type, token: key, pos, end } = e.data || {}
    if (type !== 'swarm-read' || key !== token || e.source !== sw.controller) return
    const i = Math.floor(pos / BLOCK)
    const pending = engine.read(i)
    for (let j = i + 1; j <= i + 4 && j * BLOCK < engine.size; j++)
      engine.read(j, false).catch(() => {})
    try {
      const bytes = await pending
      const data = bytes.slice(pos % BLOCK, end + 1 - i * BLOCK)
      e.ports[0].postMessage(data, [data.buffer])
    } catch { e.ports[0].postMessage(null) }
  }, {signal})
  return '/__swarm/' + token + '/' + engine.size + '.' + ext
}

// Quick mismatch check for watch-along mode, not a full-file integrity proof.
// Only the sample digest and size are shared, never the file contents.
export async function sameFileURL(id, file) {
  if (/\.svpack$/i.test(file.name)) throw Error('同片同步请使用普通 MP4 或 WebM')
  const [, , , size, ext] = fileURL(id, file).split(':')
  const span = 65536
  const last = Math.max(0, file.size - span)
  const samples = new Blob([0, Math.floor(last / 2), last].map(p => file.slice(p, p + span)))
  const hash = await crypto.subtle.digest('SHA-256', await samples.arrayBuffer())
  const hex = Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2,'0')).join('')
  return 'sync:' + id + ':' + hex + ':' + size + ':' + ext
}
