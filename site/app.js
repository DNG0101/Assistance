import {openWhisper,orderedFinals,review} from './hybrid.js'
import { Notes, colors } from './actions.js'
import { config } from './config.js'
import { cleanName, normalize, Session, wakePrefix } from './session.js'
import { load, connect, reconcile, actionConflict, blocked } from './engine.js'
import { browserRecognizer, startBrowserSpeech, nlpPower, choosePower, speechTokens } from './native.js'
import { connectWhisper } from './whisper.js'
import { whisperOptions } from './whisper-options.js'
import { nextEngine, resolveEngine } from './recovery.js'

const $ = (id) => document.getElementById(id)
const key = 'assistance:' + location.pathname.replace(/index\.html$/, '')
let enhanced=false,
  device = '',
  accent = 'english',
  pitch = true,
  speechMode = 'offline',
  speechLang = 'en-IN'
const alias = '' // only the user-entered name is used; no enrollment alias
let name = '',
  current = null
try {
  const saved = JSON.parse(localStorage.getItem(key))
  name = cleanName(saved?.name || '')
  device = typeof saved?.device === 'string' ? saved.device : ''
  accent = saved?.accent === 'india' ? 'india' : 'english'
  enhanced=saved?.enhanced===true
  pitch = saved?.pitch !== false
  if (saved) speechMode = ['browser','device','offline','whisper','auto'].includes(saved.speechMode) ? saved.speechMode : 'offline'
  if (['en-IN','en-US','en-GB','te-IN','hi-IN'].includes(saved?.speechLang)) speechLang=saved.speechLang
} catch {}
function save() {
  try {
    if (name)
      localStorage.setItem(
        key,
        JSON.stringify({
          name,
          enhanced,
          accent,
          device,
          pitch,
          speechMode,
          speechLang,
        }),
      )
    else localStorage.removeItem(key)
  } catch {
    $('notice').textContent =
      'Browser storage unavailable. Preferences may not persist.'
  }
}
// Rewrite existing preferences without obsolete voice samples or trained aliases.
if (name) save()
const labels = {
  PERMISSION_REQUIRED: 'Allow microphone access',
  MODEL_LOADING: 'Preparing local speech…',
  STANDBY: 'Waiting for “' + name + '”',
  ACTIVE_LISTENING: 'Listening',
  SILENCE_MONITORING: 'Listening',
  TRANSCRIBING: 'Adding your words',
  COMMAND_EXECUTED: 'Command executed',
  MICROPHONE_DISABLED: 'Microphone off',
  ERROR_RECOVERY: 'Microphone stopped',
}
function show(state, detail = '') {
  document.body.dataset.state = state
  $('status').textContent =
    state === 'STANDBY'
      ? 'Waiting for “' + name + '”'
      : labels[state] || 'Listening'
  $('help').textContent =
    detail ||
    {
      STANDBY: $('literalOnly').checked
        ? 'Text only · Say the name, then your words.'
        : 'Try “' + name + ', turn on the light”',
      MICROPHONE_DISABLED: 'Tap the microphone to begin.',
      MODEL_LOADING: 'Keep this tab open. Tap the microphone to stop.',
      PERMISSION_REQUIRED: 'Use your browser’s permission prompt.',
    }[state] ||
    'Speak again without saying the name.'
}
function setup(edit = false) {
  $('setup').hidden = !!name && !edit
  $('desk').hidden = !$('setup').hidden
  $('cancel').hidden = !name
  $('name').value = name
  $('enhanced').checked=enhanced
  $('accent').value = accent
  $('pitch').checked = pitch
  $('setupEngine').value = speechMode
  $('setupEngine').onchange=()=>{$('reviewChoice').hidden=$('setupEngine').value!=='offline'}
  $('setupEngine').onchange()
  $('speechEngine').value = speechMode
  $('speechLang').value = speechLang
  $('title').textContent = name
  $('invalid').textContent = ''
  show($('setup').hidden ? 'MICROPHONE_DISABLED' : 'SETUP_REQUIRED')
}
function stop(message = '') {
  const run = current
  current = null
  if (run) {
    if (run.reading) window.speechSynthesis.cancel()
    clearTimeout(run.timer)
    run.abort.abort()
    run.nativeStop?.()
    run.whisperStop?.()
    clearInterval(run.nativeTick)
    run.capture?.port.close()
    run.model?.worker.terminate()
    run.stream?.getTracks().forEach((track) => track.stop())
    run.ctx?.close().catch(() => {})
    run.release?.()
  }
  $('engineStatus').textContent=''
  $('monitor').textContent = 'Microphone stopped.'
  $('result').textContent = ''
  $('mic').setAttribute('aria-label', 'Start microphone')
  $('mic').setAttribute('aria-pressed', 'false')
  $('level').value = 0
  $('count').textContent = ''
  show(message ? 'ERROR_RECOVERY' : 'MICROPHONE_DISABLED', message)
}
const notes = new Notes()
const box = $('text')
let light = false,
  brightness = 100,
  color = 'gold',
  timer,
  timerEnd = 0
