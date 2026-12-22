import {config} from './config.js'
import {normalize,wakePrefix} from './session.js'
import {nlpPower,normalizeSpeech,speechTokens} from './native.js'
import {action} from './actions.js'

const separator=/^(and|then|but|also|afterwards)$/
const unsafe=/^(no|not|never|dont|cannot|cant|wont|without|if|why|how|what|said|say|type|write|dictate|instead|मत|नहीं|వద్దు|చేయవద్దు|చేయకండి)$/
const good=c=>Number.isFinite(c)&&c>=config.commandConfidence
const phrase=words=>words.map(w=>w.word).join(' ')
const contiguous=words=>words.every((w,i)=>!i||w.start-words[i-1].end<=config.commandTailSeconds)
const incomplete=words=>words.length>0&&words.length<=8&&words.every(w=>good(w.conf))&&/^(?:do not|dont|never|(?:(?:please|kindly|turn|switch|power|put|the|my|do not|dont|never) )*(?:bulb|bulbs|light|lights|lamp|lamps|light bulb)|(?:turn|switch|power|put)(?: (?:on|off|the|my))?|లైట్|బల్బ్|బల్బు|దీపం|लाइट|बल्ब|बत्ती)$/.test(normalizeSpeech(phrase(words)))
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
    if(this.names[0]?.length===1&&/^[a-z]{3,}ju$/.test(this.names[0][0]))this.names.push([this.names[0][0].slice(0,-1)+'oo'])
    this.emit=emit
    this.deadline=this.baseDeadline=this.hardDeadline=this.activityUntil=this.wakeEnd=this.lastEnd=this.confirmUntil=-Infinity
    this.pending=[]
    this.actions=0
    this.state='UNINITIALIZED'
    this.set('STANDBY')
  }
  set(state,data){if(this.state!==state||data!==undefined)this.emit(this.state=state,data)}
  remaining(now){return Math.max(0,Math.max(this.deadline,this.activityUntil)-now)}
  speech(now,onset=now){
    if(Number.isFinite(this.baseDeadline)&&onset>=this.wakeEnd&&onset<=this.baseDeadline&&now<=this.hardDeadline)
      this.activityUntil=Math.min(this.hardDeadline,now+config.commandTailSeconds)
  }
  tick(now){if(!this.remaining(now))this.set('STANDBY')}
  close(){this.deadline=this.baseDeadline=this.hardDeadline=this.activityUntil=this.wakeEnd=-Infinity;this.pending=[];this.set('STANDBY')}
  final(words,options={}){
    if(!words?.length||words.some(w=>!Number.isFinite(w.start)||!Number.isFinite(w.end)||w.end<w.start))return 'Invalid recognition'
    const end=words.at(-1).end
    if(end<=this.lastEnd)return 'Duplicate result ignored'
    const fresh=words.filter(w=>w.start>=this.lastEnd-0.001)
    this.lastEnd=end
    if(!fresh.length)return 'Duplicate result ignored'
    // Split repeated wakes in one final result. Process in chronological
    // order; stop after the first action, and never carry an old prefix
    // through a new wake. Literal dictation must retain its spoken name.
    const initial=wakePrefix(fresh,this.names,true)
    if(!options.literalOnly&&!/^(type|write|dictate)\b/.test(phrase(fresh.slice(initial)))){
      for(let i=Math.max(1,initial);i<fresh.length;i++){
        if(!wakePrefix(fresh.slice(i),this.names,true))continue
        const savedEnd=this.lastEnd,previous=this.actions
        this.lastEnd=fresh[0].start-0.002
        const result=this.final(fresh.slice(0,i),{...options,alternatives:[]})
        if(this.actions!==previous){this.lastEnd=savedEnd;return result}
        return this.final(fresh.slice(i),options)
      }
    }
    const count=initial
    if(count){
      this.wakeEnd=fresh[count-1].end
      this.baseDeadline=this.deadline=this.wakeEnd+config.commandWindowSeconds
      this.hardDeadline=this.wakeEnd+config.commandMaxSeconds
      this.activityUntil=-Infinity
      this.pending=[]
      this.set('ACTIVE_LISTENING')
    }
    const body=fresh.slice(count).filter(w=>w.start>=this.wakeEnd-0.001&&w.start<=this.hardDeadline+0.001)
    if(!body.length){
      if(count)return 'Start a command within 4 seconds'
      if(fresh[0].start>=this.deadline)this.close()
      return 'Waiting for wake name'
    }
    if(!Number.isFinite(this.baseDeadline)||body[0].start>this.deadline+0.001){this.close();return 'Waiting for wake name'}
    const text=phrase(body)
    const literal=options.literalOnly?text:/^(type|write|dictate) (.+)$/.exec(text)?.[2]
    const edit=literal?null:action(text)
    // Preserve a short incomplete phrase across decoder finals, not an
    // arbitrary previous utterance. A new wake always clears this buffer.
    const prior=this.pending
    this.pending=[]
    const combined=prior.length&&body[0].start-prior.at(-1).end<=config.commandTailSeconds?[...prior,...body]:body
    let selected=literal||edit?null:firstPower(combined)
    const hypothesis=alt=>{
      const seq=timedSpeech(alt.text,alt.confidence,fresh[0].start,end)
      const skip=wakePrefix(seq,this.names,true)
      if(!!skip!==!!count)return null
      return firstPower(seq.slice(skip))
    }
    const alternatives=(options.alternatives||[]).filter(a=>good(a.confidence))
    if(!selected&&!literal&&!edit&&alternatives.length){
      const repaired=combined.map(w=>({...w,word:/^(ball|bowl|well|bulbs)$/.test(w.word)?'bulb':w.word==='of'?'off':w.word}))
      const changed=repaired.some((w,i)=>w.word!==combined[i].word)
      const candidate=changed?firstPower(repaired):null
      if(candidate&&alternatives.some(a=>hypothesis(a)?.power===candidate.power))
        selected=candidate
    }
    const eligible=(start,finish,seq)=>start<=this.baseDeadline+0.001&&finish<=this.hardDeadline+0.001&&contiguous(seq)
    if(selected&&!eligible(selected.start,selected.end,combined.slice(selected.index,selected.index+selected.length)))selected=null
    if(selected&&alternatives.some(alt=>{
      const other=hypothesis(alt)
      if(other!==null)return other.power!==selected.power
      const words=speechTokens(alt.text).map(normalizeSpeech)
      return words.some(w=>unsafe.test(w))&&words.some(w=>/^(bulb|light|lights|lamp|on|off)$/.test(w))
    }))return 'Uncertain command; repeat the name and instruction'
    if(selected&&options.blocked&&!options.orderedEvidence)return 'Conflicting command ignored'
    if(selected){
      this.confirmUntil=-Infinity
      this.deadline=this.baseDeadline=this.hardDeadline=this.activityUntil=this.wakeEnd=-Infinity;this.pending=[]
      this.actions++
      this.set('COMMAND_EXECUTED',selected.power)
      this.set('STANDBY')
      return (selected.power?'Bulb ON':'Bulb OFF')+' · Say the name again'
    }
    if(edit&&!options.blocked&&body.every(w=>good(w.conf))&&eligible(body[0].start,body.at(-1).end,body)){
      const confirmed=body[0].start<this.confirmUntil
      this.deadline=this.baseDeadline=this.hardDeadline=this.activityUntil=this.wakeEnd=-Infinity;this.pending=[]
      if(edit.kind==='clear'){this.confirmUntil=end+config.commandWindowSeconds;edit.kind='prompt'}
      else if(edit.kind==='confirm'){
        if(!confirmed){this.set('STANDBY');return 'Nothing to confirm'}
        edit.kind='clear';this.confirmUntil=-Infinity
      }else this.confirmUntil=-Infinity
      this.actions++
      if(edit.kind!=='sleep')this.set('VOICE_ACTION',edit)
      this.set('STANDBY')
      return 'Voice action complete · Say the name again'
    }
    if(literal&&body.every(w=>good(w.conf))&&eligible(body[0].start,body.at(-1).end,body)){
      this.deadline=this.baseDeadline=this.hardDeadline=this.activityUntil=this.wakeEnd=-Infinity;this.pending=[]
      this.actions++
      this.set('TRANSCRIBING',literal);this.set('STANDBY')
      return 'Added to notes · Say the name again'
    }
    if(incomplete(combined)&&eligible(combined[0].start,combined.at(-1).end,combined)){
      this.pending=combined
      this.deadline=Math.max(this.baseDeadline,Math.min(this.hardDeadline,combined.at(-1).end+config.commandTailSeconds))
      this.set('ACTIVE_LISTENING')
      return 'Command started · finish your instruction'
    }
    this.deadline=this.baseDeadline
    if(body.at(-1).end>this.baseDeadline)this.close()
    return 'Listening for bulb on or bulb off'
  }
}
