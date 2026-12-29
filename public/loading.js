import {bufferedSeconds} from './swarm/adaptive.js'
import {portrait} from './portraits.js'

const $ = id => document.getElementById(id)

export function setupLobby(send,now) {
  let state,users,id,video,file,last,group=0,timer,signature
  const box = $('lobby')
  const player = box.parentElement
  $('automatic').onchange = e => send({type:'countdown',url:state.url,prebuffer:e.target.checked})
  $('prev').onclick = () => { group--; paint() }
  $('next').onclick = () => { group++; paint() }

  function tick() {
    let percent = 0
    const ahead = bufferedSeconds(video)
    if (!video.hidden && video.readyState >= 2 && !video.seeking) {
      const left = video.duration - video.currentTime
      const goal = Number.isFinite(left) ? Math.max(0.01, Math.min(8,left)) : 8
      percent = (file || ahead >= goal-0.08) ? 100 : Math.min(95, Math.floor(ahead/goal*20)*5)
    }
    if (last !== percent) {
      last = percent
      send({type:'buffered',url:state.url,seek_id:state.seek_id || 0,percent})
    }
    const seconds = state.countdown ? Math.max(1, Math.ceil((state.countdown-now())/1000)) : 0
    if (!box.hidden) {
      const title = seconds ? seconds+' 秒后开场' : '等待开场'
      if ($('lobbyTitle').textContent !== title) $('lobbyTitle').textContent = title
      $('loadingHint').textContent = seconds ? '即将同步播放' :
        users.size === 1 ? '邀请好友加入，或直接开始放映' :
        id === state.source_id ? (state.manual ? '手动开播 · 等待你的指令' : '九成观众就绪后，倒计时 3 秒开场') :
        percent === 100 ? '已准备好 · 等待其他观众' : '正在预缓冲 · ' + ahead.toFixed(1) + ' / 8 秒'
    }
    paint()
  }

  function paint() {
    if (box.hidden) return
    const pct = uid => uid===id ? last : state.buffers?.[uid] || 0
    const all = [...users.values()].filter(u => u.v2)
    const columns = Math.max(2,Math.min(5,Math.floor((box.clientWidth-12)/135)))
    const sorted = all.sort((a,b) => {
      const rank = u => u.id===id ? -1 : Number(pct(u.id)===100)
      return rank(a)-rank(b) || a.id-b.id
    })
    const pages = Math.max(1,Math.ceil(all.length/columns))
    group = Math.max(0, Math.min(group,pages-1))
    $('pages').hidden = pages<=1
    $('prev').disabled = !group
    $('next').disabled = group+1===pages
    $('pageNumber').textContent = (group+1)+' / '+pages
    const list = sorted.slice(group*columns, (group+1)*columns)
    const key = list.map(u=>u.id).join(',')
    if (key!==signature) {
      signature = key
      $('portraits').replaceChildren(...list.map(u=>{
        const el = document.createElement('div')
        el.className = 'portrait'
        el.innerHTML = portrait(u.id) + '<span></span><strong></strong><progress max="100" value="0"></progress><small></small>'
        el.querySelector('strong').textContent = u.nickname
        el.title = u.nickname+' #'+u.id
        el.querySelector('span').textContent = (u.id===state.source_id ? '放映人' : '观众')+(u.id===id ? ' · 我':'')
        return el
      }))
    }
    list.forEach((u,i)=>{
      const el = $('portraits').children[i]
      const value = pct(u.id)
      el.classList.toggle('ready',value===100)
      const meter = el.querySelector('progress')
      if (meter.value !== value) meter.value = value
      el.querySelector('small').textContent = value===100 ? '✓ 已就绪' : value+'%'
    })
    const avg = Math.floor(all.reduce((n,u)=>n+pct(u.id),0)/Math.max(1,all.length))
    $('readyCount').textContent = '就绪 '+all.filter(u=>pct(u.id)===100).length+' / '+all.length
    if ($('groupProgress').value !== avg) $('groupProgress').value = avg
    $('groupPercent').textContent = avg+'%'
  }

  return {
    update(next,members,me,v,hasFile) {
      if (state?.url!==next?.url || state?.seek_id!==next?.seek_id) {
        signature = last = null
        group = 0
      }
      state = next
      users = members
      id = me
      video = v
      file = hasFile
      clearInterval(timer)
      box.hidden = !state?.preparing || video.hidden
      player.classList.toggle('preparing',!box.hidden)
      if (video) video.inert = !box.hidden
      $('advance').hidden = box.hidden || id!==state.source_id
      $('automatic').checked = !state?.manual
      $('role').hidden = !$('advance').hidden
      if (box.hidden) return
      tick()
      timer = setInterval(tick,400)
    }
  }
}
