import {config} from './config.js'
import {normalize,wakePrefix} from './session.js'
import {nlpPower,normalizeSpeech,speechTokens} from './native.js'
import {action} from './actions.js'

const separator=/^(and|then|but|also|afterwards)$/
const unsafe=/^(no|not|never|dont|cannot|cant|wont|without|if|why|how|what|said|say|type|write|dictate|instead|मत|नहीं|వద్దు|చేయవద్దు|చేయకండి)$/
const good=c=>Number.isFinite(c)&&c>=config.commandConfidence
const phrase=words=>words.map(w=>w.word).join(' ')
export function firstPower(words){
  for(let i=0;i<words.length;i++){
    for(let n=Math.min(8,words.length-i);n>=2;n--){
      const part=words.slice(i,i+n),power=nlpPower(phrase(part))
      if(power===null)continue
      let start=i,end=i+n
      while(start>0&&!separator.test(normalizeSpeech(words[start-1].word)))start--
      while(end<words.length&&!separator.test(normalizeSpeech(words[end].word)))end++
      const before=words.slice(start,i).map(w=>normalizeSpeech(w.word))
      const after=words.slice(i+n,end).map(w=>normalizeSpeech(w.word))
      if(before.some(w=>unsafe.test(w))||after.some(w=>unsafe.test(w)))continue
      if(/^(in|after|the|a|an|my|your|his|her|their|table|wall)$/.test(after[0]||''))continue
      if(part.some(w=>!good(w.conf)))continue
      return {power,start:part[0].start,end:part.at(-1).end,index:i,length:n}
    }
  }
  return null
}
export function timedSpeech(raw,confidence,start,end){
  const tokens=speechTokens(raw)
  const conf=Number.isFinite(confidence)&&confidence>0?confidence:1
  return tokens.map((word,i)=>({word,conf,start:start+(end-start)*i/tokens.length,end:start+(end-start)*(i+1)/tokens.length}))
}
export class WakeSession{
  constructor(name,emit){
    this.names=[normalize(name).split(' ').filter(Boolean)].filter(n=>n.length)
    this.emit=emit
    this.deadline=this.wakeEnd=this.lastEnd=this.confirmUntil=-Infinity
    this.pending=[]
    this.state='UNINITIALIZED'
    this.set('STANDBY')
  }
  set(state,data){if(this.state!==state||data!==undefined)this.emit(this.state=state,data)}
  remaining(now){return Math.max(0,this.deadline-now)}
  tick(now){if(!this.remaining(now))this.set('STANDBY')}
  close(){this.deadline=this.wakeEnd=-Infinity;this.pending=[];this.set('STANDBY')}
  final(words,options={}){
    if(!words?.length||words.some(w=>!Number.isFinite(w.start)||!Number.isFinite(w.end)||w.end<w.start))return 'Invalid recognition'
    const end=words.at(-1).end
    if(end<=this.lastEnd)return 'Duplicate result ignored'
    const fresh=words.filter(w=>w.start>=this.lastEnd-0.001)
    this.lastEnd=end
    if(!fresh.length)return 'Duplicate result ignored'
    const count=wakePrefix(fresh,this.names,true)
    if(count){
      this.wakeEnd=fresh[count-1].end
      this.deadline=this.wakeEnd+config.commandWindowSeconds
      this.pending=[]
      this.set('ACTIVE_LISTENING')
    }
    const body=fresh.slice(count).filter(w=>w.start>=this.wakeEnd-0.001&&w.end<=this.deadline+0.001)
    if(!body.length){
      if(count)return 'Say one command within 3 seconds'
      if(fresh[0].start>=this.deadline)this.close()
      return 'Waiting for wake name'
    }
    if(!Number.isFinite(this.deadline)||body[0].start>=this.deadline)return 'Waiting for wake name'
    const text=phrase(body)
    const literal=options.literalOnly?text:/^(type|write|dictate) (.+)$/.exec(text)?.[2]
    const edit=literal?null:action(text)
    // Preserve a short incomplete phrase across decoder finals, not an
    // arbitrary previous utterance. A new wake always clears this buffer.
    const prior=this.pending
    this.pending=[]
    const combined=prior.length&&body[0].start-prior.at(-1).end<=0.7?[...prior,...body]:body
    let selected=literal||edit?null:firstPower(combined)
    if(selected&&options.alternatives?.some(alt=>{
      if(!good(alt.confidence))return false
      const seq=timedSpeech(alt.text,alt.confidence,fresh[0].start,end)
      const skip=wakePrefix(seq,this.names,true)
      const other=firstPower(seq.slice(skip))
      return other!==null&&other.power!==selected.power
    }))return 'Uncertain command; repeat the name and instruction'
    if(selected&&options.blocked&&!options.orderedEvidence)return 'Conflicting command ignored'
    if(selected){
      this.confirmUntil=-Infinity
      this.deadline=this.wakeEnd=-Infinity;this.pending=[]
      this.set('COMMAND_EXECUTED',selected.power)
      this.set('STANDBY')
      return (selected.power?'Bulb ON':'Bulb OFF')+' · Say the name again'
    }
    if(edit&&!options.blocked&&body.every(w=>good(w.conf))){
      const confirmed=body[0].start<this.confirmUntil
      this.deadline=this.wakeEnd=-Infinity;this.pending=[]
      if(edit.kind==='clear'){this.confirmUntil=end+config.commandWindowSeconds;edit.kind='prompt'}
      else if(edit.kind==='confirm'){
        if(!confirmed){this.set('STANDBY');return 'Nothing to confirm'}
        edit.kind='clear';this.confirmUntil=-Infinity
      }else this.confirmUntil=-Infinity
      if(edit.kind!=='sleep')this.set('VOICE_ACTION',edit)
      this.set('STANDBY')
      return 'Voice action complete · Say the name again'
    }
    if(literal&&body.every(w=>good(w.conf))){
      this.deadline=this.wakeEnd=-Infinity;this.pending=[]
      this.set('TRANSCRIBING',literal);this.set('STANDBY')
      return 'Added to notes · Say the name again'
    }
    // Hold only a plausible incomplete device phrase or negation.
    if(combined.length<=8&&/^(?:(?:please |kindly |do not |dont |never |turn |switch |power |the |my )*(?:bulb|light|lamp)?|do not|dont|never)$/.test(normalizeSpeech(phrase(combined))))this.pending=combined
    return 'Listening for bulb on or bulb off'
  }
}
