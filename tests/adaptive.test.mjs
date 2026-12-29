import test from 'node:test'
import assert from 'node:assert/strict'
import {Quality, bufferedSeconds, parseManifest} from '../public/swarm/adaptive.js'
import {Screening} from '../public/swarm/Screening.js'

const levels = [244,424,704,1164,2064].map(kbps=>({kbps,init:100,sizes:[kbps*500]}))

test('reserve headroom, step up slowly, downshift and recover',()=>{
  const q=new Quality(1000)
  q.sample(500000,1000)
  assert.equal(q.next(levels,0,3),0)
  q.level=q.next(levels,0,12)
  assert.equal(q.level,1)
  q.level=q.next(levels,0,19)
  assert.equal(q.level,2)
  assert.equal(q.next(levels,0,20),2)
  for(let i=0;i<6;i++) q.sample(40000,1000)
  assert.equal(q.next(levels,0,18),0)
  q.level=0
  for(let i=0;i<5;i++) q.sample(180000,1000)
  assert.equal(q.next(levels,0,15),1)
})

test('pack index offsets match concatenated tracks, reject truncation and invalid timelines',()=>{
  const encode=durations=>new TextEncoder().encode(JSON.stringify({version:1,durations,levels}))
  const bytes=encode([4])
  const total=4+bytes.length+levels.reduce((s,l)=>s+l.init+l.sizes[0],0)
  const data=parseManifest(bytes,total)
  assert.equal(data.levels[0].positions[0],4+bytes.length+500)
  assert.equal(data.levels.at(-1).positions[0]+levels.at(-1).sizes[0],total)
  assert.throws(()=>parseManifest(bytes,total-1))
  assert.throws(()=>parseManifest(encode([-1]),total))
})

test('do not seek across an unbuffered gap when falling behind',()=>{
  const video={currentTime:5,readyState:3,paused:false,duration:100,
    buffered:{length:2,start:i=>[0,10][i],end:i=>[5.4,50][i]}}
  const s={video,state:{started_at:new Date(0).toISOString(),paused:false},auto:true,now:()=>11000}
  assert.ok(bufferedSeconds(video)<0.5)
  Screening.prototype.sync.call(s,false)
  assert.equal(video.currentTime,5)
  video.buffered.end=()=>30
  Screening.prototype.sync.call(s,false)
  assert.equal(video.currentTime,11)
  s.now=()=>11600
  Screening.prototype.sync.call(s,false)
  assert.equal(video.playbackRate,1.04)
})

test('a fully cached downstream path can step up without exceeding the host cap',()=>{
  const q = new Quality(512)
  q.sample(0,1)
  q.sample(0,1)
  assert.equal(q.next(levels,0,20),1)
  q.level=1
  assert.equal(q.next(levels,0,20),1)
  assert.equal(q.next(levels,0,4),0)
})
