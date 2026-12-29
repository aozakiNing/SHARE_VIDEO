import test from 'node:test'
import assert from 'node:assert/strict'
import {Swarm, BLOCK, TREE_BLOCK} from '../public/swarm/Swarm.js'

import {createSigner, createVerifier} from '../public/swarm/proof.js'

function wire(a,b) {
  const make = () => ({label:a.proof?'swarm-v2':'swarm-v1',readyState:'open',bufferedAmount:0})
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


async function tree(t, count, bytes) {
  const signer = await createSigner('p2p:test')
  const nodes = Array.from({length:count}, (_, k) => new Swarm({
    id: k+1, source: 1, size: bytes.length, signal(){},
    file: k ? null : new Blob([bytes]),
    proof: k ? createVerifier('p2p:test', signer.publicKey) : signer
  }))
  t.after(() => nodes.forEach(n => n.close()))
  function connect(active) {
    for (const node of active) node.update(active.map(n => n.id))
    for (const node of active) {
      assert.ok(node.members.length <= 7)
      for (const id of node.members) {
        const other = nodes[id-1]
        assert.ok(other.members.includes(node.id))
        if (!node.links.has(id)) wire(node, other)
      }
    }
  }
  connect(nodes)
  return {nodes, connect}
}

test('100 simultaneous viewers share a single copy, including the last partial block', async t => {
  const bytes = Uint8Array.from({length:TREE_BLOCK*4+71}, (_,i) => i%197)
  const {nodes} = await tree(t, 101, bytes)
  const [host,...viewers] = nodes
  assert.equal(host.links.size,2)
  assert.equal(nodes.reduce((n,p) => n+p.links.size,0)/2,248)
  await Promise.all(viewers.map(p => Promise.all([0,1,2,3,4].map(async i => {
    assert.deepEqual(await p.read(i), bytes.slice(i*TREE_BLOCK,(i+1)*TREE_BLOCK))
  }))))
  assert.equal(host.stats.sent, bytes.length)
  assert.equal(viewers.reduce((n,p) => n+p.stats.relayed,0),99*bytes.length)
})

test('a late leaf can drive upstream pulls, reject a corrupted relay and survive departures', async t => {
  const bytes = new Uint8Array(TREE_BLOCK*2).fill(44)
  const {nodes,connect} = await tree(t, 19, bytes)
  const leaf = nodes.at(-1)
  const primary = nodes[leaf.route.parents[0]-1]
  await primary.read(0)
  primary.cache.get(0).fill(0)
  assert.deepEqual(await leaf.read(0), bytes.slice(0,TREE_BLOCK))
  connect(nodes.filter(n => n.id !== 2 && n !== primary))
  assert.deepEqual(await leaf.read(1), bytes.slice(TREE_BLOCK))
})

test('first-hop peers can cover one missing host connection', async t => {
  const bytes = new Uint8Array(TREE_BLOCK).fill(32)
  const {nodes:[host, a, b]} = await tree(t, 3, bytes)
  a.drop(host.id)
  host.drop(a.id)
  const both = Promise.all([a.read(0), b.read(0)])
  a.pending.get(0).start -= 2000
  a.links.get(b.id).opened -= 2000
  a.tick()
  for (const block of await both) assert.deepEqual(block,bytes)
  assert.equal(host.stats.sent,TREE_BLOCK)
})

test('proofs are bound to the session and block number', async () => {
  const a = await createSigner('one')
  const bytes = new Uint8Array([1,2,3])
  const sig = await a.sign(0, bytes)
  const verify = createVerifier('one', a.publicKey)
  assert.equal(await verify.verify(0, bytes, sig), true)
  assert.equal(await verify.verify(1, bytes, sig), false)
  assert.equal(await createVerifier('two', a.publicKey).verify(0, bytes, sig), false)
})

test('100 viewers, 768 kbps source and 2 Mbps relay budgets, no duplicate source blocks', async t => {
  const bytes = new Uint8Array(TREE_BLOCK * 4).fill(91)
  const {nodes} = await tree(t,101,bytes)
  const [host,...viewers] = nodes
  host.uploadKbps = 768
  for (const viewer of viewers) viewer.uploadKbps = 2000
  const start = performance.now()
  await Promise.all(viewers.map(v => Promise.all([0,1,2,3].map(i => v.read(i)))))
  const elapsed = performance.now()-start
  assert.ok(elapsed >= (bytes.length-12288)*8/768-20, 'upload cap applies across both host links')
  assert.equal(host.stats.sent,bytes.length)
  for (const v of viewers) assert.equal(v.stats.received,bytes.length)
  t.diagnostic('Last block verified after '+Math.round(elapsed)+' ms')
})
