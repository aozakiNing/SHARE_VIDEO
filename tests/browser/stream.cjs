// Optional integration test: real Go room, two Chromium tabs and MSE,
// with an ordered, rate-limited in-browser replacement for WebRTC.
const {chromium} = require('playwright')
const assert = require('node:assert/strict')
const path = require('node:path')

async function main() {
  const [url, pack] = process.argv.slice(2)
  if (!pack) throw Error('Usage: node tests/browser/stream.cjs http://localhost:8092 movie.svpack')
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM,
    args:['--autoplay-policy=no-user-gesture-required']
  })
  try {
    const ctx = await browser.newContext()
    await ctx.addInitScript({path:path.join(__dirname,'channel.js')})
    const errors = []
    const levels = []
    async function join(invite,name,width) {
      const page = await ctx.newPage()
      page.on('pageerror',e=>errors.push(e.message))
      page.on('websocket', socket=>socket.on('framereceived',({payload})=>{
        const msg = JSON.parse(payload)
        if (msg.type==='quality') levels.push(msg.level)
      }))
      await page.setViewportSize({width,height:850})
      await page.goto(invite)
      await page.fill('#name',name)
      await page.click('#connect')
      await page.waitForSelector('#room')
      return page
    }
    const host = await join(url,'放映人',1366)
    const guest = await join(host.url(),'观众',390)
    await guest.evaluate(()=>{
      const v=document.querySelector('video')
      let playing=false
      window.stalls=0
      v.addEventListener('playing',()=>{playing=true})
      v.addEventListener('waiting',()=>{if(playing && !v.seeking) window.stalls++})
    })
    await host.setInputFiles('#file',pack)
    await guest.waitForSelector('#lobby')
    assert.equal(await guest.locator('.portrait').count(),2)
    assert.ok(await guest.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    await guest.waitForFunction(()=>document.querySelector('video').currentTime>0.1)
    const started=Date.now()
    await guest.waitForFunction(()=>document.querySelector('video').currentTime>=60,null,{timeout:85000})
    const stalls=await guest.evaluate(()=>window.stalls)
    console.log({stalls, levels, elapsedSeconds:(Date.now()-started)/1000})
    assert.deepEqual(errors,[])
    assert.equal(stalls,0)
    assert.ok(levels.some(level=>level>0))
    assert.ok(levels.some((level,i)=>i && level<levels[i-1]))
    assert.ok(levels.at(-1)>0)
    await host.click('#stop')
    await guest.waitForSelector('#waiting')
  } finally {await browser.close()}
}
main().catch(err=>{console.error(err);process.exitCode=1})
