// Browser Web Speech adapter and bounded natural-language command router.
// No API credentials or training. The browser may use a remote speech service.
export function normalizeSpeech(value) {
  return String(value ?? '').normalize('NFKC').toLowerCase()
    .replace(/[’']/g, '').replace(/[^\p{L}\p{M}\p{N}\s]/gu,' ')
    .replace(/\s+/g,' ').trim()
}
export function nlpPower(value, names = []) {
  let text = normalizeSpeech(value)
  if (!text) return null
  const targets = names.map(normalizeSpeech).filter(Boolean).sort((a,b)=>b.length-a.length)
  for (const name of targets) {
    for (const prefix of ['hey '+name, 'ok '+name, 'okay '+name, name]) {
      if (text.startsWith(prefix+' ')) {
        text = text.slice(prefix.length+1)
        break
      }
    }
  }
  text = text.replace(/^(?:(?:please|kindly|can you|could you|would you) )+/,'')
    .replace(/(?: please| kindly| now| thanks)+$/,'')
  if (/\b(?:not|no|never|dont|cannot|cant|wont|without|if|why|how|what|said|say|type|write|dictate|instead)\b/.test(text)) return null
  const device = '(?:the |my )?(?:bulb|bulbs|light|lights|lamp|lamps|light bulb)'
  const verb = '(?:turn|switch|put|power)'
  for (const [direction,power] of [['on',true],['off',false]]) {
    if (new RegExp('^(?:'+device+' '+direction+'|'+direction+' '+device+'|'+verb+' '+direction+' '+device+'|'+verb+' '+device+' '+direction+'|'+device+' '+direction+' (?:chey|cheyyi|cheyandi|chేయి|karo|kar do))$').test(text)) return power
  }
  if (/^(?:turn|switch|power) (?:it )?on$/.test(text)) return true
  if (/^(?:turn|switch|power) (?:it )?off$/.test(text)) return false
  if (/^(?:బల్బ్|బల్బు|లైట్|దీపం) (?:ఆన్|ఆన్ చేయి|ఆన్ చేయండి|వెలిగించు)$/.test(text)) return true
  if (/^(?:బల్బ్|బల్బు|లైట్|దీపం) (?:ఆఫ్|ఆఫ్ చేయి|ఆఫ్ చేయండి|ఆర్పు|ఆపేయి|ఆపండి)$/.test(text)) return false
  if (/^(?:లైట్|బల్బ్|బల్బు|దీపం) (?:వేయి|వేయండి|వెలిగించండి)$/.test(text)) return true
  if (/^(?:बल्ब|लाइट|बत्ती) (?:ऑन|चालू|ऑन करो|चालू करो|चालू कर दो|जला दो)$/.test(text)) return true
  if (/^(?:बल्ब|लाइट|बत्ती) (?:ऑफ|बंद|ऑफ करो|बंद करो|बंद कर दो|बुझा दो)$/.test(text)) return false
  if (/^(?:bulb|light|batti) (?:chalu karo|chalu kar do|jala do|veyi|veyyi|veyandi)$/.test(text)) return true
  if (/^(?:bulb|light|batti) (?:band karo|band kar do|bujha do|apeyyi|aapeyyi|apandi)$/.test(text)) return false
  const telugu='(?:బల్బ్|బల్బు|లైట్|దీపం|bulb|light)'
  const hindi='(?:बल्ब|लाइट|बत्ती|bulb|light)'
  if(new RegExp('^(?:'+telugu+' (?:ఆన్|on) (?:చేయి|చేయండి|చెయ్యి|చెయ్యండి)|(?:ఆన్|on) '+telugu+')
}
// Alternative hypotheses can rescue a short command only when the
// highest-ranked text has device/direction evidence, with no polarity conflict.
export function choosePower(raw,confidence,alternatives=[],names=[]){
  const first=nlpPower(raw,names)
  const text=normalizeSpeech(raw)
  // Explicit literal dictation must remain text, even when it contains
  // appliance words. Ordinary questions and negative notes also remain text.
  if (/\b(?:type|write|dictate)\b/.test(text))
    return {power:null,blocked:false}
  const good=c=>!Number.isFinite(c)||c===0||c>=0.5
  const votes=alternatives.slice(0,3).filter(a=>good(a.confidence))
    .map(a=>nlpPower(a.text,names)).filter(p=>p!==null)
  const device=/\b(?:bulb|bulbs|light|lights|lamp|lamps|well|ball|bowl)\b/.test(text)
  const direction=/\b(?:on|off)\b/.test(text)
  if (/\b(?:not|no|never|dont|cannot|cant|wont|without|if|why|how|what|said|say|instead)\b/.test(text))
    return {power:null,blocked:(device&&direction)||votes.length>0}
  if(first!==null){
    if(!good(confidence)||votes.some(p=>p!==first))return {power:null,blocked:true}
    return {power:first,blocked:false}
  }
  // The alternative must corroborate a complete command shape, not just a
  // mention of a device and direction in unrelated conversation.
  const repaired=text.replace(/\b(?:well|ball|bowl|bulbs?)\b/g,'bulb')
  const candidate=nlpPower(repaired,names)
  if(candidate===null)return {power:null,blocked:device&&direction&&votes.length>0}
  if(!good(confidence)||!votes.length||votes.some(p=>p!==candidate))
    return {power:null,blocked:true}
  return {power:candidate,blocked:false}
}
export function browserRecognizer(scope = globalThis) {
  return scope.SpeechRecognition || scope.webkitSpeechRecognition || null
}
// Like JSVoice/annyang, use final results only, restart cleanly after service
// endpoints, and keep permission failures separate from transient failures.
export function startBrowserSpeech({Ctor,lang,local=false,onText,onState,onFailure,hints=[],
  schedule=(fn,ms)=>setTimeout(fn,ms),cancel=id=>clearTimeout(id),startupMs=30000}) {
  const r = new Ctor()
  if (local && !('processLocally' in r)) throw Error('On-device recognition unavailable')
  if (local) r.processLocally = true
  r.lang=lang
  r.continuous=true
  r.interimResults=true
  r.maxAlternatives=3
  // Newer browser implementations offer phrase biasing. Unsupported engines
  // continue normally; never depend on this optional API.
  try {
    const Phrase=globalThis.SpeechRecognitionPhrase
    if(Phrase&&'phrases' in r) r.phrases=[...new Set(hints.filter(Boolean))].slice(0,16).map(text=>new Phrase(text,2))
  } catch {}
  let closed=false,timer=null,watchdog=null,retries=0,startedAt=0,failed=false
  const completed=new Set()
  const clearStartup=()=>{
    if(watchdog!==null) cancel(watchdog)
    watchdog=null
  }
  const stop=()=>{
    if (closed) return
    closed=true
    if (timer!==null) cancel(timer)
    clearStartup()
    r.onstart=r.onend=r.onerror=r.onresult=r.onspeechstart=r.onspeechend=null
    try {r.abort()} catch {}
  }
  const fail=(code)=>{
    if (closed || failed) return
    failed=true
    stop()
    onFailure(code)
  }
  const begin=()=>{
    if(closed) return
    timer=null
    startedAt=0
    completed.clear()
    clearStartup()
    watchdog=schedule(()=>fail('startup-timeout'),startupMs)
    try {r.start()} catch(e) {fail(e.name||'start-failed')}
  }
  r.onstart=()=>{if(!closed){clearStartup();startedAt=Date.now();onState('listening')}}
  r.onspeechstart=()=>{if(!closed)onState('hearing')}
  r.onspeechend=()=>{if(!closed)onState('processing')}
  r.onresult=e=>{
    if(closed) return
    for(let i=e.resultIndex??0;i<e.results.length;i++){
      const item=e.results[i]
      if (!item?.length) continue
      if(completed.has(i)) continue
      if (item.isFinal) {completed.add(i);retries=0}
      onText(item[0].transcript,!!item.isFinal,item[0].confidence,
        Array.from(item,a=>({text:a.transcript,confidence:a.confidence})))
      if(closed)break
    }
  }
  r.onerror=e=>{
    if(closed) return
    if(e.error==='no-speech'||e.error==='aborted') return
    fail(e.error||'unknown')
  }
  r.onend=()=>{
    if(closed||timer!==null)return
    clearStartup()
    if (startedAt && Date.now()-startedAt>15000) retries=0
    if(++retries>5)return fail('restart-limit')
    onState('reconnecting')
    timer=schedule(begin,Math.min(2000,250*retries))
  }
  begin()
  return stop
}
).test(text))return true
  if(new RegExp('^(?:'+telugu+' (?:ఆఫ్|off) (?:చేయి|చేయండి|చెయ్యి|చెయ్యండి)|(?:ఆఫ్|off) '+telugu+')
}
// Alternative hypotheses can rescue a short command only when the
// highest-ranked text has device/direction evidence, with no polarity conflict.
export function choosePower(raw,confidence,alternatives=[],names=[]){
  const first=nlpPower(raw,names)
  const text=normalizeSpeech(raw)
  // Explicit literal dictation must remain text, even when it contains
  // appliance words. Ordinary questions and negative notes also remain text.
  if (/\b(?:type|write|dictate)\b/.test(text))
    return {power:null,blocked:false}
  const good=c=>!Number.isFinite(c)||c===0||c>=0.5
  const votes=alternatives.slice(0,3).filter(a=>good(a.confidence))
    .map(a=>nlpPower(a.text,names)).filter(p=>p!==null)
  const device=/\b(?:bulb|bulbs|light|lights|lamp|lamps|well|ball|bowl)\b/.test(text)
  const direction=/\b(?:on|off)\b/.test(text)
  if (/\b(?:not|no|never|dont|cannot|cant|wont|without|if|why|how|what|said|say|instead)\b/.test(text))
    return {power:null,blocked:(device&&direction)||votes.length>0}
  if(first!==null){
    if(!good(confidence)||votes.some(p=>p!==first))return {power:null,blocked:true}
    return {power:first,blocked:false}
  }
  // The alternative must corroborate a complete command shape, not just a
  // mention of a device and direction in unrelated conversation.
  const repaired=text.replace(/\b(?:well|ball|bowl|bulbs?)\b/g,'bulb')
  const candidate=nlpPower(repaired,names)
  if(candidate===null)return {power:null,blocked:device&&direction&&votes.length>0}
  if(!good(confidence)||!votes.length||votes.some(p=>p!==candidate))
    return {power:null,blocked:true}
  return {power:candidate,blocked:false}
}
export function browserRecognizer(scope = globalThis) {
  return scope.SpeechRecognition || scope.webkitSpeechRecognition || null
}
// Like JSVoice/annyang, use final results only, restart cleanly after service
// endpoints, and keep permission failures separate from transient failures.
export function startBrowserSpeech({Ctor,lang,local=false,onText,onState,onFailure,hints=[],
  schedule=(fn,ms)=>setTimeout(fn,ms),cancel=id=>clearTimeout(id),startupMs=30000}) {
  const r = new Ctor()
  if (local && !('processLocally' in r)) throw Error('On-device recognition unavailable')
  if (local) r.processLocally = true
  r.lang=lang
  r.continuous=true
  r.interimResults=true
  r.maxAlternatives=3
  // Newer browser implementations offer phrase biasing. Unsupported engines
  // continue normally; never depend on this optional API.
  try {
    const Phrase=globalThis.SpeechRecognitionPhrase
    if(Phrase&&'phrases' in r) r.phrases=[...new Set(hints.filter(Boolean))].slice(0,16).map(text=>new Phrase(text,2))
  } catch {}
  let closed=false,timer=null,watchdog=null,retries=0,startedAt=0,failed=false
  const completed=new Set()
  const clearStartup=()=>{
    if(watchdog!==null) cancel(watchdog)
    watchdog=null
  }
  const stop=()=>{
    if (closed) return
    closed=true
    if (timer!==null) cancel(timer)
    clearStartup()
    r.onstart=r.onend=r.onerror=r.onresult=r.onspeechstart=r.onspeechend=null
    try {r.abort()} catch {}
  }
  const fail=(code)=>{
    if (closed || failed) return
    failed=true
    stop()
    onFailure(code)
  }
  const begin=()=>{
    if(closed) return
    timer=null
    startedAt=0
    completed.clear()
    clearStartup()
    watchdog=schedule(()=>fail('startup-timeout'),startupMs)
    try {r.start()} catch(e) {fail(e.name||'start-failed')}
  }
  r.onstart=()=>{if(!closed){clearStartup();startedAt=Date.now();onState('listening')}}
  r.onspeechstart=()=>{if(!closed)onState('hearing')}
  r.onspeechend=()=>{if(!closed)onState('processing')}
  r.onresult=e=>{
    if(closed) return
    for(let i=e.resultIndex??0;i<e.results.length;i++){
      const item=e.results[i]
      if (!item?.length) continue
      if(completed.has(i)) continue
      if (item.isFinal) {completed.add(i);retries=0}
      onText(item[0].transcript,!!item.isFinal,item[0].confidence,
        Array.from(item,a=>({text:a.transcript,confidence:a.confidence})))
      if(closed)break
    }
  }
  r.onerror=e=>{
    if(closed) return
    if(e.error==='no-speech'||e.error==='aborted') return
    fail(e.error||'unknown')
  }
  r.onend=()=>{
    if(closed||timer!==null)return
    clearStartup()
    if (startedAt && Date.now()-startedAt>15000) retries=0
    if(++retries>5)return fail('restart-limit')
    onState('reconnecting')
    timer=schedule(begin,Math.min(2000,250*retries))
  }
  begin()
  return stop
}
).test(text))return false
  if(new RegExp('^'+hindi+'(?: को)? (?:ऑन|on|चालू) (?:करो|कर दो|कीजिए)
}
// Alternative hypotheses can rescue a short command only when the
// highest-ranked text has device/direction evidence, with no polarity conflict.
export function choosePower(raw,confidence,alternatives=[],names=[]){
  const first=nlpPower(raw,names)
  const text=normalizeSpeech(raw)
  // Explicit literal dictation must remain text, even when it contains
  // appliance words. Ordinary questions and negative notes also remain text.
  if (/\b(?:type|write|dictate)\b/.test(text))
    return {power:null,blocked:false}
  const good=c=>!Number.isFinite(c)||c===0||c>=0.5
  const votes=alternatives.slice(0,3).filter(a=>good(a.confidence))
    .map(a=>nlpPower(a.text,names)).filter(p=>p!==null)
  const device=/\b(?:bulb|bulbs|light|lights|lamp|lamps|well|ball|bowl)\b/.test(text)
  const direction=/\b(?:on|off)\b/.test(text)
  if (/\b(?:not|no|never|dont|cannot|cant|wont|without|if|why|how|what|said|say|instead)\b/.test(text))
    return {power:null,blocked:(device&&direction)||votes.length>0}
  if(first!==null){
    if(!good(confidence)||votes.some(p=>p!==first))return {power:null,blocked:true}
    return {power:first,blocked:false}
  }
  // The alternative must corroborate a complete command shape, not just a
  // mention of a device and direction in unrelated conversation.
  const repaired=text.replace(/\b(?:well|ball|bowl|bulbs?)\b/g,'bulb')
  const candidate=nlpPower(repaired,names)
  if(candidate===null)return {power:null,blocked:device&&direction&&votes.length>0}
  if(!good(confidence)||!votes.length||votes.some(p=>p!==candidate))
    return {power:null,blocked:true}
  return {power:candidate,blocked:false}
}
export function browserRecognizer(scope = globalThis) {
  return scope.SpeechRecognition || scope.webkitSpeechRecognition || null
}
// Like JSVoice/annyang, use final results only, restart cleanly after service
// endpoints, and keep permission failures separate from transient failures.
export function startBrowserSpeech({Ctor,lang,local=false,onText,onState,onFailure,hints=[],
  schedule=(fn,ms)=>setTimeout(fn,ms),cancel=id=>clearTimeout(id),startupMs=30000}) {
  const r = new Ctor()
  if (local && !('processLocally' in r)) throw Error('On-device recognition unavailable')
  if (local) r.processLocally = true
  r.lang=lang
  r.continuous=true
  r.interimResults=true
  r.maxAlternatives=3
  // Newer browser implementations offer phrase biasing. Unsupported engines
  // continue normally; never depend on this optional API.
  try {
    const Phrase=globalThis.SpeechRecognitionPhrase
    if(Phrase&&'phrases' in r) r.phrases=[...new Set(hints.filter(Boolean))].slice(0,16).map(text=>new Phrase(text,2))
  } catch {}
  let closed=false,timer=null,watchdog=null,retries=0,startedAt=0,failed=false
  const completed=new Set()
  const clearStartup=()=>{
    if(watchdog!==null) cancel(watchdog)
    watchdog=null
  }
  const stop=()=>{
    if (closed) return
    closed=true
    if (timer!==null) cancel(timer)
    clearStartup()
    r.onstart=r.onend=r.onerror=r.onresult=r.onspeechstart=r.onspeechend=null
    try {r.abort()} catch {}
  }
  const fail=(code)=>{
    if (closed || failed) return
    failed=true
    stop()
    onFailure(code)
  }
  const begin=()=>{
    if(closed) return
    timer=null
    startedAt=0
    completed.clear()
    clearStartup()
    watchdog=schedule(()=>fail('startup-timeout'),startupMs)
    try {r.start()} catch(e) {fail(e.name||'start-failed')}
  }
  r.onstart=()=>{if(!closed){clearStartup();startedAt=Date.now();onState('listening')}}
  r.onspeechstart=()=>{if(!closed)onState('hearing')}
  r.onspeechend=()=>{if(!closed)onState('processing')}
  r.onresult=e=>{
    if(closed) return
    for(let i=e.resultIndex??0;i<e.results.length;i++){
      const item=e.results[i]
      if (!item?.length) continue
      if(completed.has(i)) continue
      if (item.isFinal) {completed.add(i);retries=0}
      onText(item[0].transcript,!!item.isFinal,item[0].confidence,
        Array.from(item,a=>({text:a.transcript,confidence:a.confidence})))
      if(closed)break
    }
  }
  r.onerror=e=>{
    if(closed) return
    if(e.error==='no-speech'||e.error==='aborted') return
    fail(e.error||'unknown')
  }
  r.onend=()=>{
    if(closed||timer!==null)return
    clearStartup()
    if (startedAt && Date.now()-startedAt>15000) retries=0
    if(++retries>5)return fail('restart-limit')
    onState('reconnecting')
    timer=schedule(begin,Math.min(2000,250*retries))
  }
  begin()
  return stop
}
).test(text))return true
  if(new RegExp('^'+hindi+'(?: को)? (?:ऑफ|off|बंद) (?:करो|कर दो|कीजिए)
}
// Alternative hypotheses can rescue a short command only when the
// highest-ranked text has device/direction evidence, with no polarity conflict.
export function choosePower(raw,confidence,alternatives=[],names=[]){
  const first=nlpPower(raw,names)
  const text=normalizeSpeech(raw)
  // Explicit literal dictation must remain text, even when it contains
  // appliance words. Ordinary questions and negative notes also remain text.
  if (/\b(?:type|write|dictate)\b/.test(text))
    return {power:null,blocked:false}
  const good=c=>!Number.isFinite(c)||c===0||c>=0.5
  const votes=alternatives.slice(0,3).filter(a=>good(a.confidence))
    .map(a=>nlpPower(a.text,names)).filter(p=>p!==null)
  const device=/\b(?:bulb|bulbs|light|lights|lamp|lamps|well|ball|bowl)\b/.test(text)
  const direction=/\b(?:on|off)\b/.test(text)
  if (/\b(?:not|no|never|dont|cannot|cant|wont|without|if|why|how|what|said|say|instead)\b/.test(text))
    return {power:null,blocked:(device&&direction)||votes.length>0}
  if(first!==null){
    if(!good(confidence)||votes.some(p=>p!==first))return {power:null,blocked:true}
    return {power:first,blocked:false}
  }
  // The alternative must corroborate a complete command shape, not just a
  // mention of a device and direction in unrelated conversation.
  const repaired=text.replace(/\b(?:well|ball|bowl|bulbs?)\b/g,'bulb')
  const candidate=nlpPower(repaired,names)
  if(candidate===null)return {power:null,blocked:device&&direction&&votes.length>0}
  if(!good(confidence)||!votes.length||votes.some(p=>p!==candidate))
    return {power:null,blocked:true}
  return {power:candidate,blocked:false}
}
export function browserRecognizer(scope = globalThis) {
  return scope.SpeechRecognition || scope.webkitSpeechRecognition || null
}
// Like JSVoice/annyang, use final results only, restart cleanly after service
// endpoints, and keep permission failures separate from transient failures.
export function startBrowserSpeech({Ctor,lang,local=false,onText,onState,onFailure,hints=[],
  schedule=(fn,ms)=>setTimeout(fn,ms),cancel=id=>clearTimeout(id),startupMs=30000}) {
  const r = new Ctor()
  if (local && !('processLocally' in r)) throw Error('On-device recognition unavailable')
  if (local) r.processLocally = true
  r.lang=lang
  r.continuous=true
  r.interimResults=true
  r.maxAlternatives=3
  // Newer browser implementations offer phrase biasing. Unsupported engines
  // continue normally; never depend on this optional API.
  try {
    const Phrase=globalThis.SpeechRecognitionPhrase
    if(Phrase&&'phrases' in r) r.phrases=[...new Set(hints.filter(Boolean))].slice(0,16).map(text=>new Phrase(text,2))
  } catch {}
  let closed=false,timer=null,watchdog=null,retries=0,startedAt=0,failed=false
  const completed=new Set()
  const clearStartup=()=>{
    if(watchdog!==null) cancel(watchdog)
    watchdog=null
  }
  const stop=()=>{
    if (closed) return
    closed=true
    if (timer!==null) cancel(timer)
    clearStartup()
    r.onstart=r.onend=r.onerror=r.onresult=r.onspeechstart=r.onspeechend=null
    try {r.abort()} catch {}
  }
  const fail=(code)=>{
    if (closed || failed) return
    failed=true
    stop()
    onFailure(code)
  }
  const begin=()=>{
    if(closed) return
    timer=null
    startedAt=0
    completed.clear()
    clearStartup()
    watchdog=schedule(()=>fail('startup-timeout'),startupMs)
    try {r.start()} catch(e) {fail(e.name||'start-failed')}
  }
  r.onstart=()=>{if(!closed){clearStartup();startedAt=Date.now();onState('listening')}}
  r.onspeechstart=()=>{if(!closed)onState('hearing')}
  r.onspeechend=()=>{if(!closed)onState('processing')}
  r.onresult=e=>{
    if(closed) return
    for(let i=e.resultIndex??0;i<e.results.length;i++){
      const item=e.results[i]
      if (!item?.length) continue
      if(completed.has(i)) continue
      if (item.isFinal) {completed.add(i);retries=0}
      onText(item[0].transcript,!!item.isFinal,item[0].confidence,
        Array.from(item,a=>({text:a.transcript,confidence:a.confidence})))
      if(closed)break
    }
  }
  r.onerror=e=>{
    if(closed) return
    if(e.error==='no-speech'||e.error==='aborted') return
    fail(e.error||'unknown')
  }
  r.onend=()=>{
    if(closed||timer!==null)return
    clearStartup()
    if (startedAt && Date.now()-startedAt>15000) retries=0
    if(++retries>5)return fail('restart-limit')
    onState('reconnecting')
    timer=schedule(begin,Math.min(2000,250*retries))
  }
  begin()
  return stop
}
).test(text))return false
  return null
}
// Alternative hypotheses can rescue a short command only when the
// highest-ranked text has device/direction evidence, with no polarity conflict.
export function choosePower(raw,confidence,alternatives=[],names=[]){
  const first=nlpPower(raw,names)
  const text=normalizeSpeech(raw)
  // Explicit literal dictation must remain text, even when it contains
  // appliance words. Ordinary questions and negative notes also remain text.
  if (/\b(?:type|write|dictate)\b/.test(text))
    return {power:null,blocked:false}
  const good=c=>!Number.isFinite(c)||c===0||c>=0.5
  const votes=alternatives.slice(0,3).filter(a=>good(a.confidence))
    .map(a=>nlpPower(a.text,names)).filter(p=>p!==null)
  const device=/\b(?:bulb|bulbs|light|lights|lamp|lamps|well|ball|bowl)\b/.test(text)
  const direction=/\b(?:on|off)\b/.test(text)
  if (/\b(?:not|no|never|dont|cannot|cant|wont|without|if|why|how|what|said|say|instead)\b/.test(text))
    return {power:null,blocked:(device&&direction)||votes.length>0}
  if(first!==null){
    if(!good(confidence)||votes.some(p=>p!==first))return {power:null,blocked:true}
    return {power:first,blocked:false}
  }
  // The alternative must corroborate a complete command shape, not just a
  // mention of a device and direction in unrelated conversation.
  const repaired=text.replace(/\b(?:well|ball|bowl|bulbs?)\b/g,'bulb')
  const candidate=nlpPower(repaired,names)
  if(candidate===null)return {power:null,blocked:device&&direction&&votes.length>0}
  if(!good(confidence)||!votes.length||votes.some(p=>p!==candidate))
    return {power:null,blocked:true}
  return {power:candidate,blocked:false}
}
export function browserRecognizer(scope = globalThis) {
  return scope.SpeechRecognition || scope.webkitSpeechRecognition || null
}
// Like JSVoice/annyang, use final results only, restart cleanly after service
// endpoints, and keep permission failures separate from transient failures.
export function startBrowserSpeech({Ctor,lang,local=false,onText,onState,onFailure,hints=[],
  schedule=(fn,ms)=>setTimeout(fn,ms),cancel=id=>clearTimeout(id),startupMs=30000}) {
  const r = new Ctor()
  if (local && !('processLocally' in r)) throw Error('On-device recognition unavailable')
  if (local) r.processLocally = true
  r.lang=lang
  r.continuous=true
  r.interimResults=true
  r.maxAlternatives=3
  // Newer browser implementations offer phrase biasing. Unsupported engines
  // continue normally; never depend on this optional API.
  try {
    const Phrase=globalThis.SpeechRecognitionPhrase
    if(Phrase&&'phrases' in r) r.phrases=[...new Set(hints.filter(Boolean))].slice(0,16).map(text=>new Phrase(text,2))
  } catch {}
  let closed=false,timer=null,watchdog=null,retries=0,startedAt=0,failed=false
  const completed=new Set()
  const clearStartup=()=>{
    if(watchdog!==null) cancel(watchdog)
    watchdog=null
  }
  const stop=()=>{
    if (closed) return
    closed=true
    if (timer!==null) cancel(timer)
    clearStartup()
    r.onstart=r.onend=r.onerror=r.onresult=r.onspeechstart=r.onspeechend=null
    try {r.abort()} catch {}
  }
  const fail=(code)=>{
    if (closed || failed) return
    failed=true
    stop()
    onFailure(code)
  }
  const begin=()=>{
    if(closed) return
    timer=null
    startedAt=0
    completed.clear()
    clearStartup()
    watchdog=schedule(()=>fail('startup-timeout'),startupMs)
    try {r.start()} catch(e) {fail(e.name||'start-failed')}
  }
  r.onstart=()=>{if(!closed){clearStartup();startedAt=Date.now();onState('listening')}}
  r.onspeechstart=()=>{if(!closed)onState('hearing')}
  r.onspeechend=()=>{if(!closed)onState('processing')}
  r.onresult=e=>{
    if(closed) return
    for(let i=e.resultIndex??0;i<e.results.length;i++){
      const item=e.results[i]
      if (!item?.length) continue
      if(completed.has(i)) continue
      if (item.isFinal) {completed.add(i);retries=0}
      onText(item[0].transcript,!!item.isFinal,item[0].confidence,
        Array.from(item,a=>({text:a.transcript,confidence:a.confidence})))
      if(closed)break
    }
  }
  r.onerror=e=>{
    if(closed) return
    if(e.error==='no-speech'||e.error==='aborted') return
    fail(e.error||'unknown')
  }
  r.onend=()=>{
    if(closed||timer!==null)return
    clearStartup()
    if (startedAt && Date.now()-startedAt>15000) retries=0
    if(++retries>5)return fail('restart-limit')
    onState('reconnecting')
    timer=schedule(begin,Math.min(2000,250*retries))
  }
  begin()
  return stop
}