let clearSnapshot = null
function renderNotes() {
  box.value = notes.value
  box.scrollTop = box.scrollHeight
  $('undo').disabled = !notes.undo.length
  $('redo').disabled = !notes.redo.length
}
box.oninput = () => {
  notes.change(box.value)
  clearSnapshot = null
  $('undo').disabled = !notes.undo.length
  $('redo').disabled = true
}
function updateBulb(on) {
  light = on
  const lamp = document.querySelector('.lamp')
  lamp.classList.toggle('lit', on)
  lamp.style.setProperty('--level', String(brightness / 100))
  lamp.style.setProperty('--light', colors[color])
  $('power').textContent = on ? 'ON' : 'OFF'
  $('lampInfo').textContent =
    (on ? brightness + '% · ' + color : 'Say “turn on the light”') +
    (timerEnd ? ' · Off at ' + new Date(timerEnd).toLocaleTimeString() : '')
}
function cancelTimer() {
  clearTimeout(timer)
  timerEnd = 0
}
function setLight(on) {
  if (!on) cancelTimer()
  updateBulb(on)
}
function readNotes(run) {
  if (!box.value.trim()) return 'Transcript is empty.'
  const voice = window.speechSynthesis
    ?.getVoices()
    .find((v) => v.localService && /^en/i.test(v.lang))
  if (!voice) return 'An offline English voice is required.'
  const speech = new SpeechSynthesisUtterance(box.value)
  speech.voice = voice
  run.reading = true
  const finish = () => {
    if (current !== run) return
    run.reading = false
    run.cutoff = run.now + 0.3
    run.resetDetector()
    run.session = session(run)
    show('STANDBY')
  }
  speech.onend = speech.onerror = finish
  window.speechSynthesis.speak(speech)
  return 'Reading aloud. Tap the mic to stop.'
}
function execute(run, command) {
  const { kind, value } = command
  switch (kind) {
    case 'prompt':
      clearSnapshot = box.value
      return 'Say “confirm clear” within 10 seconds or “cancel”.'
    case 'clear':
      if (clearSnapshot !== box.value) return 'Transcript changed. Ask again.'
      clearSnapshot = null
      return notes.edit(command)
    case 'cancel':
      clearSnapshot = null
      return 'Cancelled.'
    case 'select':
      box.focus()
      box.select()
      return 'Transcript selected.'
    case 'copy':
      $('copy').click()
      return 'Check the Copy button or browser permission.'
    case 'read':
      return readNotes(run)
    case 'mute':
      stop()
      return ''
    case 'commands':
      return 'Dictation paused. Say “start dictation” to resume.'
    case 'dictate':
      return 'Dictation on.'
    case 'toggle':
      setLight(!light)
      break
    case 'status':
      break
    case 'brighter':
      brightness = Math.min(100, brightness + 10)
      setLight(true)
      break
    case 'dimmer':
      brightness = Math.max(1, brightness - 10)
      setLight(true)
      break
    case 'brightness':
      if (value) brightness = value
      setLight(value > 0)
      break
    case 'color':
      color = value
      setLight(true)
      break
    case 'timer':
      if (!light) return 'The bulb is already off.'
      cancelTimer()
      timerEnd = Date.now() + value * 1000
      timer = setTimeout(() => setLight(false), value * 1000)
      updateBulb(light)
      return 'Bulb will turn off in ' + value + ' seconds.'
    case 'cancelTimer':
      cancelTimer()
      updateBulb(light)
      return 'Timer cancelled.'
    default:
      return notes.edit(command)
  }
  return light ? 'Bulb on · ' + brightness + '% · ' + color : 'Bulb off'
}
for (const kind of ['undo', 'redo', 'clear'])
  $(kind).onclick = () => {
    clearSnapshot = null
    notes.edit({ kind })
    renderNotes()
    box.focus()
  }

