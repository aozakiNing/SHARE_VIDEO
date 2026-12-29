// No framework, room protocol or signalling transport dependencies.
import { routes, upstream } from './tree.js'

export const BLOCK = 128 * 1024
export const TREE_BLOCK = 64 * 1024
const FRAME = 12 * 1024
const digest = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
  n => n.toString(16).padStart(2, '0')).join('')

export class Swarm {
  constructor({ id, source, size, file, config, signal, proof, uploadKbps = 0 }) {
    Object.assign(this, { id, source, size, file, config, signal, proof })
    this.blockSize = proof ? TREE_BLOCK : BLOCK
    this.uploadKbps = uploadKbps
    this.nextFrame = 0
    this.proofs = new Map()
    this.links = new Map()
    this.earlyIce = new Map()
    this.cache = new Map()
    this.pending = new Map()
    this.members = []
    this.stats = { sent: 0, received: 0, relayed: 0 }
    this.timer = setInterval(() => this.tick(), 200)
  }

  update(ids) {
    // Embedders without signed blocks keep the v1 mesh.
    if (this.proof) this.route = routes(ids, this.source, this.id)
    const next = this.route?.neighbors || ids.filter(id => id !== this.id)
    const added = next.filter(id => !this.members.includes(id))
    this.members = next
    for (const id of this.earlyIce.keys()) if (!next.includes(id)) this.earlyIce.delete(id)
    if (this.hello) for (const id of added) this.signal(id, 'hello')
    for (const id of this.links.keys()) if (!this.members.includes(id)) this.drop(id)
    this.tick()
  }

  tick() {
    const now = Date.now()
    if (!this.hello || now - this.hello > 3000) {
      this.hello = now
      for (const id of this.members) {
        const link = this.links.get(id)
        if (link && !link.open && now - link.created > 15000) this.drop(id)
        if (!this.links.has(id)) this.signal(id, 'hello')
      }
    }
    for (const [index, job] of this.pending) {
      if (now - job.start > 25000) {
        this.pending.delete(index)
        job.reject(new Error('Peer timeout'))
      } else this.schedule(index, job)
    }
  }

  drop(id) {
    const link = this.links.get(id)
    if (!link) return
    this.links.delete(id)
    link.pc.close()
    for (const job of this.pending.values()) {
      if (job.peer === id) job.peer = null
      if (id === this.source) job.hashTime = 0
    }
  }

  async accept(id, kind, payload) {
    if (this.closed || !this.members.includes(id)) return
    let link = this.links.get(id)
    if (kind === 'bye') return this.drop(id)
    if (kind === 'hello') {
      if (link) return
      if (id < this.id) return this.signal(id, 'hello')
    } else if (kind === 'offer') {
      if (id > this.id) return
      this.drop(id)
      link = null
    } else if (!link) {
      if (kind === 'ice') {
        const list = this.earlyIce.get(id) || []
        if (list.length < 32) list.push(payload)
        this.earlyIce.set(id,list)
      }
      return
    }
    try {
      if (!link) {
        const pc = new RTCPeerConnection(this.config)
        link = { pc, created: Date.now(), have: new Set(), ice: this.earlyIce.get(id) || [], queue: [], id }
        this.earlyIce.delete(id)
        this.links.set(id, link)
        pc.onconnectionstatechange = () => {
          if (pc.connectionState === 'failed' && this.links.get(id) === link) this.drop(id)
        }
        pc.onicecandidate = e => {
          if (e.candidate && this.links.get(id) === link) this.signal(id, 'ice', e.candidate.toJSON())
        }
        if (kind === 'hello') {
          this.attach(link, pc.createDataChannel(this.proof ? 'swarm-v2' : 'swarm-v1'))
          await pc.setLocalDescription(await pc.createOffer())
          if (this.links.get(id) === link) this.signal(id, 'offer', pc.localDescription)
          return
        }
        pc.ondatachannel = e => this.attach(link, e.channel)
      }
      const pc = link.pc
      if (kind === 'ice') {
        if (pc.remoteDescription) await pc.addIceCandidate(payload)
        else if (link.ice.length < 64) link.ice.push(payload)
        return
      }
      if (kind !== 'offer' && kind !== 'answer') return
      await pc.setRemoteDescription(payload)
      for (const ice of link.ice.splice(0)) await pc.addIceCandidate(ice)
      if (kind === 'offer') {
        await pc.setLocalDescription(await pc.createAnswer())
        if (this.links.get(id) === link) this.signal(id, 'answer', pc.localDescription)
      }
    } catch {
      if (this.links.get(id) === link) this.drop(id)
    }
  }

