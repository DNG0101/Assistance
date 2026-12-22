import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cleanName, Session, intent } from '../site/session.js'
import { reconcile } from '../site/engine.js'

function harness(name = 'Alexa', alias = '') {
  let bulb = false,
    notes = []
  const s = new Session(
    name,
    (state, data) => {
      if (state === 'COMMAND_EXECUTED') bulb = data
      if (state === 'TRANSCRIBING') notes.push(data)
    },
    alias,
  )
  const say = (text, start = 0, duration = 1, conf = 1) => {
    const words = text.split(' ')
    s.final(
      words.map((word, i) => ({
        word,
        start: start + (i * duration) / words.length,
        end: start + ((i + 1) * duration) / words.length,
        conf,
      })),
    )
  }
  return { say, s, notes, power: () => bulb }
}
test('validate names and whitespace', () => {
  assert.equal(cleanName('  jARVis  '), 'Jarvis')
  assert.equal(cleanName(' hey   friday '), 'Hey Friday')
  for (const input of ['', 'A', '<script>', 'one two three four', '1'])
    assert.equal(cleanName(input), '')
})
test('standby, dictation, duplicate and timeout', () => {
  const { s, say, notes } = harness()
  say('how are you')
  say('alexa how are you', 2)
  say('alexa how are you', 2)
  say('i am doing good', 7)
  say('what about you', 12)
  s.tick(22)
  assert.equal(s.remaining(22), 1)
  s.tick(23)
  assert.equal(s.state, 'STANDBY')
  say('hello', 24)
  assert.deepEqual(notes, [
    'How are you?',
    'I am doing good.',
    'What about you?',
  ])
})
test('wake alone, delayed recognition, continuous minute', () => {
  const { s, say, notes } = harness()
  say('alexa')
  assert.equal(s.remaining(1), 10)
  s.tick(66)
  say('today i am going to hyderabad', 6, 60)
  assert.equal(s.remaining(66), 10)
  assert.deepEqual(notes, ['Today I am going to Hyderabad.'])
})
for (const gap of [9, 9.9, 10, 10.1])
  test('gap ' + gap, () => {
    const { s, say, power } = harness()
    say('alexa')
    s.tick(15)
    say('bulb on', 1 + gap)
    assert.equal(power(), gap < 10)
  })
test('wake reactivation and bulb state are independent', () => {
  const { say, power, notes, s } = harness()
  say('alexa bulb on')
  assert.ok(power())
  say('bulb off', 5)
  say('bulb on', 16)
  assert.equal(power(), false)
  say('alexa bulb on', 20)
  say('bulb on', 23)
  s.tick(35)
  say('bulb off', 36)
  assert.ok(power())
  say('alexa bulb off', 40)
  assert.equal(power(), false)
  assert.deepEqual(notes, [])
})
for (const direction of ['on', 'off'])
  test('all ' + direction + ' commands', () => {
    for (const phrase of [
      'bulb X',
      'light X',
      'lights X',
      'turn X the bulb',
      'turn the bulb X',
      'switch X the bulb',
      'switch the bulb X',
      'turn X the light',
      'switch X the light',
    ])
      assert.equal(intent(phrase.replace('X', direction)), direction === 'on')
  })
test('reject negations, quotations in context and unrelated mentions', () => {
  for (const text of [
    'do not turn on the bulb',
    'i forgot to switch off the bulb yesterday',
    'someone told me to turn on the light',
    'what happens if i say bulb on',
    'the bulb is not working',
    'never switch off the light',
  ])
    assert.equal(intent(text), null)
  const { say, power } = harness()
  say('alexa do not turn on the bulb')
  assert.equal(power(), false)
})
test('whole prefixes, rename and explicitly accepted aliases', () => {
  const { say, power } = harness('Alex')
  say('alexander bulb on')
  say('alexa bulb on', 2)
  assert.equal(power(), false)
  const renamed = harness('Jarvis', 'jar vis')
  renamed.say('alexa bulb on')
  assert.equal(renamed.power(), false)
  renamed.say('jar vis bulb on', 2)
  assert.ok(renamed.power())
})
test('low confidence noise and stale results do not extend time', () => {
  const { s, say, power } = harness()
  say('alexa bulb on', 0, 1, 0.2)
  assert.equal(power(), false)
  say('alexa', 1)
  say('noise', 9, 1, 0.15)
  say('bulb on', 3)
  assert.equal(s.deadline, 12)
  assert.equal(power(), false)
})
test('grammar cannot reverse polarity', () => {
  const words = ['light', 'off'].map((word, i) => ({
    word,
    start: i,
    end: i + 1,
    conf: 0.4,
  }))
  assert.equal(
    reconcile(words, [words[0], { ...words[1], word: 'on', conf: 1 }])[1].word,
    'off',
  )
})
test('eight synthetic hours of standby and repeated sessions', () => {
  const { s, say, notes } = harness()
  for (let i = 0; i < 28800; i++) {
    say(i % 30 === 0 ? 'alexa' : 'background', i, 0.3, i % 30 === 0 ? 1 : 0.1)
    s.tick(i + 0.4)
  }
  assert.deepEqual(notes, [])
  assert.equal(s.state, 'STANDBY')
})

