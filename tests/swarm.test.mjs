import test from 'node:test'
import assert from 'node:assert/strict'
import {Swarm, BLOCK} from '../public/swarm/Swarm.js'

function wire(a,b) {
  const make = () => ({label:'swarm-v1',readyState:'open',bufferedAmount:0})
  const x = make(), y = make()
  x.send = data => queueMicrotask(() => y.onmessage({data: data instanceof Uint8Array ? data.buffer : data}))
  y.send = data => queueMicrotask(() => x.onmessage({data: data instanceof Uint8Array ? data.buffer : data}))
  for (const [node,id,dc] of [[a,b.id,x],[b,a.id,y]]) {
    const link = {id,have:new Set(),queue:[],pc:{close(){}}}
    node.links.set(id,link)
    node.attach(link,dc)
  }
  x.onopen()
  y.onopen()
}

test('three viewers including source, hash validation, relay, tail and fallback', async t => {
  const bytes = Uint8Array.from({length:BLOCK*4+173},(_,i)=>i%251)
  const nodes = [1,2,3].map(id => new Swarm({id,source:1,size:bytes.length,
    file:id===1?new Blob([bytes]):null,signal(){}}))
  t.after(()=>nodes.forEach(n=>n.close()))
  const [a,b,c]=nodes
  wire(a,b);wire(a,c);wire(b,c)
  await Promise.all([b.read(0),c.read(1)])
  await Promise.all([c.read(0),b.read(1)])
  assert.equal(a.stats.sent,2*BLOCK)
  assert.equal(b.stats.relayed,BLOCK)
  assert.equal(c.stats.relayed,BLOCK)
  assert.deepEqual(await b.read(4),bytes.slice(4*BLOCK))
  await b.read(2)
  b.cache.get(2).fill(0)
  assert.deepEqual(await c.read(2),bytes.slice(2*BLOCK,3*BLOCK))
  await b.read(3)
  b.cache.delete(3)
  assert.deepEqual(await c.read(3),bytes.slice(3*BLOCK,4*BLOCK))
  assert.equal(c.stats.relayed,BLOCK)
  await assert.rejects(b.read(5))
})

