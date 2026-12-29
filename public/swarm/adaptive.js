export function bufferedSeconds(video) {
  const time = video.currentTime, ranges = video.buffered
  for (let i = 0; i < ranges.length; i++) {
    if (ranges.start(i) <= time + 0.05 && ranges.end(i) > time) return ranges.end(i) - time
  }
  return 0
}

// Measure verified bytes, including partial boundary blocks and excluding
// cache hits. React to a drop quickly and require headroom before upgrading.
export class Quality {
  constructor(cap = 0) {
    this.cap = cap || Infinity
    this.speed = 0
    this.slow = 0
    this.level = 0
  }

  sample(bytes, ms) {
    if (bytes < 1024) {
      this.cacheHits = (this.cacheHits || 0) + 1
      return
    }
    this.cacheHits = 0
    const rate = Math.min(5000, bytes * 8 / Math.max(ms,20))
    this.speed = this.speed ? 0.45 * this.speed + 0.55 * rate : rate
    this.slow = this.slow ? 0.8 * this.slow + 0.2 * rate : rate
  }

  next(levels, n, buffer) {
    if (buffer < 5) return 0
    // Relays may already have fetched the next segments for their children.
    // A full, cache-fed player should not veto an upgrade for the whole room.
    const budget = this.cacheHits >= 2 && buffer >= 18
      ? this.cap : Math.min(this.cap, this.speed, this.slow)
    const safety = buffer >= 18 ? 0.87 : buffer >= 10 ? 0.8 : 0.68
    let best = 0
    for (let i = 1; i < levels.length; i++) {
      const {sizes,kbps} = levels[i]
      const cost = Math.max(kbps, sizes[n] * 8 / 4000)
      if (cost <= budget * safety) best = i
    }
    if (buffer < 10) return Math.min(best, this.level)
    return Math.min(best, this.level + 1)
  }
}

export function parseManifest(bytes, total) {
  const raw = JSON.parse(new TextDecoder().decode(bytes))
  const {durations,levels} = raw
  if (raw.version !== 1 || !Array.isArray(durations) || !durations.length ||
      durations.length > 151200 || !Array.isArray(levels) || levels.length !== 5 ||
      durations.some((d,i) => !Number.isFinite(d) || d <= 0 || d > 4.05 || (i < durations.length-1 && d !== 4)))
    throw Error('不支持的视频包索引')
  let offset = bytes.length + 4
  function reserve(size) {
    if (!Number.isInteger(size) || size <= 0 || size > 4194304 || offset + size > total)
      throw Error('视频包不完整')
    const pos = offset
    offset += size
    return pos
  }
  for (const level of levels) {
    if (!Array.isArray(level.sizes) || level.sizes.length !== durations.length ||
        !Number.isInteger(level.kbps) || level.kbps < 1 || level.init > 65536) throw Error('视频包格式错误')
    level.header = reserve(level.init)
  }
  for (const level of levels) level.positions = level.sizes.map(reserve)
  if (offset !== total) throw Error('视频包大小不匹配')
  return {levels, audio:raw.audio, duration:durations.reduce((a,b)=>a+b,0)}
}

// Read only the chosen rendition from the shared signed block space.
async function read(engine, pos, length, signal) {
  signal.throwIfAborted()
  if (engine.file) return new Uint8Array(await engine.file.slice(pos, pos+length).arrayBuffer())
  const size = engine.blockSize
  const data = new Uint8Array(length)
  const end = pos + length
  const first = Math.floor(pos/size)
  const last = Math.ceil(end/size)
  let next = first
  async function pull() {
    while (next < last) {
      signal.throwIfAborted()
      const i = next++, start = i*size
      const block = await engine.read(i)
      data.set(block.subarray(Math.max(0,pos-start), Math.min(end-start,size)), Math.max(0,start-pos))
    }
  }
  await Promise.all(Array.from({length:Math.min(last-first,8)},pull))
  return data
}

export async function readManifest(engine, signal) {
  const header = await read(engine,0,4,signal)
  const length = new DataView(header.buffer).getUint32(0,true)
  if (!length || length > 4194304 || length+4 >= engine.size) throw Error('无效的自适应视频包')
  return parseManifest(await read(engine,4,length,signal),engine.size)
}