import { blocked, grammar } from '../site/engine.js'
import {
  classify,
  matches,
  distance,
  PhraseDetector,
  validProfile,
  voiced,
} from '../site/acoustic.js'

const timed = (text, conf = 1) =>
  text
    .split(' ')
    .map((word, i) => ({ word, start: i * 0.35, end: (i + 1) * 0.35, conf }))
test('grammar repairs a misheard short command only when time aligned', () => {
  const { s, say, power } = harness()
  say('alexa bulb on', 0, 0.2)
  const words = timed('well bob').map((w) => ({
    ...w,
    start: w.start + 1,
    end: w.end + 1,
  }))
  const hints = timed('bulb off').map((w) => ({
    ...w,
    start: w.start + 1,
    end: w.end + 1,
  }))
  assert.deepEqual(reconcile(words, timed('bulb off')), words)
  s.final(reconcile(words, hints, 'Alexa'))
  assert.equal(power(), false)
})
test('reject bare appliance, low scores and conflicting polarities', () => {
  const { s, power, notes } = harness()
  const words = timed('alexa bulb on')
  assert.equal(blocked(words, timed('alexa do not turn on the bulb')), true)
  assert.equal(blocked(words, timed('alexa bulb off')), true)
  s.final(words, { blocked: true })
  assert.equal(power(), false)
  assert.deepEqual(notes, [])
  assert.equal(reconcile(timed('bulb'), timed('bulb on'))[0].word, 'bulb')
  assert.deepEqual(
    reconcile(timed('well off'), timed('bulb off', 0.2)),
    timed('well off'),
  )
})
test('a grammar-backed near name can wake, a substring cannot', () => {
  const { s, notes } = harness()
  const input = timed('alexis how are you')
  const corrected = reconcile(input, timed('alexa how are you'), 'Alexa')
  s.final(corrected)
  assert.deepEqual(notes, ['How are you?'])
  assert.equal(
    reconcile(timed('alexander'), timed('alex'), 'Alex')[0].word,
    'alexander',
  )
  assert.equal(reconcile(input, [], 'Alexa')[0].word, 'alexis')
  assert.ok(grammar('Nova').includes('nova bulb on'))
})
test('enrolled wake uses capture time, ignores delayed duplicates, expires', () => {
  const { s, say, power, notes } = harness()
  s.wake(2, 3)
  say('unrelated', 1)
  say('bulb on', 12.9)
  assert.ok(power())
  say('bulb off', 24)
  assert.ok(power())
  assert.deepEqual(notes, [])
})
test('acoustic comparison requires two matches and rejects ambiguous commands', () => {
  const a = Array.from({ length: 20 }, () => Array(16).fill(20))
  const b = Array.from({ length: 20 }, () => Array(16).fill(-20))
  assert.equal(validProfile([a, b, a]), true)
  assert.equal(validProfile([[], a, b]), false)
  assert.equal(distance(a, a), 0)
  assert.equal(matches([a, b, a], a), true)
  assert.equal(matches([b, b, a], a), false)
  assert.equal(classify({ on: [a, a, a], off: [a, a, a] }, a), null)
  assert.equal(classify({ on: [a, a, a], off: [b, b, b] }, a), true)
  assert.equal(classify({ on: [a, a, a], off: [b, b, b] }, b), false)
})
test('silence and isolated clicks cannot enroll', () => {
  const detector = new PhraseDetector()
  for (let i = 1; i < 40; i++) {
    const packet = new Float32Array(1600)
    if (i % 10 === 0) packet[200] = 0.5
    assert.equal(voiced(packet), false)
    assert.ok(!detector.add(packet, i / 10, i % 10 === 0, voiced(packet)))
  }
})

test('aligned decoder outputs recover short on/off commands and strip the name', () => {
  const full = [
    { word: 'alexa', start: 9.96, end: 10.56, conf: 0.291184 },
    { word: 'mo', start: 10.684696, end: 11.04, conf: 0.562495 },
    { word: 'ma', start: 11.04, end: 11.31, conf: 0.562495 },
  ]
  const grammar = [
    ['alexa', 8.58, 9.15],
    ['bulb', 9.21, 9.57],
    ['on', 9.57, 9.93],
  ].map(([word, start, end]) => ({
    word,
    start: (start * 1600) / 1380,
    end: (end * 1600) / 1380,
    conf: 1,
  }))
  const { s, power, notes } = harness()
  s.final(reconcile(full, grammar, 'Alexa'), {
    blocked: blocked(full, grammar),
  })
  assert.equal(power(), true)
  const second = timed('mo ma').map((w) => ({
    ...w,
    start: w.start + 14,
    end: w.end + 14,
  }))
  const secondHints = timed('bulb off').map((w) => ({
    ...w,
    start: w.start + 14,
    end: w.end + 14,
  }))
  s.final(reconcile(second, secondHints, 'Alexa'), {
    blocked: blocked(second, secondHints),
  })
  assert.equal(power(), false)
  assert.deepEqual(notes, [])
})

