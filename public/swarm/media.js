import { BLOCK } from './Swarm.js'

export function fileURL(id, file) {
  const ext = file.name.split('.').pop().toLowerCase()
  if (!['mp4','webm'].includes(ext) || !file.size || file.size >= 1e15) throw Error('请选择 MP4 或 WebM 视频')
  if (!globalThis.isSecureContext) throw Error('请使用 HTTPS 或 localhost')
  return 'p2p:' + id + ':' + crypto.randomUUID().replaceAll('-', '') + ':' + file.size + ':' + ext
}

export async function mountStream(engine, ext, signal) {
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
    for (let j = i + 1; j <= i + 12 && j * BLOCK < engine.size; j++)
      engine.read(j, false).catch(() => {})
    try {
      const bytes = await pending
      const data = bytes.slice(pos % BLOCK, end + 1 - i * BLOCK)
      e.ports[0].postMessage(data, [data.buffer])
    } catch { e.ports[0].postMessage(null) }
  }, {signal})
  return '/__swarm/' + token + '/' + engine.size + '.' + ext
}
