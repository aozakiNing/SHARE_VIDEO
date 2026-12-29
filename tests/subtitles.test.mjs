import test from 'node:test'
import assert from 'node:assert/strict'
import {normalizeCaptions, setupSubtitles} from '../public/subtitles.js'

test('SRT, WebVTT and malformed input', () => {
  const srt = '\uFEFF1\r\n00:00:01,100 --> 00:00:02,500\r\n你好\r\nHello'
  assert.equal(normalizeCaptions(srt), 'WEBVTT\n\n1\n00:00:01.100 --> 00:00:02.500\n你好\nHello\n')
  const vtt = 'WEBVTT\n\n00:01.000 --> 00:03.000 align:start\n字幕\n'
  assert.equal(normalizeCaptions(vtt), vtt)
  assert.throws(() => normalizeCaptions('invalid'))
})

test('adding or switching personal tracks sends no messages, including for the host', async t => {
  const ui = {}
  globalThis.document = {
    getElementById: id => ui[id] ??= {},
    createElement: () => ({track:{},remove(){}})
  }
  globalThis.Option = class { constructor(text,value){Object.assign(this,{text,value})} }
  t.after(()=>{delete globalThis.document; delete globalThis.Option})
  const sent = []
  const video = {append(){}}
  const captions = setupSubtitles(video, m => sent.push(m), assert.fail)
  Object.assign(ui.captions,{add(){},replaceChildren(){}})
  for (const host of [true,false]) {
    captions.update({url:'p2p:video'},host)
    assert.equal(ui.publishCaption.hidden,!host)
    const files = [new File(['1\n00:00:00,000 --> 00:00:02,000\nsecret'],'personal.srt')]
    await ui.captionFile.onchange({target:{files}})
    for (const value of ['', 'local-1']) {
      ui.captions.value = value
      ui.captions.onchange()
    }
    captions.update(null,false)
  }
  assert.deepEqual(sent,[])
})