test('50 percent confidence accepts wake and explicit commands', () => {
  const { say, power, s, notes } = harness()
  say('alexa bulb on', 0, 1, 0.5)
  assert.equal(power(), true)
  say('bulb off', 3, 1, 0.5)
  assert.equal(power(), false)
  say('how are you', 5, 1, 0.5)
  assert.deepEqual(notes, ['How are you?'])
  s.tick(16)
  say('bulb on', 16, 1, 1)
  assert.equal(power(), false)
})
test('guarded fuzzy names, exactly 50 percent similarity, and unrelated speech', () => {
  const h = harness('Jarvis')
  h.say('jarvxxxy bulb on', 0, 1, 0.5)
  assert.equal(h.power(), true)
  const a = harness()
  a.say('alxza how are you', 0, 1, 0.5)
  assert.deepEqual(a.notes, ['How are you?'])
  const b = harness()
  b.say('alexander bulb on', 0)
  b.say('banana bulb on', 2)
  b.say('alexa bulb on', 4, 1, 0.49)
  assert.equal(b.power(), false)
})
test('fuzzy wake does not enable contradictory command', () => {
  const { s, power } = harness()
  s.final(timed('alxza bulb on', 0.5), { blocked: true })
  assert.equal(power(), false)
})

test('exact aliases take precedence over fuzzy single-word prefixes', () => {
  const h = harness('Jarvis', 'jar vis')
  h.say('jar vis bulb on', 0, 1, 0.5)
  assert.equal(h.power(), true)
  assert.deepEqual(h.notes, [])
  const words = timed('jar vis bulb off', 0.5)
  assert.deepEqual(reconcile(words, [], 'Jarvis', 'jar vis'), words)
})
test('split wake word is recognized and stripped from the command', () => {
  const h = harness()
  h.say('a lexa bulb on', 0, 1, 0.5)
  assert.equal(h.power(), true)
  h.say('al exa how are you', 3, 1, 0.5)
  assert.deepEqual(h.notes, ['How are you?'])
})
test('decoder results separated by ten seconds cannot bypass the wake window', () => {
  const h = harness()
  h.s.final([
    {word:'alexa',start:0,end:1,conf:1},
    {word:'bulb',start:11,end:11.4,conf:1},
    {word:'on',start:11.4,end:11.8,conf:1},
  ])
  assert.equal(h.power(), false)
})
test('optional alias and normalization are safe when omitted', () => {
  assert.ok(grammar('Nova').includes('nova bulb on'))
  assert.ok(grammar('Nova', null).includes('hey nova'))
})

test('a fused recognition requires matching polarity, time and a strong grammar', () => {
  for (const [token, action] of [['bone', 'on'], ['both', 'off']]) {
    const words = [{ word: token, start: 0, end: 0.7, conf: 1 }]
    const hints = timed('bulb ' + action)
    assert.deepEqual(reconcile(words, hints), hints)
    assert.deepEqual(reconcile(words, timed('bulb ' + action, 0.8)), words)
    assert.deepEqual(reconcile(words, timed(action === 'on' ? 'bulb off' : 'bulb on')), words)
    assert.deepEqual(reconcile(words, []), words)
    const noun = [{ ...words[0], word: 'bulb', conf: 0.5 }]
    assert.deepEqual(reconcile(noun, hints).map(w => w.word), ["bulb"])
  }
})

test('training retains the first packet and all 125 features at the maximum duration', () => {
  const det = new PhraseDetector()
  const pcm = new Float32Array(1600)
  let phrase
  for (let i = 1; i <= 30; i++)
    phrase = det.add(pcm, (23 + i) / 10, i <= 25, i <= 25)
  assert.equal(phrase.start, 2.3)
  assert.equal(phrase.sample.length, 125)
})

import { recoverWake } from '../site/engine.js'
import { SpeechLevel } from '../site/acoustic.js'

test('recover a dropped wake only with aligned, complete evidence', () => {
  const names = [['alexa']]
  for (const text of ['alexa how are you', 'alexa turn on the light', 'alexa bulb off']) {
    const hints = timed(text), body = hints.slice(1)
    assert.deepEqual(recoverWake(body, hints, names), hints)
    assert.equal(recoverWake(body, timed(text, 0.6), names), body)
    assert.equal(recoverWake(body, hints, [['lucy']]), body)
    const delayed = body.map(w => ({...w,start:w.start+10,end:w.end+10}))
    assert.equal(recoverWake(delayed, hints, names), delayed)
  }
  const words = timed('alexa bulb on').slice(1)
  assert.equal(recoverWake(words, timed('alexa bulb off'), names), words)
  assert.equal(recoverWake(words, timed('alexa do not turn on the light'), names), words)
})

test('quiet voiced input gains headroom, with a peak ceiling and no idle boost', () => {
  const level = new SpeechLevel()
  const signal = amplitude => Float32Array.from({length:1600}, (_,i) =>
    amplitude * Math.sin(2 * Math.PI * 180 * i / 16000))
  for(let i=0;i<10;i++) assert.equal(level.process(signal(0)).gain,1)
  const quiet = signal(0.0002)
  const result = level.process(quiet)
  assert.ok(result.above && result.gain > 1 && result.gain <= 32)
  const loud = signal(0.94)
  level.process(loud)
  assert.ok(Math.max(...loud) <= 0.95)
  for(let i=0;i<60;i++) level.process(signal(0.005))
  const fan = level.process(signal(0.005))
  assert.equal(fan.above,false)
  assert.equal(fan.gain,1)
})

