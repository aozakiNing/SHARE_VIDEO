import { Swarm } from './Swarm.js'
import { mountStream } from './media.js'

export class Screening {
  constructor({ video, id, send, config, report, file, url, now = Date.now, proof, uploadKbps }) {
    Object.assign(this, { video, id, send, report, url, now })
    this.events = new AbortController()
    const {signal} = this.events
    this.source = Number(url.split(':')[1])
    const local = url.startsWith('p2p:')
    if (local && this.source === id && !file) throw Error('请在发起放映的窗口控制视频')
    const on = (event, fn) => video.addEventListener(event, fn, {signal})
    on('loadedmetadata', () => this.sync(true))
    on('error', () => report('视频加载失败，请检查格式或节点连接，点击重试'))
    on('seeked', () => {
      const target = this.correcting
      this.correcting = null
      if (target != null && Math.abs(video.currentTime - target) < 0.35) return
      if (this.canSeek) this.command('seek', {offset_seconds: video.currentTime})
      else this.sync(true)
    })
    on('pause', () => {
      if (id === this.state?.source_id && !this.state.paused && !video.ended && !video.seeking && video.readyState) this.command('pause')
    })
    on('play', () => {
      if (this.state?.paused) {
        if (id === this.state.source_id) this.command('play')
        else video.pause()
      } else this.sync(false)
    })
    on('ended', () => { if (id === this.state?.source_id) this.command('stop') })
    if (local) {
      const [, , , size, ext] = url.split(':')
      this.engine = new Swarm({
        id, source: this.source, size: Number(size), file, config,
        proof, uploadKbps,
        signal: (to_user_id, kind, payload) => send({type:'watch-signal', url, to_user_id, kind, payload})
      })
      if (file) {
        this.objectURL = URL.createObjectURL(file)
        video.src = this.objectURL
      } else {
        mountStream(this.engine, ext, signal).then(src => {
          if (!signal.aborted) video.src = src
        }).catch(err => { if (!signal.aborted) report(err.message) })
      }
    } else if (url.startsWith('sync:')) {
      this.objectURL = URL.createObjectURL(file)
      video.src = this.objectURL
    } else video.src = url
    this.timer = setInterval(() => this.sync(false), 3000)
  }

  command(event, fields) {
    this.send({type:'video', url:this.url, event, ...fields})
  }

  update(state, users, auto = true) {
    if (this.engine?.proof) {
      const peers = users.filter(u => u.v2).sort((a,b) => a.slot-b.slot)
      this.engine.update(peers.map(u => u.id))
    } else this.engine?.update(users.map(u => u.id))
    this.canSeek = this.id === state.source_id || this.id === state.controller_id
    this.auto = auto
    if (this.state !== state || this.lastAuto !== auto) {
      this.lastAuto = auto
      this.state = state
      this.sync(true)
    }
  }

  sync(force) {
    const v = this.video, s = this.state
    if (!s || !v.readyState || (!force && (!this.auto || v.seeking || v.paused))) return
    const position = (s.offset_seconds || 0) + (s.paused ? 0 : (this.now() - Date.parse(s.started_at)) / 1000)
    if ((this.auto || !this.canSeek || s.event === "seek") && Math.abs(v.currentTime - position) > (force ? 0.35 : 2)) {
      const target = Math.max(0, Math.min(position, v.duration))
      if (Number.isFinite(target) && target !== v.currentTime) {
        this.correcting = target
        v.currentTime = target
      }
    }
    if (s.paused) v.pause()
    else if (force && v.paused) v.play().catch(err => {
      if (!this.events.signal.aborted && err.name === 'NotAllowedError') this.report('请点击播放器开始观看')
    })
  }

  receive(msg) {
    if (msg.url !== this.url) return
    this.engine?.accept(msg.from_user_id, msg.kind, msg.payload)
  }

  close() {
    clearInterval(this.timer)
    this.events.abort()
    this.engine?.close()
    this.video.pause()
    this.video.removeAttribute('src')
    this.video.load()
    if (this.objectURL) URL.revokeObjectURL(this.objectURL)
  }
}
