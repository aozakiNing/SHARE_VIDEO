import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'

test('worker returns bounded and suffix ranges, rejects invalid ranges',async()=>{
  const data = Uint8Array.from({length:200},(_,i)=>i)
  const listeners = {}
  const self = {
    addEventListener(name,fn){ listeners[name]=fn },
    location:{origin:'https://test.invalid'},
    clients:{get:async()=>({postMessage({pos,end},[port]){
      port.postMessage(data.slice(pos,Math.min(pos+32,end+1)))
      port.close()
    }})}
  }
  runInNewContext(readFileSync(new URL('../public/swarm-worker.js',import.meta.url),'utf8'),
    {self,URL,Response,MessageChannel,ReadableStream,setTimeout,clearTimeout})
  function read(range){
    let response
    listeners.fetch({clientId:'page',request:{
      url:'https://test.invalid/__swarm/01234567-0123-0123-0123-012345678901/200.mp4',
      destination:'video',headers:new Headers(range?{Range:range}:{})
    },respondWith(p){response=p}})
    return response
  }
  for(const [range,first,end] of [['bytes=11-87',11,87],['bytes=-13',187,199],['bytes=120-',120,199],['bytes=0-999',0,199],['',0,199]]){
    const response=await read(range)
    assert.equal(response.status,range?206:200)
    assert.equal(Number(response.headers.get('Content-Length')),end-first+1)
    assert.deepEqual(new Uint8Array(await response.arrayBuffer()),data.slice(first,end+1))
  }
  assert.equal((await read('bytes=300-')).status,416)
  assert.equal((await read('bytes=0-5,6-9')).status,416)
})