test('aligned command grammar repairs a split name and a confused verb, preserving polarity', () => {
  const hints = timed('alexa turn off the light')
  const split = [
    {...hints[0], word: 'alex', end: 0.24},
    {...hints[0], word: 'the', start: 0.24},
    ...hints.slice(1),
  ]
  assert.deepEqual(reconcile(split, hints, 'Alexa'), hints)
  const both = split.map(w => w.word === 'turn' ? {...w, word:'third'} : w)
  assert.deepEqual(reconcile(both, hints, 'Alexa'), hints)
  const verb = timed('alexa third off the light')
  assert.deepEqual(reconcile(verb, hints, 'Alexa'), hints)
  assert.deepEqual(reconcile(verb, timed('alexa turn on the light'), 'Alexa'), verb)
  const negative = timed('alexa never off the light')
  assert.deepEqual(reconcile(negative, hints, 'Alexa'), negative)
})

test('quiet opening verb is restored only with a corroborated direction and appliance', () => {
  const hints = timed('alexa turn on the light'), tail = hints.slice(2)
  const names = [['alexa']]
  assert.deepEqual(recoverWake(tail, hints, names), hints)
  assert.equal(recoverWake(tail, timed('alexa turn off the light'), names), tail)
  assert.equal(recoverWake(tail, timed('alexa never on the light'), names), tail)
  assert.equal(recoverWake(tail, hints.slice(1), names), tail)
})

test('quiet speech at startup is not treated as room noise', () => {
  const level = new SpeechLevel()
  for (let n=0; n<12; n++) {
    const wave = Float32Array.from({length:1600}, (_,i) => 0.0002 * Math.sin(i * 0.07))
    assert.equal(level.process(wave).above, true)
  }
})
import './commands.mjs'


import { consensusWake } from '../site/engine.js'

test('empty general transcript can recover only an isolated agreed wake', () => {
  const names = [['alexa'], ['jarvis'], ['hey', 'friday']]
  const wake = timed('alexa', 0.9)
  assert.equal(consensusWake(wake, timed('alexa', 0.85), names), wake)
  const jarvis = timed('hey jarvis', 0.9)
  assert.equal(consensusWake(jarvis, timed('hey jarvis', 0.9), names), jarvis)
  for (const text of ['alexander', 'alexa bulb on', 'not alexa', 'alexa hello', '[unk] alexa'])
    assert.equal(consensusWake(timed(text), timed(text), names), null)
  assert.equal(consensusWake(wake, timed('jarvis'), names), null)
  assert.equal(consensusWake(wake, timed('alexa', 0.79), names), null)
  assert.equal(consensusWake(wake, wake.map(w => ({...w, start: w.start + 0.4, end: w.end + 0.4})), names), null)
  assert.equal(consensusWake(wake, [], names), null)
  assert.equal(consensusWake(timed('max'), timed('max'), [['max']]), null)
  assert.equal(consensusWake(wake, [{...wake[0], conf: NaN}], names), null)
})

test('recovered isolated wake opens session without executing an action', () => {
  const {s, power, notes} = harness()
  const words = timed('alexa', 0.9)
  s.final(consensusWake(words, words, [['alexa']]), {verifiedOnly: true})
  assert.equal(s.state, 'ACTIVE_LISTENING')
  assert.equal(power(), false)
  assert.deepEqual(notes, [])
})

test('consensus preserves a name that literally begins with hey', () => {
  const words = timed('hey friday', 0.9)
  assert.equal(consensusWake(words, words, [['hey', 'friday']]), words)
})


import { consensusPower } from '../site/engine.js'
test('empty ASR recovery accepts aligned explicit named and active bulb commands', () => {
  const names = [['alexa']]
  for (const phrase of ['alexa bulb on','alexa bulb off','turn on the light','turn off the light']) {
    const a = timed(phrase, 0.9)
    assert.equal(consensusPower(a, timed(phrase,0.85), [], names), a)
    assert.equal(consensusPower(a, timed(phrase,0.6), [], names), null)
    const b = timed(phrase,0.5)
    assert.equal(consensusPower(b,b,b,names),b)
  }
  const on = timed('alexa bulb on',0.9)
  assert.equal(consensusPower(on,timed('alexa bulb off'),[],names),null)
  assert.equal(consensusPower(on,on,timed('do not'),names),null)
  assert.equal(consensusPower(on,on,timed('type bulb on'),names),null)
  assert.equal(consensusPower(on,on,timed('bulb off'),names),null)
  assert.equal(consensusPower(on,timed('bulb on'),[],names),null)
  assert.equal(consensusPower(on,on.map(w=>({...w,start:w.start+1,end:w.end+1})),[],names),null)
})
test('explicit personal command mode switches both ways without any transcript', () => {
  const {s,power,notes} = harness()
  assert.equal(s.personalPower(true,1,2),true)
  assert.equal(power(),true)
  assert.equal(s.personalPower(false,1,2),false)
  assert.equal(power(),true)
  assert.equal(s.personalPower(false,3,4),true)
  assert.equal(power(),false)
  assert.equal(s.personalPower(null,5,6),false)
  assert.deepEqual(notes,[])
})


