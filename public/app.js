import { bufferedSeconds, readManifest } from './swarm/adaptive.js'
import { setupLobby } from './loading.js'
import { setupSubtitles } from './subtitles.js'
import { Screening } from './swarm/Screening.js'
import { createSigner, createVerifier } from './swarm/proof.js'
import { fileURL, sameFileURL } from './swarm/media.js'

const $ = id => document.getElementById(id)
const video = document.querySelector('video')
const lobby = setupLobby(send, () => Date.now() + clockOffset)
const captions = setupSubtitles(video, send, report)
const params = new URLSearchParams(location.hash.slice(1))
const defaultServer = location.origin.replace(/^http/, 'ws') + '/ws'
let ws, id, owner, screening, file, state, room, server, joining, clockTimer, clockSent
let signer, iceOverride
let iceServers = []
let clockOffset = 0
let noteTimer
const users = new Map()

function report(message) {
  clearTimeout(noteTimer)
  $('note').textContent = message
  if (message) noteTimer = setTimeout(() => report(''), 6500)
}

function send(msg) {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg))
}

function selectMode(join) {
  joining = join
  $('createTab').setAttribute('aria-pressed', !join)
  $('joinTab').setAttribute('aria-pressed', join)
  $('keyField').hidden = !join
  $('key').required = join
  $('action').textContent = join ? '加入放映厅' : '创建放映厅'
}

function signalURL(value) {
  const url = new URL(value.trim().replace(/^http/, 'ws'))
  if (!['ws:', 'wss:'].includes(url.protocol) || url.username || url.password)
    throw Error('请填写 ws:// 或 wss:// 地址')
  if (location.protocol === 'https:' && url.protocol !== 'wss:') throw Error('HTTPS 页面需要 wss:// 地址')
  if (url.pathname === '/') url.pathname = '/ws'
  url.search = url.hash = ''
  return url
}

$('help').onclick = () => $('guide').showModal()
$('settings').onclick = () => $('options').showModal()
$('server').value = localStorage.getItem('server') || defaultServer
$('preferences').onsubmit = e => {
  e.preventDefault()
  try {
    const url = signalURL($('server').value)
    const ice = $('ice').value.trim()
    if (ice) {
      let parsed
      try {
        parsed = JSON.parse(ice)
        if (!Array.isArray(parsed)) throw Error()
        new RTCPeerConnection({iceServers:parsed}).close()
      } catch {
        $('ice').setCustomValidity('请检查 ICE 服务器配置和 JSON 格式')
        $('ice').reportValidity()
        return
      }
      iceOverride = parsed
    } else iceOverride = undefined
    localStorage.setItem('server', url.href)
    localStorage.setItem('uploadLimit', $('uploadLimit').value)
    $('options').close()
  } catch (err) { $('server').setCustomValidity(err.message); $('server').reportValidity() }
}
$('ice').oninput = () => $('ice').setCustomValidity('')
$('resetServer').onclick = () => {
  $('server').value = defaultServer
  $('server').setCustomValidity('')
  $('ice').value = ''
  $('ice').setCustomValidity('')
}
$('server').oninput = () => $('server').setCustomValidity('')
$('options').onclose = () => {
  $('ice').setCustomValidity('')
  $('ice').value = iceOverride ? JSON.stringify(iceOverride) : ''
  $('server').value = localStorage.getItem('server') || defaultServer
  $('server').setCustomValidity('')
  $('uploadLimit').value = localStorage.getItem('uploadLimit') || '0'
}
$('uploadLimit').value = localStorage.getItem('uploadLimit') || '0'
$('key').value = params.get('room') || ''
$('name').value = localStorage.getItem('name') || ''
$('createTab').onclick = () => selectMode(false)
$('joinTab').onclick = () => selectMode(true)
selectMode(!!$('key').value)

