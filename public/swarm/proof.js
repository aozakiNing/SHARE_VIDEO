// A fresh signing key belongs to exactly one screening. Send the public
// key once via the room and carry the proof alongside each relayed block.
const curve = {name:'ECDSA', namedCurve:'P-256'}
const algorithm = {name:'ECDSA', hash:'SHA-256'}
const encode = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)))
const decode = text => Uint8Array.from(atob(text), c => c.charCodeAt(0))

function message(url, index, bytes) {
  const prefix = new TextEncoder().encode(url + '/' + index + '/')
  const data = new Uint8Array(prefix.length + bytes.length)
  data.set(prefix)
  data.set(bytes, prefix.length)
  return data
}

export async function createSigner(url) {
  const {publicKey, privateKey} = await crypto.subtle.generateKey(curve, false, ['sign','verify'])
  return {
    publicKey: encode(await crypto.subtle.exportKey('raw', publicKey)),
    async sign(i, bytes) {
      return encode(await crypto.subtle.sign(algorithm, privateKey, message(url, i, bytes)))
    }
  }
}

export function createVerifier(url, publicKey) {
  let key
  return {
    async verify(i, bytes, signature) {
      try {
        key ??= crypto.subtle.importKey('raw', decode(publicKey), curve, false, ['verify'])
        return await crypto.subtle.verify(algorithm, await key, decode(signature), message(url, i, bytes))
      } catch { return false }
    }
  }
}