import { pcm16k } from '../site/engine.js'
import { commandScores } from '../site/acoustic.js'
test('audio packets normalize to the same 16 kHz frame size', () => {
  for (const n of [0,800,1600,4410,4800]) {
    const packet = new Float32Array(n).fill(0.25)
    const data = pcm16k(packet)
    assert.equal(data.length,1600)
    assert.ok(data.every(v=>v===(n?0.25:0)))
  }
})
test('command diagnostics reject ambiguous and out-of-range inputs', () => {
  const a=Array.from({length:20},()=>Array(16).fill(20))
  const b=Array.from({length:20},()=>Array(16).fill(-20))
  const controls={on:[a,a,a],off:[b,b,b]}
  assert.equal(commandScores(controls,a).power,true)
  assert.equal(commandScores(controls,b).power,false)
  assert.equal(commandScores(controls,[]).power,null)
  assert.equal(commandScores({on:[a,a,a],off:[a,a,a]},a).power,null)
})


import { nlpPower, browserRecognizer, startBrowserSpeech } from '../site/native.js'
test('natural language bulb commands do not require training or wake name',()=>{
  for(const phrase of ['bulb on','turn the light on','please switch on the lamp','could you turn on my light please','Raju bulb on','బల్బ్ ఆన్ చేయండి'])
    assert.equal(nlpPower(phrase,['Raju']),true,phrase)
  for(const phrase of ['bulb off','switch the lights off','kindly turn off the light now','Raju bulb off','లైట్ ఆఫ్ చేయండి'])
    assert.equal(nlpPower(phrase,['Raju']),false,phrase)
  for(const phrase of ['do not turn on the light','what if the bulb is on','type bulb off','bulb on and off','bulb','on','I said bulb on','turn off the microphone'])
    assert.equal(nlpPower(phrase,['Raju']),null,phrase)
})
test('browser adapter uses final flag and cancels restart when stopped',()=>{
  let instance, task, cancelled=false,seen=[]
  class Fake {
    constructor(){instance=this}
    start(){this.onstart?.()}
    abort(){}
  }
  assert.equal(browserRecognizer({webkitSpeechRecognition:Fake}),Fake)
  const stop=startBrowserSpeech({Ctor:Fake,lang:'en-IN',onText:(...a)=>seen.push(a),onState:()=>{},onFailure:()=>assert.fail('unexpected failure'),schedule:fn=>{task=fn;return 1},cancel:()=>{cancelled=true}})
  let result=[{transcript:'bulb on',confidence:.9}]
  result.isFinal=false
  instance.onresult({resultIndex:0,results:[result]})
  assert.equal(seen[0][1],false)
  result.isFinal=true
  instance.onresult({resultIndex:0,results:[result]})
  assert.equal(seen[1][1],true)
  instance.onend()
  assert.equal(typeof task,'function')
  stop()
  assert.equal(cancelled,true)
  assert.equal(instance.onresult,null)
})


test('native speech startup timeout aborts silent service and reports fallback',()=>{
  let instance, failure, next=0
  const tasks=new Map()
  class Silent {
    constructor(){instance=this}
    start(){}
    abort(){this.aborted=true}
  }
  startBrowserSpeech({Ctor:Silent,lang:'en-IN',onText:()=>{},onState:()=>{},
    onFailure:code=>failure=code,startupMs:100,
    schedule:(fn,ms)=>{assert.equal(ms,100);tasks.set(++next,fn);return next},
    cancel:id=>tasks.delete(id)})
  tasks.get(1)()
  assert.equal(failure,'startup-timeout')
  assert.equal(instance.aborted,true)
  assert.equal(tasks.size,0)
})
test('duplicate native finals cannot repeat a voice action',()=>{
  let instance,seen=0
  class Fake {constructor(){instance=this}start(){this.onstart()}abort(){}}
  const stop=startBrowserSpeech({Ctor:Fake,lang:'en-IN',onText:()=>seen++,onState:()=>{},onFailure:()=>assert.fail('failure')})
  const result=[{transcript:'toggle bulb',confidence:1}]
  result.isFinal=true
  const event={resultIndex:0,results:[result]}
  instance.onresult(event)
  instance.onresult(event)
  assert.equal(seen,1)
  stop()
})