function waitFor(target, name, signal) {
  return new Promise((resolve,reject) => {
    signal.throwIfAborted()
    const cleanup = () => {
      target.removeEventListener(name,ok)
      target.removeEventListener('error',fail)
      signal.removeEventListener('abort',fail)
    }
    function ok() { cleanup(); resolve() }
    function fail() { cleanup(); reject(Error('媒体解码失败')) }
    target.addEventListener(name,ok)
    target.addEventListener('error',fail)
    signal.addEventListener('abort',fail)
  })
}

export class Adaptive {
  constructor(screen, cap) {
    this.screen = screen
    this.signal = screen.events.signal
    this.quality = new Quality(cap)
    this.pending = new Map()
    this.rates = new Map()
    this.signal.addEventListener('abort', () => {
      clearTimeout(this.timer)
      for (const task of this.pending.values()) task.reject(Error('Closed'))
    }, {once:true})
  }

  get kbps() {
    return this.rates.get(Math.floor(this.screen.video.currentTime/4))
  }

  receive({segment,level}) {
    if (Number.isInteger(level) && this.levels?.[level]) this.pending.get(segment)?.resolve(level)
  }

  choose(segment, ahead) {
    if (this.screen.engine.file) return this.levels.length-1
    const level = this.quality.next(this.levels, segment, ahead)
    return new Promise((resolve,reject) => {
      this.pending.set(segment,{resolve,reject})
      this.screen.send({type:'quality',url:this.screen.url,segment,level})
      this.timer = setTimeout(() => reject(Error('等待画质选择超时')), 8000)
    }).finally(() => {
      clearTimeout(this.timer)
      this.pending.delete(segment)
    })
  }

  async start() {
    const {video,engine} = this.screen
    const {signal} = this
    const {levels,audio,duration} = await readManifest(engine,signal)
    signal.throwIfAborted()
    this.levels = levels
    const mime = 'video/mp4; codecs="avc1.640028' + (audio ? ',mp4a.40.2' : '') + '"'
    const Media = window.MediaSource || window.ManagedMediaSource
    if (!Media?.isTypeSupported(mime)) throw Error('本设备不支持分段播放，请改用普通 MP4')
    const media = new Media()
    if (Media === window.ManagedMediaSource) video.disableRemotePlayback = true
    this.screen.objectURL = URL.createObjectURL(media)
    video.src = this.screen.objectURL
    await waitFor(media,'sourceopen',signal)
    const buffer = media.addSourceBuffer(mime)
    media.duration = duration
    const append = data => {
      signal.throwIfAborted()
      buffer.appendBuffer(data)
      return waitFor(buffer,'updateend',signal)
    }
    const init = new Map()
    let previous = -1
    const pump = async () => {
      const ahead = bufferedSeconds(video)
      const at = video.currentTime + ahead
      if (buffer.buffered.length && buffer.buffered.start(0) < video.currentTime-35) {
        buffer.remove(0,video.currentTime-24)
        await waitFor(buffer,'updateend',signal)
      }
      if (ahead > 0 && at >= duration-0.08 && media.readyState === 'open' && !video.seeking) {
        media.endOfStream()
      } else if (ahead < 24 && (at < duration-0.08 || (!ahead && at < duration))) {
        const n = Math.min(levels[0].sizes.length-1,Math.floor((at+(ahead ? 0.06 : 0))/4))
        const level = await this.choose(n,ahead)
        const track = levels[level]
        const before = engine.stats.received
        const start = performance.now()
        if (!init.has(level)) init.set(level,await read(engine,track.header,track.init,signal))
        const fragment = await read(engine,track.positions[n],track.sizes[n],signal)
        signal.throwIfAborted()
        this.quality.sample(engine.stats.received-before, performance.now()-start)
        if (video.currentTime < n*4-30 || video.currentTime >= (n+1)*4) return 0
        if (level !== previous) await append(init.get(level))
        await append(fragment)
        previous = this.quality.level = level
        this.rates.set(n,track.kbps)
        return 0
      }
      return 250
    }
    const run = async () => {
      if (signal.aborted) return
      const delay = await pump()
      if (!signal.aborted) this.timer = setTimeout(() => run().catch(err => this.fail(err)),delay)
    }
    await run()
  }

  fail(err) {
    if (!this.signal.aborted) this.screen.report('分段播放失败，请重新加载。' + err.message)
  }
}