$('join').onsubmit = e => {
  e.preventDefault()
  if ($('connect').disabled) return
  try {
    const name = $('name').value.trim()
    if (!name) throw Error('请输入昵称')
    const input = joining ? $('key').value.trim() : ''
    const invite = input.includes('#') ? new URLSearchParams(input.split('#')[1]) : params
    const key = input.includes('#') ? invite.get('room') : input
    if (joining && !/^[a-f0-9]{32}$/.test(key)) throw Error('请检查房间码或邀请链接')
    const url = signalURL($('server').value)
    if (joining && key === invite.get('room') && invite.has('server')) {
      const remote = signalURL(invite.get('server'))
      if (remote.href !== url.href && !confirm('此邀请使用其他信令服务器。仅在信任该地址时继续连接。\n' + remote.href)) return
      server = remote.href
    } else server = url.href
    const endpoint = new URL(server)
    endpoint.searchParams.set('name', name)
    endpoint.searchParams.set('v', '2')
    if (joining) endpoint.searchParams.set('room', key)
    ws = new WebSocket(endpoint)
    $('connect').disabled = true
    $('action').textContent = '正在连接…'
    report('')
    ws.onmessage = e => receive(JSON.parse(e.data))
    ws.onclose = disconnect
  } catch (err) { report(err.message) }
}

function disconnect() {
  clearInterval(clockTimer)
  screening?.close()
  screening = signer = file = state = room = owner = id = null
  users.clear()
  lobby.update(null)
  captions.update(null, false)
  $('messages').replaceChildren()
  $('message').value = ''
  $('entry').hidden = $('settings').hidden = false
  $('room').hidden = $('leave').hidden = true
  $('connect').disabled = false
  document.body.classList.remove('inside')
  document.querySelectorAll('dialog[open]').forEach(d => d.close())
  selectMode(joining)
  if (!$('note').textContent) report('连接已断开，请检查网络后重新进入')
}

function measureClock() {
  clockSent = Date.now()
  send({type:'clock'})
}

function receive(msg) {
  switch (msg.type) {
    case 'welcome': {
      id = msg.id
      iceServers = iceOverride ?? msg.ice_servers ?? []
      room = msg.room
      joining = true
      $('key').value = $('roomCode').value = room
      $('entry').hidden = $('settings').hidden = true
      $('room').hidden = $('leave').hidden = false
      document.body.classList.add('inside')
      localStorage.setItem('name', $('name').value.trim())
      const invite = new URLSearchParams({room, server})
      history.replaceState(null, '', '#' + invite)
      $('inviteURL').value = location.href
      measureClock()
      clockTimer = setInterval(measureClock, 30000)
      break
    }
    case 'clock':
      clockOffset = msg.server_ms - (Date.now() + clockSent) / 2
      break
    case 'room':
      clockOffset = msg.server_ms ? msg.server_ms - Date.now() : 0
      users.clear()
      for (const u of msg.users) users.set(u.id, u)
      owner = msg.owner_id
      state = msg.now_playing
      render()
      break
    case 'member':
      if (msg.joined) users.set(msg.joined.id, msg.joined)
      if (msg.moved) users.set(msg.moved.id, msg.moved)
      if (msg.left) {
        users.delete(msg.left)
        if (msg.left === owner) {
          state = null
          report(msg.owner_id === id ? '放映人已离开，你已成为放映人' : '放映人已离开，放映结束')
        } else if (msg.left === state?.controller_id) state = {...state, controller_id:0}
      }
      owner = msg.owner_id
      render()
      break
    case 'playback':
      state = msg.now_playing
      render()
      break
    case 'buffered':
      if (state?.preparing && state.url === msg.url && (state.seek_id || 0) === msg.seek_id) {
        Object.assign(state,{buffers:msg.buffers,countdown:msg.countdown,manual:msg.manual})
        lobby.update(state,users,id,video,!!file)
      }
      break
    case 'quality':
    case 'watch-signal':
      screening?.receive(msg)
      break
    case 'subtitle':
      captions.receive(msg)
      break
    case 'subtitles':
      if (state && state.url === msg.url) {
        state.tracks = msg.tracks
        captions.update(state, id === owner)
        report('新增共享字幕，可在播放器下方选择')
      }
      break
    case 'chat':
      displayChat(msg)
      break
    case 'error':
      report(msg.message)
  }
}