import {choosePower} from '../site/native.js'
import {UtteranceBuffer} from '../site/utterance.js'
test('alternative recognition only recovers a supported, unambiguous power intent',()=>{
  assert.deepEqual(choosePower('well on',.8,[{text:'bulb on',confidence:.7}]),{power:true,blocked:false})
  assert.equal(choosePower('bulb on',.8,[{text:'bulb off',confidence:.7}]).blocked,true)
  assert.equal(choosePower('do not turn on the light',.9,[{text:'bulb on',confidence:.9}]).power,null)
  assert.equal(choosePower('hello there',.9,[{text:'bulb on',confidence:.9}]).power,null)
  assert.equal(choosePower('bulb off',.2,[]).blocked,true)
  assert.deepEqual(choosePower('Raju what are you doing',.9,[],['Raju']),{power:null,blocked:false})
  assert.deepEqual(choosePower('type bulb off',.9,[{text:'bulb off',confidence:.9}]),{power:null,blocked:false})
  assert.deepEqual(choosePower('I do not like this',.9,[]),{power:null,blocked:false})
})
test('Whisper utterances preserve pre-roll, require voiced frames and stop at silence',()=>{
  const b=new UtteranceBuffer(),packet=new Float32Array(1600).fill(.1)
  for(let i=1;i<=3;i++)assert.equal(b.add(packet,i/10,false,false),null)
  for(let i=4;i<=6;i++)assert.equal(b.add(packet,i/10,true,true),null)
  for(let i=7;i<=11;i++)assert.equal(b.add(packet,i/10,false,false),null)
  const segment=b.add(packet,1.2,false,false)
  assert.ok(segment)
  assert.equal(segment.pcm.length,8*1600)
  assert.equal(segment.end,.6)
  assert.ok(segment.start<.1)
  for(let i=13;i<=40;i++)assert.equal(b.add(packet,i/10,true,false),null)
})


import {nextEngine,resolveEngine} from '../site/recovery.js'
test('recovery never loops or sends local audio to the browser service',()=>{
  assert.equal(nextEngine('browser','network'),'whisper')
  assert.equal(nextEngine('device','unsupported'),'whisper')
  assert.equal(nextEngine('whisper','timeout'),'offline')
  assert.equal(nextEngine('offline','timeout'),null)
  for(const mode of ['browser','device','whisper','offline'])
    assert.equal(nextEngine(mode,'not-allowed'),null)
  assert.equal(resolveEngine('auto'),'whisper')
  assert.equal(resolveEngine('browser','whisper'),'whisper')
  assert.equal(resolveEngine('browser','offline'),'offline')
  assert.equal(resolveEngine('whisper',false),'whisper')
})
test('Indian language command forms are complete, with no opposite-direction guesses',()=>{
  for(const phrase of ['लाइट चालू करो','बत्ती जला दो','light chalu karo','light veyyi','లైట్ వేయండి'])
    assert.equal(nlpPower(phrase),true,phrase)
  for(const phrase of ['लाइट बंद करो','बत्ती बुझा दो','light band karo','light aapeyyi','లైట్ ఆపండి'])
    assert.equal(nlpPower(phrase),false,phrase)
  for(const phrase of ['लाइट बंद मत करो','light on and off','light band karo or on','లైట్ ఆన్ చేయవద్దు'])
    assert.equal(nlpPower(phrase),null,phrase)
})


import {whisperOptions,whisperModel} from '../site/whisper-options.js'
test('Whisper model selection is local, bounded and language-specific',()=>{
  assert.equal(whisperOptions('en-IN').model,'Xenova/whisper-tiny.en')
  assert.deepEqual(whisperOptions('te-IN'),{model:'Xenova/whisper-tiny',language:'telugu',label:'Telugu'})
  assert.equal(whisperOptions('hi-IN').language,'hindi')
  assert.equal(whisperOptions('unknown').language,null)
  assert.equal(whisperModel('https://example.invalid','hindi').model,'Xenova/whisper-tiny.en')
  assert.equal(whisperModel('Xenova/whisper-tiny','telugu').language,'telugu')
})
test('alternatives cannot promote incidental conversation to a bulb command',()=>{
  for(const raw of ['ball on the table','light on the wall','well on my way','bulb on the shelf','bulb on and off']){
    const result=choosePower(raw,.9,[{text:'bulb on',confidence:.9}])
    assert.equal(result.power,null,raw)
  }
  assert.equal(choosePower('ball off',.8,[{text:'bulb off',confidence:.8}]).power,false)
  assert.equal(choosePower('ball off',.2,[{text:'bulb off',confidence:.8}]).power,null)
})
test('mixed-language power commands preserve exact direction',()=>{
  for(const phrase of ['light ఆన్ చేయండి','లైట్ on చేయి','लाइट को चालू कर दो','light on करो'])
    assert.equal(nlpPower(phrase),true,phrase)
  for(const phrase of ['light ఆఫ్ చేయండి','లైట్ off చేయి','लाइट को बंद कर दो','light off करो'])
    assert.equal(nlpPower(phrase),false,phrase)
  assert.equal(nlpPower('लाइट को बंद मत करो'),null)
})

import { AudioWindow, needsReview, review, orderedFinals } from '../site/hybrid.js'