  attach(link, dc) {
    if (link.dc || dc.label !== (this.proof ? 'swarm-v2' : 'swarm-v1')) return dc.close()
    link.dc = dc
    dc.binaryType = 'arraybuffer'
    dc.onopen = () => {
      link.open = true
      link.opened = Date.now()
      for (const index of this.cache.keys()) this.send(link, ['have', index])
      this.tick()
    }
    dc.onclose = () => {
      if (this.links.get(link.id) === link) this.drop(link.id)
    }
    dc.onmessage = e => {
      if (this.links.get(link.id) !== link) return
      try { this.receive(link, e.data) } catch { this.drop(link.id) }
    }
    dc.bufferedAmountLowThreshold = this.blockSize * 2
    dc.onbufferedamountlow = () => this.flush(link)
  }

  send(link, msg) {
    if (!link?.open || link.dc.readyState !== 'open') return
    try { link.dc.send(JSON.stringify(msg)) } catch { this.drop(link.id) }
  }

  length(i) { return Math.min(this.blockSize, this.size - i * this.blockSize) }

  receive(link, data) {
    if (typeof data !== 'string') {
      const view = new DataView(data)
      const i = view.getUint32(0)
      const job = this.pending.get(i)
      if (!job || job.peer !== link.id || job.checking) return
      const offset = view.getUint32(4)
      if (offset !== job.used || data.byteLength <= 8 || offset + data.byteLength - 8 > job.bytes.length) return
      job.bytes.set(new Uint8Array(data, 8), offset)
      job.progress = Date.now()
      job.used += data.byteLength - 8
      this.verify(i, job)
      return
    }
    const [type, i, value] = JSON.parse(data)
    if (!Number.isInteger(i) || i < 0 || this.length(i) <= 0) return
    if (type === 'have') {
      link.have.add(i)
      if (link.have.size > 512) link.have.delete(link.have.values().next().value)
      const job = this.pending.get(i)
      if (job) this.schedule(i, job)
    } else if (type === 'via' && this.route?.n === 0 && this.route.siblings.includes(link.id)) {
      // The assigned first-hop peer couldn't reach the host. Fetch directly
      // for it, breaking any reciprocal wait for the same block.
      if (upstream(this.route, i, this.id)[0] !== link.id || !this.links.get(this.source)?.open)
        return this.send(link, ['miss', i])
      this.relay(link, i)
      const job = this.pending.get(i)
      if (job && !job.checking && job.peer !== this.source) {
        job.peer = null
        job.failed = link.id
        this.schedule(i, job)
      }
    } else if (type === 'pull' && this.route && !this.file) {
      // Coalesce downstream demand even if this browser hasn't started
      // playback. Never block a channel's queue waiting for another peer.
      if (!this.route.parents.includes(link.id) && upstream(this.route, i, this.id)[0] !== link.id) {
        this.relay(link, i)
      } else this.send(link, ['miss', i])
    } else if (type === 'get' || type === 'hash') {
      if (link.queue.length >= 32 || (type === 'hash' && !this.file)) return
      link.queue.push([type, i])
      this.flush(link)
    } else if (type === 'proof' && this.proof) {
      const job = this.pending.get(i)
      if (job?.peer === link.id && !job.checking && typeof value === 'string' && value.length === 88)
        job.signature = value
    } else if (type === 'digest' && !this.proof && link.id === this.source) {
      const job = this.pending.get(i)
      if (job) {
        job.hash = value
        this.verify(i, job)
      }
    } else if (type === 'miss') {
      link.have.delete(i)
      const job = this.pending.get(i)
      if (job?.peer === link.id) {
        job.peer = null
        job.urgent = true
        job.failed = link.id
        this.schedule(i, job)
      }
    }
  }