function render() {
  const host = id === owner
  const members = [...users.values()]
  const matching = state?.url.startsWith('sync:') && !file
  video.hidden = !state || matching
  captions.update(state, host)
  lobby.update(state,users,id,video,!!file)
  $('match').hidden = !matching
  $('start').hidden = !host || !!state
  $('waiting').hidden = host || !!state
  $('controls').hidden = $('grant').hidden = !host || !state
  $('retry').hidden = !state || matching
  $('toggle').textContent = state?.preparing ? '立即开播' : state?.paused ? '播放' : '暂停'
  $('toggle').classList.toggle('primary',!!state?.preparing)
  $('title').textContent = state?.title || (state ? '正在放映' : '私人放映厅')
  $('role').textContent = !state ? (host ? '你是放映人 · 选择视频即可开场' : '你是观众') :
    host ? '放映人 · 控制全场播放' : state.controller_id === id ? '已授权 · 可拖动进度' : '观众 · 跟随放映进度'
  $('count').textContent = members.length
  if (!$('roster').hidden) renderRoster()
  if (screening?.url !== state?.url) {
    screening?.close()
    screening = null
    $('stats').textContent = ''
    if (!state) {
      signer = file = null
      return
    }
    if (matching) return
    try {
      screening = new Screening({video, id, file, send, report, url:state.url,
        now: () => Date.now() + clockOffset,
        proof: state.verify_key ? (host ? signer : createVerifier(state.url, state.verify_key)) : null,
        uploadKbps: Number($('uploadLimit').value), sourceKbps:state.source_kbps, config:{iceServers}})
    } catch (err) { report(err.message) }
  }
  screening?.update(state, members)
}

function renderRoster() {
  const host = id === owner
  const members = [...users.values()].sort((a,b) => a.id-b.id)
  $('users').replaceChildren()
  $('delegate').replaceChildren(new Option('仅放映人', '0'))
  for (const u of members) {
    const item = document.createElement('div')
    item.textContent = u.nickname + ' #' + u.id + (u.id === id ? ' · 我' : '') +
      (u.id === owner ? ' · 放映人' : u.id === state?.controller_id ? ' · 可拖动' : '')
    $('users').append(item)
    if (host && u.id !== id) $('delegate').add(new Option(u.nickname + ' #' + u.id, u.id))
  }
  $('delegate').value = state?.controller_id || 0
}

function showChat(chat) {
  $('chatTab').setAttribute('aria-pressed', chat)
  $('userTab').setAttribute('aria-pressed', !chat)
  $('roster').hidden = chat
  $('social').hidden = !chat
  if (!chat) renderRoster()
  if (chat) {
    $('new').hidden = true
    $('messages').scrollTop = $('messages').scrollHeight
  }
}
$('chatTab').onclick = () => showChat(true)
$('userTab').onclick = () => showChat(false)
$('chat').onsubmit = e => {
  e.preventDefault()
  const text = $('message').value.trim()
  if (!text) return
  send({type:'chat',text})
  $('message').value = ''
}
function displayChat({from_user_id:from, text}) {
  const log = $('messages')
  const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 40
  const row = document.createElement('div')
  const label = document.createElement('b')
  label.textContent = (users.get(from)?.nickname || '观众') + ' #' + from +
    (from === owner ? ' · 放映人' : '') + (from === id ? ' · 我' : '')
  if (from === id) label.className = 'me'
  row.append(label, document.createTextNode(text))
  log.append(row)
  while (log.childElementCount > 150) log.firstElementChild.remove()
  if ($('social').hidden) $('new').hidden = false
  else if (atBottom || from === id) log.scrollTop = log.scrollHeight
}