const spoken = (s, conf=.85) => s.split(' ').map((word,i)=>({word,conf,start:i*.3,end:i*.3+.25}))
const wakeNames = [['raju']]
test('Second pass skips idle audio, literal speech and recognized commands',()=>{
  for (const phrase of ['people chatting','raju type bulb on','raju bulb off','raju clear transcript'])
    assert.equal(needsReview(spoken(phrase),wakeNames,false),false,phrase)
  assert.equal(needsReview(spoken('raju what are you doing'),wakeNames,false),true)
})
test('Review cannot invent actions, lose a negation or accept scores below 50%',()=>{
  const run=(text,confidence=.5,first='raju what are you doing')=>
    review(spoken(first),wakeNames,[],[],{text,confidence})
  for(const text of ['Raju bulb off','Raju clear transcript','Raju turn on the light','Raju delete last word','Thank you for watching'])
    assert.deepEqual(run(text),{})
  assert.deepEqual(run('Raju what are you doing',.49),{})
  assert.deepEqual(run('Raju I am going',.8,'raju i am not going'),{})
  assert.deepEqual(run('Raju, what are you doing?'),{dictation:'what are you doing'})
})
test('Audio history is bounded, copied, gap checked and erasable',()=>{
  const audio=new AudioWindow(), frame=new Float32Array(1600).fill(.25)
  for(let i=1;i<=270;i++)audio.add(i,frame)
  frame.fill(0)
  assert.equal(audio.read(0,.4),null)
  assert.equal(audio.read(20,21)[0],.25)
  audio.add(272,frame)
  assert.equal(audio.read(26.8,27.2),null)
  audio.clear()
  assert.equal(audio.read(20,21),null)
})
test('Stopping recognition discards a pending second pass',async()=>{
  let finish
  const run={abort:new AbortController(),session:{names:wakeNames,remaining:()=>0},window:{read:()=>new Float32Array(1600)},reviewAudio:()=>new Promise(r=>finish=r)}
  const accepted=[]
  const handle=orderedFinals(run,w=>accepted.push(w),()=>{})
  handle(spoken('raju what are you doing'))
  handle(spoken('raju bulb on'))
  run.abort.abort()
  finish({text:'raju hello',confidence:1})
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(accepted,[])
})


import { speechTokens } from '../site/native.js'
test('Multilingual dictation retains scripts, combining marks, digits and contractions',()=>{
  assert.deepEqual(speechTokens("Raju, నేను 25 ఏళ్ల వాడిని"),['raju','నేను','25','ఏళ్ల','వాడిని'])
  assert.deepEqual(speechTokens("Raju मुझे 100 रुपये चाहिए"),['raju','मुझे','100','रुपये','चाहिए'])
  assert.deepEqual(speechTokens("I don’t know"),['i',"don't",'know'])
  const notes=[],session=new Session('Raju',(state,data)=>{if(state==='TRANSCRIBING')notes.push(data)})
  const words=speechTokens('Raju నాకు తెలుగు తెలుసు').map((word,i)=>({word,conf:.9,start:i*.2,end:i*.2+.1}))
  session.final(words,{verifiedOnly:true,nlpOnlyPower:true,includeName:false})
  assert.equal(notes[0],'నాకు తెలుగు తెలుసు.')
})
test('Credible negative alternatives veto an otherwise valid power result',()=>{
  assert.equal(choosePower('bulb on',.95,[{text:'do not turn on the bulb',confidence:.8}]).power,null)
  assert.equal(choosePower('bulb off',.95,[{text:'type bulb off',confidence:.8}]).power,null)
  assert.equal(choosePower('bulb on',.95,[{text:'do not turn on the bulb',confidence:.2}]).power,true)
})
test('NLP-only mode cannot strip foreign-script negation into an English power command',()=>{
  const events=[],s=new Session('Raju',(state,data)=>events.push([state,data]))
  s.final(speechTokens('Raju bulb on చేయవద్దు').map((word,i)=>({word,conf:1,start:i*.2,end:i*.2+.1})),{verifiedOnly:true,nlpOnlyPower:true})
  assert.equal(events.some(([state])=>state==='COMMAND_EXECUTED'),false)
})


