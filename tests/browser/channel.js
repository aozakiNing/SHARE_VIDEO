(() => {
 class PC {
   constructor(){this.connectionState='new'}
   createDataChannel(label){
     const dc = {label,readyState:'connecting',bufferedAmount:0,send:data=>this.transmit(data),close:()=>{}}
     this.dc = dc
     return dc
   }
   transmit(data) {
     if(!(data instanceof Uint8Array) && !this.queue) return this.bus.postMessage({data})
     const now=performance.now()
     if (!window.first && data instanceof Uint8Array) window.first=now
     const elapsed=(now-window.first)/1000
     const kbps=elapsed<13 ? 1550 : elapsed<25 ? 390 : 1650
     this.queue=Math.max(this.queue||0,now)+(data.byteLength||0)*8/kbps
     setTimeout(()=>{if(this.bus)this.bus.postMessage({data:data instanceof Uint8Array?data.buffer:data})},Math.max(0,Math.ceil(this.queue-now)))
   }
   async createOffer(){return {type:'offer',sdp:crypto.randomUUID()}}
   async createAnswer(){return {type:'answer',sdp:this.remoteDescription.sdp}}
   async setLocalDescription(desc){
     this.localDescription=desc
     if(desc.type==='offer')this.listen(desc.sdp)
   }
   listen(key){
     this.bus=new BroadcastChannel(key)
     this.bus.onmessage=({data})=>{
       if(data.open)this.open()
       else if(data.close)this.dc.onclose?.()
       else this.dc.onmessage({data:data.data})
     }
   }
   open(){this.dc.readyState='open';this.connectionState='connected';this.dc.onopen()}
   async setRemoteDescription(desc){
     this.remoteDescription=desc
     if(desc.type==='offer'){
       this.listen(desc.sdp)
       this.ondatachannel({channel:this.createDataChannel('swarm-v2')})
     }else{
       this.bus.postMessage({open:true})
       this.open()
     }
   }
   close(){if(!this.bus)return;this.bus.postMessage({close:true});this.bus.close();this.bus=null}
 }
 window.RTCPeerConnection=PC
})()