  async relay(link, i) {
    const waiting = link.waiting ??= new Set()
    if (waiting.has(i)) return
    if (waiting.size >= 16) return this.send(link, ['miss', i])
    waiting.add(i)
    try {
      await this.read(i, false)
      if (this.links.get(link.id) === link && link.queue.length < 32) {
        link.queue.push(['get', i])
        this.flush(link)
      } else this.send(link, ['miss', i])
    } catch { this.send(link, ['miss', i]) }
    finally { waiting.delete(i) }
  }

  async flush(link) {
    if (link.busy) return
    link.busy = true
    try {
      while (link.queue.length && link.dc.bufferedAmount < this.blockSize * 4 && link.dc.readyState === 'open') {
        const [type, i] = link.queue.shift()
        const bytes = this.file ? new Uint8Array(await this.file.slice(i * this.blockSize, (i + 1) * this.blockSize).arrayBuffer()) : this.cache.get(i)
        if (!bytes) { this.send(link, ['miss', i]); continue }
        if (type === 'hash') {
          this.send(link, ['digest', i, await digest(bytes)])
          continue
        }
        if (this.proof) {
          const signature = this.file ? await this.proof.sign(i, bytes) : this.proofs.get(i)
          if (this.closed) return
          this.send(link, ['proof', i, signature])
        }
        for (let pos = 0; pos < bytes.length; pos += FRAME) {
          const part = bytes.subarray(pos, pos + FRAME)
          const packet = new Uint8Array(8 + part.length)
          const header = new DataView(packet.buffer)
          header.setUint32(0, i)
          header.setUint32(4, pos)
          packet.set(part, 8)
          if (this.uploadKbps > 0) {
            // Reserve a time slot from a single budget across all outgoing
            // links. An idle tab cannot accumulate a burst of saved credit.
            const now = performance.now()
            const at = Math.max(this.nextFrame, now)
            this.nextFrame = at + packet.byteLength * 8 / this.uploadKbps
            if (at > now) await new Promise(resolve => setTimeout(resolve, at - now))
            if (this.closed || this.links.get(link.id) !== link) return
          }
          link.dc.send(packet)
        }
        this.stats.sent += bytes.length
      }
    } catch { if (this.links.get(link.id) === link) this.drop(link.id) }
    finally { link.busy = false }
  }

  async verify(i, job) {
    if (job.checking || job.used !== job.bytes.length) return
    if (!this.proof && !job.hash) return
    job.checking = true
    const valid = this.proof ? await this.proof.verify(i, job.bytes, job.signature)
      : (await digest(job.bytes)) === job.hash
    if (this.pending.get(i) !== job) return
    if (!valid) {
      job.checking = false
      job.failed = job.peer
      job.used = 0
      job.peer = null
      job.sourceOnly = true
      this.schedule(i, job)
      return
    }
    this.pending.delete(i)
    const peer = this.links.get(job.peer)
    if (peer) peer.latency = 0.7 * (peer.latency || 150) + 0.3 * (Date.now() - job.requested)
    this.stats.received += job.used
    if (job.peer !== this.source) this.stats.relayed += job.used
    this.cache.set(i, job.bytes)
    if (this.proof) this.proofs.set(i, job.signature)
    if (this.cache.size > 384) {
      const oldest = this.cache.keys().next().value
      this.cache.delete(oldest)
      this.proofs.delete(oldest)
    }
    for (const link of this.links.values()) this.send(link, ['have', i])
    job.resolve(job.bytes)
  }