import {WakeSession,firstPower,timedSpeech} from '../site/wake-session.js'
test('Production wake controller: four-second start window, one ordered action',()=>{
  const events=[],s=new WakeSession('Raju',(state,data)=>{if(state==='COMMAND_EXECUTED')events.push(data)})
  const send=(text,start,end)=>s.final(timedSpeech(text,.9,start,end))
  send('bulb on',0,.5)
  assert.deepEqual(events,[])
  send('raju',1,1.3)
  assert.ok(Math.abs(s.remaining(1.3)-4)<1e-8)
  send('hello',1.4,1.6)
  assert.equal(s.deadline,5.3)
  send('please bulb on and bulb off',1.7,3.8)
  assert.deepEqual(events,[true])
  assert.equal(s.remaining(3.8),0)
  send('bulb off',3.9,4.2)
  assert.deepEqual(events,[true])
  send('raju bulb off then bulb on',5,7)
  assert.deepEqual(events,[true,false])
  send('raju',8,8.2)
  s.tick(12.3)
  send('bulb on',12.4,12.9)
  assert.deepEqual(events,[true,false])
  send('raju do not turn on the light',13,15)
  assert.deepEqual(events,[true,false])
  send('raju bulb on',17,18)
  assert.deepEqual(events,[true,false,true])
})
test('Delayed captured commands and split final fragments obey one wake',()=>{
  const events=[],s=new WakeSession('Raju',(state,data)=>{if(state==='COMMAND_EXECUTED')events.push(data)})
  s.final(timedSpeech('raju',.9,0,.3))
  s.tick(5)
  s.final(timedSpeech('bulb',.9,1,1.2))
  s.final(timedSpeech('off',.9,1.3,1.5))
  assert.deepEqual(events,[false])
  s.final(timedSpeech('bulb on',.9,2,2.5))
  assert.deepEqual(events,[false])
})
test('Ordered parser rejects negation, literal, incidental mentions and low confidence',()=>{
  for(const text of ['do not turn on the bulb','bulb on చేయవద్దు','type bulb on','bulb on the table'])
    assert.equal(firstPower(timedSpeech(text,.9,0,2)),null,text)
  assert.equal(firstPower(timedSpeech('bulb on',.2,0,1)),null)
  assert.equal(firstPower(timedSpeech('bulb off and bulb on',.9,0,2)).power,false)
  assert.equal(firstPower(timedSpeech('please turn on the light then turn off the light',.9,0,3)).power,true)
})

test('Adaptive deadline accepts a contiguous command started in time',()=>{
  const result=[],s=new WakeSession('Raju',(state,data)=>{if(state==='COMMAND_EXECUTED')result.push(data)})
  const send=(text,start,end)=>s.final(timedSpeech(text,.9,start,end))
  send('raju',0,.5)
  send('bulb',3.5,4.3)
  assert.ok(s.deadline>4.5)
  send('on',4.8,5.1)
  assert.deepEqual(result,[true])
  send('bulb off',5.2,5.8)
  assert.deepEqual(result,[true])
  send('raju',6,6.5)
  send('bulb off',10,11)
  assert.deepEqual(result,[true,false])
})
test('Unrelated audio, a late start and excessive pauses cannot authorize a command',()=>{
  const result=[],s=new WakeSession('Raju',(state,data)=>{if(state==='COMMAND_EXECUTED')result.push(data)})
  const send=(text,start,end)=>s.final(timedSpeech(text,.9,start,end))
  send('raju',0,.5)
  s.speech(4.6,3.9)
  assert.ok(s.remaining(4.6)>0)
  send('hello',3.9,4.7)
  send('bulb on',4.8,5.4)
  assert.deepEqual(result,[])
  send('raju',6,6.5)
  send('bulb',10,10.4)
  send('on',12,12.2)
  assert.deepEqual(result,[])
  send('raju',13,13.5)
  send('bulb on',17,22)
  assert.deepEqual(result,[])
})
test('Split negation remains a veto',()=>{
  const result=[],s=new WakeSession('Raju',(state,data)=>{if(state==='COMMAND_EXECUTED')result.push(data)})
  const send=(text,start,end)=>s.final(timedSpeech(text,.9,start,end))
  send('raju',0,.5)
  send('do not',3,3.3)
  send('bulb on',3.4,4.7)
  assert.deepEqual(result,[])
})

test('Repeated wake discards previous partial command and restarts the full window',()=>{
  const result=[],s=new WakeSession('Raju',(state,data)=>{if(state==='COMMAND_EXECUTED')result.push(data)})
  const send=(text,start,end,options)=>s.final(timedSpeech(text,.9,start,end),options)
  send('raju',0,.5)
  send('bulb',3.8,4.1)
  send('raju',4.2,4.6)
  assert.equal(s.pending.length,0)
  assert.ok(Math.abs(s.remaining(4.6)-4)<1e-8)
  send('off',4.7,5)
  assert.deepEqual(result,[])
  send('bulb off',7,7.5)
  assert.deepEqual(result,[false])
  send('raju bulb raju bulb on',8,9.5)
  assert.deepEqual(result,[false,true])
  send('raju raju bulb off',10,11.5)
  assert.deepEqual(result,[false,true,false])
  send('raju bulb on raju bulb off',12,14)
  assert.deepEqual(result,[false,true,false,true])
  send('raju type raju bulb off',15,16)
  assert.deepEqual(result,[false,true,false,true])
})
test('OFF homophone repair requires credible matching alternative, with wake and direction preserved',()=>{
  const result=[],s=new WakeSession('Raju',(state,data)=>{if(state==='COMMAND_EXECUTED')result.push(data)})
  const send=(text,start,end,alternatives=[])=>s.final(timedSpeech(text,.9,start,end),{alternatives})
  send('raju bulb of',0,1)
  assert.deepEqual(result,[])
  send('raju bulb of',2,3,[{text:'raju bulb off',confidence:.8}])
  assert.deepEqual(result,[false])
  send('raju bulb of',4,5,[{text:'raju bulb on',confidence:.9}])
  assert.deepEqual(result,[false])
  send('raju shut off the light',6,7.5)
  assert.deepEqual(result,[false,false])
  send('raju bulb off',8,9,[{text:'raju do not turn off the bulb',confidence:.9}])
  assert.deepEqual(result,[false,false])
})
