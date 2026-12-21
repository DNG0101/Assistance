// 100 ms, 16 kHz packets. Bounded pre-roll, speech qualification, endpoint
// silence and utterance limit, inspired by streaming VAD and keyword spotters.
export class UtteranceBuffer {
  constructor({pre=3,silence=6,max=120,minVoice=2}={}){
    this.pre=pre;this.silence=silence;this.max=max;this.minVoice=minVoice
    this.reset()
  }
  reset(){this.history=[];this.active=[];this.voice=0;this.quiet=0;this.start=0;this.last=0}
  add(packet,t,above,voiced){
    if(!this.active.length){
      if(!above || !voiced){
        this.history.push(packet.slice())
        if(this.history.length>this.pre)this.history.shift()
        return null
      }
      this.start=Math.max(0,t-(this.history.length+1)/10)
      this.active=this.history
      this.history=[]
    }
    this.active.push(packet.slice())
    if(voiced && above)this.voice++
    if(above){this.quiet=0;this.last=t}else this.quiet++
    if(this.quiet<this.silence && this.active.length<this.max)return null
    const frames=this.active.slice(0,this.active.length-Math.max(0,this.quiet-2))
    const end=this.last
    const start=this.start
    const valid=this.voice>=this.minVoice && frames.length>=3 && end>start
    this.reset()
    if(!valid)return null
    const pcm=new Float32Array(frames.length*1600)
    frames.forEach((frame,i)=>pcm.set(frame,i*1600))
    return {pcm,start,end}
  }
}