  scheduleTree(i, job) {
    if (job.checking) return
    if (job.used === job.bytes.length) return this.verify(i, job)
    const now = Date.now()
    if (job.peer) {
      if (now - job.progress < (job.used ? 6500 : 11000)) return
      job.failed = job.peer
      job.peer = null
    }
    const available = id => this.links.get(id)?.open
    const paths = upstream(this.route, i, this.id).slice()
    const seed = paths[0] === this.source
    if (seed && this.route.siblings.length === 2) paths.push(this.route.siblings.find(id => id !== this.id))
    const cached = this.members.find(id => available(id) && id !== job.failed && this.links.get(id).have.has(i))
    // Allow the preferred connection to open before duplicating a pull.
    if (!cached && !job.failed && !available(paths[0])) {
      const fallback = this.links.get(paths[1])
      if (now - job.start < 1800 || now - fallback?.opened < 500) return
    }
    const peer = cached || paths.find(id => available(id) && id !== job.failed) || paths.find(available)
    if (!peer || (peer === job.failed && now - job.requested < 1000)) return
    job.signature = null
    job.peer = peer
    job.used = 0
    job.progress = job.requested = now
    const request = cached || peer === this.source ? 'get' : seed ? 'via' : 'pull'
    this.send(this.links.get(peer), [request, i])
  }

  schedule(i, job) {
    if (this.route) return this.scheduleTree(i, job)
    const origin = this.links.get(this.source)
    if (!origin?.open || job.checking) return
    const now = Date.now()
    if (!job.hash && (!job.hashTime || now - job.hashTime > 4000)) {
      job.hashTime = now
      this.send(origin, ['hash', i])
    }
    if (job.peer && now - job.requested < (job.peer === this.source ? 5000 : 1500)) return
    const peers = [...this.links.values()].filter(l => l.open && l.id !== this.source)
    const candidates = peers.filter(l => l.have.has(i))
    // Stagger the initial pulls so simultaneous viewers seed complementary blocks.
    const viewers = [this.id, ...peers.map(l => l.id)].sort((a,b) => a-b)
    if (!job.peer && !job.sourceOnly && !candidates.length && !job.urgent &&
        viewers[i % viewers.length] !== this.id && now - job.start < 900) return
    // Prefer responsive peers, spreading requests across equally fast nodes.
    const score = l => (l.latency || 150) * (1 + [...this.pending.values()].filter(j => j.peer === l.id).length)
    candidates.sort((a,b) => score(a) - score(b))
    const link = (!job.peer && !job.sourceOnly && candidates[0]) || origin
    job.peer = link.id
    job.used = 0
    job.requested = now
    this.send(link, ['get', i])
  }

  read(index, urgent = true) {
    if (this.closed || !Number.isInteger(index) || index < 0 || this.length(index) <= 0) return Promise.reject(Error('Invalid block'))
    if (this.cache.has(index)) return Promise.resolve(this.cache.get(index))
    let job = this.pending.get(index)
    if (!job) {
      if (this.pending.size >= 64) return Promise.reject(Error('Too many requests'))
      job = { start: Date.now(), used: 0, bytes: new Uint8Array(this.length(index)) }
      job.promise = new Promise((resolve, reject) => Object.assign(job, { resolve, reject }))
      this.pending.set(index, job)
    }
    if (urgent) job.urgent = true
    this.schedule(index, job)
    return job.promise
  }

  close() {
    this.closed = true
    clearInterval(this.timer)
    for (const id of this.links.keys()) {
      this.signal(id, 'bye')
      this.drop(id)
    }
    for (const job of this.pending.values()) job.reject(Error('Closed'))
    this.pending.clear()
    this.proofs.clear()
    this.cache.clear()
    this.earlyIce.clear()
    this.file = null
  }
}