$('choose').onclick = () => $('file').click()
$('matchFile').onclick = () => $('file').click()
$('file').onchange = async e => {
  const selected = e.target.files[0]
  e.target.value = ''
  if (!selected) return
  const previous = state?.url
  const connection = ws
  try {
    if (previous?.startsWith('sync:') && id !== owner) {
      const url = await sameFileURL(owner, selected)
      if (state?.url !== previous) return
      if (url !== previous) throw Error('文件不匹配，请选择与放映人相同的原文件')
      file = selected
      render()
      return
    }
    if (state || id !== owner) return
    const sync = $('syncOnly').checked
    const url = sync ? await sameFileURL(id, selected) : fileURL(id, selected)
    if (url.endsWith(':svpack')) {
      await readManifest({file:selected,size:selected.size},new AbortController().signal)
      if (!window.MediaSource && !window.ManagedMediaSource) throw Error('此浏览器不支持分段播放')
    }
    const session = sync ? null : await createSigner(url)
    if (ws !== connection || !room || state) return
    signer = session
    file = selected
    send({type:'video',event:'play',url,title:file.name,verify_key:signer?.publicKey,
      prebuffer:true,source_kbps:Number($('uploadLimit').value)})
  } catch (err) { report(err.message) }
}
$('openURL').onclick = () => $('network').showModal()
$('remote').onsubmit = e => {
  e.preventDefault()
  file = null
  send({type:'video',event:'play',url:$('url').value,title:'网络视频',prebuffer:true})
  $('network').close()
}
$('delegate').onchange = e => screening?.command('grant',{to_user_id:Number(e.target.value)})
$('toggle').onclick = () => screening?.command(state.paused ? 'play' : 'pause')
$('stop').onclick = () => send({type:'video',event:'stop',url:state.url})
$('leave').onclick = () => {
  if (id === owner && state && !confirm('退出将结束全场放映，确定离开？')) return
  ws.close()
  location.replace(location.pathname)
}
$('copy').onclick = () => $('invite').showModal()
$('share').hidden = !navigator.share
$('share').onclick = async () => {
  try { await navigator.share({title:'同幕 · 私人放映厅',url:location.href}) }
  catch (err) { if (err.name !== 'AbortError') $('copyURL').click() }
}
for (const field of ['inviteURL', 'roomCode']) $(field).onclick = e => e.target.select()
$('copyURL').onclick = async () => {
  try {
    await navigator.clipboard.writeText(location.href)
    $('invite').close()
    report('邀请链接已复制')
  } catch { $('inviteURL').select(); $('copyURL').textContent = '请手动复制上方链接' }
}
$('retry').onclick = () => {
  report('')
  if (video.src && !screening?.adaptive) video.load()
  else {
    screening?.close()
    screening = null
    render()
  }
}
document.addEventListener('visibilitychange', () => {
  if (room && !document.hidden) {
    measureClock()
    screening?.sync(true)
  }
})
setInterval(() => {
  const engine = screening?.engine
  const mb = n => (n/1048576).toFixed(1)
  const buffered = bufferedSeconds(video)
  if (!state) return
  if (engine && !file && !engine.stats.received && ![...engine.links.values()].some(link => link.open)) {
    $('stats').textContent = '正在连接 P2P 节点… 若长时间无响应，请检查 ICE 配置，或请放映人改用同片同步或直链。'
    return
  }
  if (state.url.startsWith('sync:')) {
    $('stats').textContent = '仅同步进度 · 视频留在本机' + (file ? ' · 已就绪' : ' · 等待选择文件')
    return
  }
  const parts = []
  if (engine) {
    const quality = screening.adaptive
    if (quality?.kbps) {
      parts.push((file ? '本机预览 ' : '自动画质 ') + quality.kbps + ' kbps')
      if (quality.quality.speed > 0) parts.push('估算下载 ' + Math.round(quality.quality.speed) + ' kbps')
    }
    if (engine.uploadKbps) parts.push('上传限速 ' + engine.uploadKbps + ' kbps')
    parts.push('P2P ' + [...engine.links.values()].filter(l=>l.open).length + ' 个节点',
      '上传 ' + mb(engine.stats.sent) + ' MiB')
    if (!file) parts.push('接收 ' + mb(engine.stats.received) + ' MiB', '来自观众 ' + mb(engine.stats.relayed) + ' MiB')
  } else parts.push('网络直链')
  if (!file && screening) {
    parts.push('已缓冲 ' + Math.floor(buffered) + ' 秒')
    let time = screening.stallSeconds
    if (screening.stallStart) time += (performance.now()-screening.stallStart)/1000
    if (!state.preparing) parts.push('卡顿 ' + screening.stalls + ' 次 / ' + time.toFixed(1) + ' 秒')
  }
  $('stats').textContent = parts.join(' · ')
}, 1000)
