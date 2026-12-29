const limit = 512 * 1024

export function normalizeCaptions(input) {
  let body = input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim()
  if (/^WEBVTT(?:[ \t].*)?(?:\n|$)/.test(body)) {
    body = body.slice(body.indexOf('\n') + 1).trim()
  } else {
    body = body.replace(/^(\d+:\d{2}:\d{2})[,.](\d{3})\s*-->\s*(\d+:\d{2}:\d{2})[,.](\d{3})[^\n]*$/gm,
      '$1.$2 --> $3.$4')
  }
  if (!/^(?:\d+:)?\d{2}:\d{2}\.\d{3}[ \t]+-->[ \t]+(?:\d+:)?\d{2}:\d{2}\.\d{3}/m.test(body))
    throw Error('找不到有效时间轴，请检查 SRT 或 WebVTT 文件')
  return 'WEBVTT\n\n' + body + '\n'
}

async function readCaptions(file) {
  if (!/\.(srt|vtt)$/i.test(file.name) || file.size > limit)
    throw Error('请选择不超过 512 KiB 的 SRT 或 VTT 字幕')
  const bytes = await file.arrayBuffer()
  let text
  try { text = new TextDecoder('utf-8',{fatal:true}).decode(bytes) }
  catch { text = new TextDecoder('gb18030',{fatal:true}).decode(bytes) }
  const vtt = normalizeCaptions(text)
  if (new Blob([vtt]).size > limit) throw Error('字幕转换为 UTF-8 后超过 512 KiB')
  return vtt
}

export function setupSubtitles(video, send, report) {
  const $ = id => document.getElementById(id)
  const menu = $('captions')
  const loaded = new Map()
  const incoming = new Map()
  let url, localID = 0, sharedCount = 0

  function select() {
    for (const [id, element] of loaded)
      element.track.mode = id === menu.value ? 'showing' : 'disabled'
    const key = menu.value
    if (/^\d+$/.test(key) && !loaded.has(key)) send({type:'subtitle',event:'get',url,track:Number(key)})
  }

  function mount(key, name, text) {
    if (loaded.has(key)) return
    const element = document.createElement('track')
    element.kind = 'subtitles'
    element.label = name
    element.srclang = 'und'
    element.src = URL.createObjectURL(new Blob([text], {type:'text/vtt'}))
    element.onerror = () => report('字幕加载失败，请检查格式')
    video.append(element)
    loaded.set(key, element)
    if (key === menu.value) select()
  }

  menu.onchange = select
  $('addCaption').onclick = () => $('captionFile').click()
  $('publishCaption').onclick = () => $('sharedFile').click()
  for (const field of ['captionFile','sharedFile']) {
    $(field).onchange = async e => {
      const current = url
      const files = [...e.target.files]
      e.target.value = ''
      for (const file of files) {
        try {
          const text = await readCaptions(file)
          if (!url || current !== url) return
          const title = Array.from(file.name.replace(/\.(srt|vtt)$/i, '') || '字幕').slice(0,60).join('')
          if (field === 'captionFile') {
            const key = 'local-' + ++localID
            menu.add(new Option(title + ' · 本机',key))
            menu.value = key
            mount(key, title, text)
          } else {
            if (sharedCount >= 8) throw Error('每场最多共享 8 条字幕')
            const chars = Array.from(text)
            for (let pos = 0; pos < chars.length; pos += 8000) {
              send({type:'subtitle', event:'put', url, title, part:pos/8000,
                data:chars.slice(pos,pos+8000).join(''), final:pos+8000 >= chars.length})
            }
          }
        } catch (err) { report(err.message) }
      }
    }
  }

  function update(state, host) {
    if (state?.url !== url) {
      url = state?.url
      for (const element of loaded.values()) {
        element.remove()
        URL.revokeObjectURL(element.src)
      }
      loaded.clear()
      incoming.clear()
      localID = sharedCount = 0
      menu.replaceChildren(new Option('关闭字幕',''))
    }
    $('captionBar').hidden = !state || video.hidden
    $('publishCaption').hidden = !host
    for (const track of (state?.tracks || []).slice(sharedCount)) {
      menu.add(new Option(track.name + ' · 共享', String(track.id)))
      sharedCount++
    }
  }

  function receive(msg) {
    if (msg.url !== url) return
    const key = String(msg.track)
    if (msg.part === 0) incoming.set(key, [])
    const parts = incoming.get(key)
    if (!parts || parts.length !== msg.part || parts.length >= 70) return
    parts.push(msg.data)
    if (msg.final) {
      incoming.delete(key)
      const option = [...menu.options].find(o => o.value === key)
      if (option) mount(key, option.text, parts.join(''))
    }
  }
  return {update, receive}
}