function session(run) {
  return new Session(
    name,
    (state, data) => {
      if (current !== run) return
      if (state === 'VOICE_ACTION') {
        const msg = execute(run, data)
        if (current !== run) return
        if (data.kind !== 'select' && data.kind !== 'copy') renderNotes()
        run.commandUntil = run.now + (data.kind === 'prompt' ? 10 : 2.5)
        show('COMMAND_EXECUTED', msg)
        return
      }
      if (state === 'COMMAND_EXECUTED') {
        setLight(data)
        run.commandUntil = run.now + 1.3
      }
      if (state === 'TRANSCRIBING') {
        notes.append(data)
        renderNotes()
      }
      if (state === 'STANDBY') clearSnapshot = null
      if (state !== 'SILENCE_MONITORING' || run.now >= run.commandUntil)
        show(state)
    },
    alias,
  )
}
function listen(run, fail) {
  run.now = run.commandUntil = run.pending = 0
  run.session = session(run)
  connect(
    run,
    (now, level, info) => {
      if (current !== run) return
      run.now = now
      $('level').value = level
      if ($('audio').open && Math.round(now * 10) % 3 === 0) {
        const db = (x) => Math.round(20 * Math.log10(Math.max(1e-5, x)))
        const status = info.clipping
          ? 'Input clipping · move farther from the microphone'
          : info.lag > 2
            ? 'Processing is behind'
            : info.rms < 0.0001
              ? 'Very low input'
              : info.speech
                ? 'Voiced signal'
                : 'Waiting for speech'
        $('monitor').textContent =
          run.input +
          ' · ' +
          run.ctx.sampleRate +
          ' Hz · ' +
          status +
          ' · Level ' +
          db(info.rms) +
          ' dBFS · Estimated floor ' +
          db(info.floor) +
          ' dBFS · Gain ' +
          info.gain.toFixed(1) +
          '× · Queue ' +
          info.lag.toFixed(1) +
          ' s'
      }
      if (run.reading) return
      const left = run.session.remaining(now)
      if (now < run.pending) {
        $('count').textContent = 'Hearing speech…'
        return
      }
      run.session.tick(now)
      if (!left && run.partial && now - (run.lastPartialAt ?? 0) > 3) {
        run.partial = ''
        if (run.session.state === 'STANDBY') show('STANDBY')
      }
      $('count').textContent = left ? Math.ceil(left) + ' s' : ''
      if (
        left &&
        now >= run.commandUntil &&
        document.body.dataset.state === 'COMMAND_EXECUTED'
      )
        show('ACTIVE_LISTENING')
    },
    orderedFinals(run,(words, hints, check, original, recovered, whisper) => {
      if (
        current !== run ||
        run.muted ||
        run.reading ||
        words[0].start < run.cutoff
      )
        return
      run.pending = 0
      run.partial = ''
      if (!original.length && $('literalOnly').checked) return
      const match = review(words,run.session.names,hints,check,whisper)
      let joined = match.words || reconcile(words,hints,name,alias)
      // A repaired two-word command without any original control words
      // needs a second agreeing pretrained decoder pass.
      if (
        !recovered &&
        !original.some((w) => /^(bulb|lights?|on|off)$/.test(w.word)) &&
        joined.some((w) => /^(on|off)$/.test(w.word))
      ) {
        const direction = joined.find((w) => /^(on|off)$/.test(w.word))
        if (
          !check.some(
            (w) =>
              w.word === direction.word &&
              w.conf >= config.commandConfidence &&
              Math.abs(w.end - direction.end) < 0.2,
          ) ||
          !check.some(
            (w) =>
              /^(bulb|lights?)$/.test(w.word) &&
              w.conf >= config.commandConfidence,
          )
        )
          joined = original
      }
      const literalHint = check.some(
        (w) =>
          /^(type|write|dictate)$/.test(w.word) &&
          w.conf >= config.commandConfidence,
      )
      if (
        literalHint &&
        !joined.some((w) => /^(type|write|dictate)$/.test(w.word)) &&
        joined.some((w) =>
          /^(bulb|lights?|clear|delete|undo|redo)$/.test(w.word),
        )
      ) {
        $('help').textContent = 'Please repeat the complete instruction.'
        return
      }
      const uncertain = hints.some(
        (w) =>
          /^(bulb|lights?)$/.test(w.word) && w.conf >= config.commandConfidence,
      )
      const conflict =
        blocked(words, hints) ||
        blocked(original, hints) ||
        blocked(joined, check) ||
        blocked(original, check) ||
        actionConflict(joined, check, run.session.names) ||
        actionConflict(joined, original, run.session.names)
      // Browser-service fallback retains no-wake NLP power control, but
      // only for a complete explicit command with no conflicting evidence.
      const direct = run.directPower && !$('literalOnly').checked && !conflict &&
        joined.every(w=>w.conf>=config.commandConfidence)
        ? nlpPower(joined.map(w=>w.word).join(' '),[name,alias]) : null
      if (typeof direct === 'boolean') {
        if (run.session.personalPower(direct,joined[0].start,joined.at(-1).end)) {
          $('help').textContent=direct?'Bulb ON · offline NLP':'Bulb OFF · offline NLP'
          return
        }
      }
      const outcome = run.session.final(joined, {
        verifiedOnly: true,
        dictation: match.dictation,
        includeName: $('includeName').checked,
        blocked: conflict,
        literalOnly: $('literalOnly').checked,
        uncertain:
          (uncertain &&
            hints.length <= 7 &&
            !hints.some((w) => w.word === '[unk]')) ||
          (check.length <= 5 &&
            check.some((w) => /^(bulb|lights?)$/.test(w.word)) &&
            check.some((w) => /^(on|off)$/.test(w.word)) &&
            check.every((w) => w.conf >= config.commandConfidence)),
      })
      if (current !== run) return
      if (
        [
          'Repeat the instruction',
          'Dictation paused',
          'Nothing to confirm',
        ].includes(outcome)
      )
        $('help').textContent = outcome
      if (
        [
          'Repeat the command',
          'Low command confidence',
          'Conflicting command ignored',
        ].includes(outcome)
      ) {
        $('help').textContent =
          'Please repeat “turn on the light” or “turn off the light”.'
      }
      if ($('audio').open) {
        const format = (list) => list.map((w) => w.word).join(' ') || '—'
        const score = Math.floor(
          (joined.reduce((sum, w) => sum + w.conf, 0) * 100) / joined.length,
        )
        $('result').textContent =
          'Heard “' +
          format(original) +
          '” · Command grammar “' +
          format(hints) +
          '” · Second pass “' +
          format(check) +
          (recovered ? '” · Verified phrase “' + format(joined) + '”' : '”') +
          ' · Mean word confidence ' +
          score +
          '% · ' +
          joined
            .filter((w) => /^(bulb|lights?|on|off)$/.test(w.word))
            .map((w) => w.word + ' ' + Math.floor(w.conf * 100) + '% · ')
            .join('') +
          (whisper?'Whisper “'+whisper.text+'” · Token score '+Math.floor(whisper.confidence*100)+'% · ':'')+
          (outcome || 'Ignored')
      }
    },working=>{
      if(current===run && run.reviewAudio)$('engineStatus').textContent=working?'Whisper is checking speech…':'Whisper ready · Local dictation and voice controls'
    }),
    (partial, t) => {
      if (
        current !== run ||
        !partial ||
        partial === run.partial
      )
        return
      run.partial = partial
      run.lastPartialAt = run.now
      if (run.session.remaining(t) || run.pending >= t) run.pending = t + 2
      // Immediate feedback is provisional: only final words can activate
      // the session or change the bulb/notes.
      if (run.session.state === 'STANDBY') {
        const words = normalize(partial)
          .split(' ')
          .filter(Boolean)
          .map((word, i) => ({ word, conf: 1, start: i, end: i + 1 }))
        if (wakePrefix(words, run.session.names))
          $('help').textContent = 'Possible wake word heard — confirming…'
      }
    },
    fail,
  )
}
function handleRecognized(run,raw,confidence,alternatives,start,end,source){
  if(current!==run||run.reading||run.muted||end<=run.session.lastEnd)return
  const literal=$('literalOnly').checked
  const decision=literal?{power:null,blocked:false}:choosePower(raw,confidence,alternatives,[name,alias])
  start=Math.max(start,run.session.lastEnd+0.001)
  if(start>=end)return
  if(decision.power!==null){
    if(run.session.personalPower(decision.power,start,end))
      $('help').textContent=(decision.power?'Bulb ON':'Bulb OFF')+' · '+source
    return
  }
  if(decision.blocked&&!literal){
    $('help').textContent='Command uncertain or negated. No change.'
    return
  }
  const tokens=speechTokens(raw)
  if(!tokens.length)return
  const conf=Number.isFinite(confidence)&&confidence>0?confidence:1
  const words=tokens.map((word,i)=>({word,conf,start:start+(end-start)*i/tokens.length,end:start+(end-start)*(i+1)/tokens.length}))
  const result=run.session.final(words,{verifiedOnly:true,includeName:$('includeName').checked,literalOnly:literal,nlpOnlyPower:true})
  if(current===run)$('help').textContent=result||'Say “bulb on” or “bulb off”.'
}
function recoverEngine(engine,reason) {
  const next=nextEngine(engine,reason)
  if (!next) return stop('Microphone or recognition unavailable. Allow microphone access and tap to retry.')
  stop()
  $('notice').textContent=(engine==='whisper'?'Whisper AI':'Browser speech')+
    ' unavailable ('+reason+'). Trying '+(next==='whisper'?'local Whisper AI':'offline Vosk')+'.'
  return start(false,next)
}
function startNative() {
  const Ctor=browserRecognizer()
  const local=speechMode==='device'
  const engine=local?'device':'browser'
  if (!Ctor || (local && !('processLocally' in Ctor.prototype))) {
    return recoverEngine(engine,'unsupported')
  }
  const run=current={abort:new AbortController(),native:true,now:0,cutoff:0,
    commandUntil:0,resetDetector:()=>{},phrases:[]}
  const clock=()=>performance.now()/1000
  run.now=clock()
  run.session=session(run)
  $('mic').setAttribute('aria-pressed','true')
  $('mic').setAttribute('aria-label','Stop microphone')
  $('notice').textContent=local?'On-device browser speech recognition.':'Browser speech service may process microphone audio remotely.'
  show('PERMISSION_REQUIRED','Allow browser speech recognition. No training needed.')
  const fallback=code=>{
    if(current!==run)return
    recoverEngine(engine,code)
  }
  const onText=(raw,final,confidence,alternatives)=>{
    if(current!==run || run.reading)return
    run.now=clock()
    $('result').textContent=(final?'Heard: ':'Hearing: ')+raw
    if(!final){$('help').textContent='Hearing: '+raw;return}
    if(run.now<run.cutoff)return
    const end=Math.max(run.now,run.session.lastEnd+0.01)
    handleRecognized(run,raw,confidence,alternatives,end-0.15,end,'browser NLP')
  }
  const launch=()=>{
    if(current!==run)return
    try{
      const dispose=startBrowserSpeech({Ctor,lang:speechLang,local,onText,
        hints:[name,alias,'bulb on','bulb off','turn on the light','turn off the light'],
        onState:state=>{
          if(current!==run)return
          if(state==='listening'){
            show('ACTIVE_LISTENING','Say “bulb on” or “bulb off”. No wake name required.')
            $('monitor').textContent='Browser speech · '+speechLang
          }else $('help').textContent=state==='reconnecting'?'Reconnecting speech service…':state==='processing'?'Recognizing speech…':'Hearing speech…'
        },onFailure:fallback})
      if(current===run)run.nativeStop=dispose
      else dispose()
    }catch(e){fallback(e.message||'start-failed')}
  }
  run.nativeTick=setInterval(()=>{
    if(current!==run)return
    run.now=clock()
    $('count').textContent=run.session.remaining(run.now)?Math.ceil(run.session.remaining(run.now))+' s':''
  },250)
  // Browser service recognition starts from the user's microphone gesture.
  launch()
}

