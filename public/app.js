import { Screening } from './swarm/Screening.js'
import { fileURL } from './swarm/media.js'
const $ = id => document.getElementById(id)
const video = document.querySelector('video')
const report = msg => $('note').textContent = msg
const send = msg => { if (ws?.readyState === 1) ws.send(JSON.stringify(msg)) }
let ws, id, screening, file, state, users, room
const params = new URLSearchParams(location.hash.slice(1))
$('server').value = params.get('server') || localStorage.getItem('server') || location.origin.replace(/^http/,'ws') + '/ws'
$('key').value = params.get('room') || ''
$('name').value = localStorage.getItem('name') || ''
$('join').onsubmit = e => {
  e.preventDefault()
  try {
    const url = new URL($('server').value.trim().replace(/^http/,'ws'))
    if (!['ws:', 'wss:'].includes(url.protocol) || url.username || url.password) throw Error('请填写 ws:// 或 wss:// 地址')
    if (url.pathname === '/') url.pathname = '/ws'
    url.search = ''
    url.hash = ''
    const server = url.href
    url.searchParams.set('name', $('name').value.trim())
    if ($('key').value) url.searchParams.set('room', $('key').value)
    ws = new WebSocket(url)
    $('connect').disabled = true
    report('')
    ws.onmessage = e => {
      const msg = JSON.parse(e.data)
      if (msg.type === 'welcome') {
        id = msg.id
        room = msg.room
        $('key').value = room
        $('entry').hidden = true
        $('room').hidden = false
        $('status').textContent = '已连接 · ' + room.slice(0,8)
        localStorage.setItem('server', server)
        localStorage.setItem('name', $('name').value)
        history.replaceState(null,'','#' + new URLSearchParams({room,server}))
      } else if (msg.type === 'room') render(msg)
      else if (msg.type === 'watch-signal') screening?.receive(msg)
      else if (msg.type === 'error') report(msg.message)
    }
    ws.onclose = () => {
      screening?.close()
      screening = file = state = null
      $('entry').hidden = false
      $('room').hidden = true
      $('connect').disabled = false
      $('status').textContent = '已断开'
      if (!$('note').textContent) report('连接已关闭，请检查服务器地址和房间码')
    }
  } catch (err) { report(err.message) }
}

function render(msg) {
  state = msg.now_playing
  users = msg.users.sort((a,b) => a.id-b.id)
  const host = id === msg.owner_id
  $('start').hidden = !host || !!state
  $('controls').hidden = $('grant').hidden = !host || !state
  $('retry').hidden = !state
  $('toggle').textContent = state?.paused ? '继续' : '暂停'
  $('title').textContent = state?.title || (host ? '选择放映内容' : '等待放映人选择视频')
  $('role').textContent = !state ? '' : host || state.controller_id === id ? '你可以拖动播放进度' : '进度由放映人控制'
  $('users').replaceChildren()
  $('delegate').replaceChildren(new Option('仅放映人', '0'))
  for (const u of users) {
    const item = document.createElement('div')
    item.textContent = u.nickname + ' #' + u.id + (u.id === id ? ' · 我' : '') +
      (u.id === msg.owner_id ? ' · 放映人' : u.id === state?.controller_id ? ' · 可拖动' : '')
    $('users').append(item)
    if (u.id !== id) $('delegate').add(new Option(u.nickname + ' #' + u.id, u.id))
  }
  $('delegate').value = state?.controller_id || 0
  if (screening?.url !== state?.url) {
    screening?.close()
    screening = null
    report('')
    if (!state || state.source_id !== id) file = null
    if (!state) return
    else screening = new Screening({video, id, file, send, report, url:state.url,
      config:{iceServers:[{urls:'stun:stun.l.google.com:19302'}]}})
  }
  screening?.update(state, users)
}
$('file').onchange = e => {
  file = e.target.files[0]
  e.target.value = ''
  if (!file) return
  try { send({type:'video',event:'play',url:fileURL(id,file), title:file.name}) }
  catch (err) { report(err.message) }
}
$('remote').onsubmit = e => {
  e.preventDefault()
  send({type:'video',event:'play',url:$('url').value,title:'网络视频'})
}
$('delegate').onchange = e => screening.command('grant',{to_user_id:Number(e.target.value)})
$('toggle').onclick = () => screening.command(state.paused ? 'play' : 'pause')
$('stop').onclick = () => screening.command('stop')
$('leave').onclick = () => { ws.close(); location.replace(location.pathname) }
$('copy').onclick = async () => {
  try { await navigator.clipboard.writeText(location.href); report('邀请链接已复制') }
  catch { report('请复制浏览器地址栏中的邀请链接') }
}
$('retry').onclick = () => { report(''); video.load() }
setInterval(() => {
  const engine = screening?.engine
  const mb = n => (n/1048576).toFixed(1)
  $('stats').textContent = engine ? '已连接 ' + [...engine.links.values()].filter(l=>l.open).length +
    ' 个节点 · 上传 ' + mb(engine.stats.sent) + ' MB · 接收 ' + mb(engine.stats.received) +
    ' MB · 来自观众 ' + mb(engine.stats.relayed) + ' MB' : ''
}, 500)