// Web Locks releases ownership asynchronously after the callback settles.
// A same-tab restart must wait for the old request to finish before probing.
let previousLock = Promise.resolve()
async function start(_unused = false, fallback = false) {
  if (current) return
  if (document.hidden) return stop('Open this tab before starting the microphone.')
  const selected=resolveEngine(speechMode,fallback)
  const whisper=selected==='whisper'
  if (selected==='browser'||selected==='device') return startNative()
  if (
    !navigator.mediaDevices?.getUserMedia ||
    !window.AudioWorkletNode ||
    !window.AudioContext ||
    !window.WebAssembly
  )
    return stop('Use a recent browser over HTTPS with microphone support.')
  if (document.hidden)
    return stop('Open this tab before starting the microphone.')
  const run = (current = {
    abort: new AbortController(),
    name,
    alias,
    cutoff: 0,
    pitch,
    accent,
    whisper,
    directPower: !!fallback,
  })
  const fail = (message) => {
    if (current === run)
      stop(
        typeof message === 'string'
          ? message
          : 'Speech stopped. Tap the microphone to retry.',
      )
  }
  $('mic').setAttribute('aria-label', 'Stop microphone')
  $('mic').setAttribute('aria-pressed', 'true')
  show('PERMISSION_REQUIRED')
  try {
    try {
      run.ctx = new AudioContext({ sampleRate: 16000 })
    } catch (error) {
      if (error.name !== 'NotSupportedError') throw error
      run.ctx = new AudioContext()
    }
    await run.ctx.resume()
    if (current !== run) return
    if (navigator.locks) {
      await previousLock
      if (current !== run) return
      const acquired = await new Promise((resolve, reject) => {
        previousLock = navigator.locks
          .request(key, { ifAvailable: true }, (lock) => {
            resolve(!!lock)
            if (lock && current === run)
              return new Promise((done) => (run.release = done))
          })
          .catch(reject)
      })
      if (!acquired)
        return fail('The microphone is in use in another Assistance tab.')
    }
    if (current !== run) return
    const { echoCancellation, noiseSuppression, autoGainControl } = config
    const audio = {
      channelCount: 1,
      echoCancellation,
      noiseSuppression,
      autoGainControl,
    }
    let stream
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { ...audio, ...(device ? { deviceId: { exact: device } } : {}) },
      })
    } catch (error) {
      if (
        !device ||
        !['OverconstrainedError', 'NotFoundError'].includes(error.name) ||
        current !== run
      )
        throw error
      stream = await navigator.mediaDevices.getUserMedia({ audio })
      if (current === run) {
        device = ''
        save()
        $('notice').textContent =
          'Saved microphone unavailable. Using system default.'
      }
    }
    if (current !== run) return stream.getTracks().forEach((t) => t.stop())
    run.stream = stream
    run.input = stream.getAudioTracks()[0].label || 'Microphone'
    refreshInputs()
    const track = stream.getAudioTracks()[0]
    track.onmute = () => {
      if (current !== run) return
      run.muted = true
      $('help').textContent = 'Input muted. Waiting for the microphone.'
    }
    track.onunmute = () => {
      if (current !== run || !run.muted) return
      run.muted = false
      run.cutoff = run.now || 0
      run.resetDetector?.()
      run.session = session(run)
      show('STANDBY')
    }
    track.onended = () =>
      fail('Microphone disconnected. Reconnect and tap to restart.')
    run.ctx.onstatechange = () => {
      if (
        current === run &&
        ['suspended', 'interrupted'].includes(run.ctx.state)
      )
        run.ctx.resume().catch(() => fail('Audio paused. Tap to restart.'))
    }
    show('MODEL_LOADING')
    run.timer = setTimeout(
      () =>
        fail(
          'Speech took too long to load. Check the connection and try again.',
        ),
      120000,
    )
    if (whisper) {
      clearTimeout(run.timer)
      await run.ctx.audioWorklet.addModule('capture.js')
      if(current!==run)return
      run.now=0
      run.commandUntil=0
      run.whisperOptions=whisperOptions(speechLang)
      run.session=session(run)
      show('MODEL_LOADING','Preparing local Whisper AI…')
      const fallbackLocal=message=>{
        if(current!==run)return
        recoverEngine('whisper',message)
      }
      await connectWhisper(run,{
        onReady:()=>{if(current===run){
          $('notice').textContent='Local Whisper AI · no training · '+run.whisperOptions.label
          show('ACTIVE_LISTENING','Say “bulb on” or “bulb off”.')
        }},
        onFrame:(now,level,info)=>{
          if(current!==run)return
          run.now=now
          $('level').value=level
          $('count').textContent=run.session.remaining(now)?Math.ceil(run.session.remaining(now))+' s':''
          $('monitor').textContent=run.input+' · Whisper AI ('+run.whisperOptions.label+') · '+(info.speech?'Speech detected':'Listening')
        },
        onText:(raw,start,end,confidence)=>{
          if(current!==run)return
          $('result').textContent='Heard: '+raw+(Number.isFinite(confidence)?' · token score '+Math.round(confidence*100)+'%':'')
          // The English greedy token score is an estimate, not calibrated
          // word confidence. Reject weak/empty scored results before routing.
          if(Number.isFinite(confidence)&&confidence<config.commandConfidence){
            $('help').textContent='Low recognition score. Repeat the phrase.'
            return
          }
          handleRecognized(run,raw,confidence,[],start,end,'local Whisper AI')
        },
        onStatus:message=>{if(current===run)$('help').textContent=message},
        onError:fallbackLocal
      })
      return
    } else {
    const useReview=enhanced && !fallback
    const notice=message=>{if(current===run)$('engineStatus').textContent=message}
    notice(useReview?'Loading Whisper and voice controls…':'Standard · Local voice controls and dictation')
    await Promise.all([load(run, fail),useReview?openWhisper(run,notice):null])
    }
    if (current !== run) return
    clearTimeout(run.timer)
    listen(run, fail)
    if (run.directPower) {
      $('notice').textContent='Offline Vosk fallback · English · no training required.'
      $('help').textContent='Say “bulb on” or “bulb off”.'
    }
  } catch (e) {
    if (whisper && run.stream && current===run)
      return recoverEngine('whisper', e.name || 'initialization-failed')
    fail(
      {
        NotAllowedError:
          'Allow the microphone in site settings, then tap to retry.',
        OverconstrainedError:
          'Selected microphone unavailable. Choose System default in the audio test panel.',
        NotFoundError: 'Connect a microphone and try again.',
        NotReadableError: 'Close other microphone apps and retry.',
        NotSupportedError:
          'This browser does not support the required audio format.',
      }[e.name] ||
        'Speech could not load. Check your connection and free memory, then retry.',
    )
  }
}
$('setup').onsubmit = (e) => {
  e.preventDefault()
  const value = cleanName($('name').value)
  if (!value) {
    $('invalid').textContent = 'Use 2–32 English letters and up to three words.'
    return
  }
  enhanced=$('enhanced').checked
  name = value
  speechMode=$('setupEngine').value
  save()
  setup()
  start()
}
$('mic').onclick = () => (current ? stop() : start())
for (const [id,power] of [['manualOn',true],['manualOff',false]]) {
  $(id).onclick = () => {
    setLight(power)
    $('lampInfo').textContent = 'Manual test: ' + (power ? 'ON' : 'OFF')
  }
}
$('rename').onclick = () => {
  stop()
  setup(true)
  $('name').select()
}
$('cancel').onclick = () => setup()
$('reset').onclick = () => {
  stop()
  cancelTimer()
  brightness = 100
  color = 'gold'
  setLight(false)
  enhanced=false
  name = device = ''
  accent = 'english'
  pitch = true
  speechMode = 'offline'
  speechLang = 'en-IN'
  $('literalOnly').checked = false
  $('device').value = ''
  save()
  setup()
}
$('copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText($('text').value)
    $('copy').textContent = 'Copied'
  } catch {
    $('text').select()
    $('notice').textContent =
      'Use your device’s Copy action on the selected text.'
  }
  setTimeout(() => ($('copy').textContent = 'Copy'), 1400)
}
$('literalOnly').onchange = () => {
  clearSnapshot = null
  if (!current?.session) return
  current.cutoff = current.now
  current.pending = 0
  current.partial = ''
  current.session = session(current)
  current.resetDetector?.()
}
async function refreshInputs() {
  try {
    const inputs = (await navigator.mediaDevices.enumerateDevices()).filter(
      (d) => d.kind === 'audioinput' && d.deviceId,
    )
    const choices = [
      new Option('System default', ''),
      ...inputs.map(
        (d, i) => new Option(d.label || 'Input ' + (i + 1), d.deviceId),
      ),
    ]
    if (device && !inputs.some((d) => d.deviceId === device))
      choices.push(new Option('Saved microphone', device))
    $('device').replaceChildren(...choices)
    $('device').value = device
  } catch {}
}
$('audio').ontoggle = () => {
  if ($('audio').open) refreshInputs()
  else $('result').textContent = ''
}
navigator.mediaDevices?.addEventListener?.('devicechange', refreshInputs)
for(const id of ['speechEngine','speechLang']) $(id).onchange=()=>{
  const active=!!current
  if(active)stop()
  speechMode=$('speechEngine').value
  speechLang=$('speechLang').value
  save()
  if(active)start()
}
$('browserStart').onclick=()=>{
  if(current)stop()
  speechMode='browser'
  $('speechEngine').value='browser'
  save()
  start()
}
for (const id of ['device', 'accent', 'pitch'])
  $(id).onchange = () => {
    const active = !!current
    if (active) stop()
    device = $('device').value
    accent = $('accent').value
    pitch = $('pitch').checked
    save()
    if (active) start()
  }
window.addEventListener('pagehide', () => {
  if (current) stop()
})
document.addEventListener('visibilitychange', () => {
  if (timerEnd && timerEnd <= Date.now()) setLight(false)
  if (document.hidden && current)
    stop('Listening paused while away. Tap to restart.')
})
document.documentElement.style.setProperty(
  '--speed',
  config.transitionMs + 'ms',
)
setup(true)
if ('serviceWorker' in navigator) {
  navigator.serviceWorker
    .register('./sw.js')
    .then((reg) => {
      const update = () => {
        $('notice').textContent =
          'Update available. Copy notes, close all Assistance tabs and reopen.'
      }
      if (reg.waiting) update()
      reg.onupdatefound = () => {
        const worker = reg.installing
        worker.onstatechange = () => {
          if (
            worker.state === 'installed' &&
            navigator.serviceWorker.controller
          )
            update()
        }
      }
    })
    .catch(() => {
      $('notice').textContent = 'Offline storage unavailable.'
    })
}
