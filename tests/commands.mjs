import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Session } from '../site/session.js'
import { action, Notes } from '../site/actions.js'
import { blocked, reconcile, verifyPhrase } from '../site/engine.js'

const tokens = (phrase, start = 0) =>
  phrase.split(' ').map((word, i) => ({
    word,
    conf: 1,
    start: start + i * 0.3,
    end: start + (i + 1) * 0.3,
  }))
function device(name = 'Alexa') {
  const notes = new Notes(),
    commands = [],
    actions = []
  const session = new Session(name, (event, value) => {
    if (event === 'COMMAND_EXECUTED') commands.push(value)
    if (event === 'TRANSCRIBING') notes.append(value)
    if (event === 'VOICE_ACTION') {
      actions.push(value.kind)
      notes.edit(value)
    }
  })
  let now = 0
  function say(phrase, options = {}) {
    const words = tokens(phrase, now)
    now = words.at(-1).end + 0.5
    return session.final(words, { verifiedOnly: true, ...options })
  }
  return { session, notes, commands, actions, say }
}

// 5 names × 10 word orders × 2 directions × 13 conditions.
// Each case asserts the effect on the light AND on the notes.
for (const name of ['alexa', 'jarvis', 'friday', 'nova', 'hey chitti']) {
  for (const template of [
    'bulb X',
    'light X',
    'lights X',
    'turn X the bulb',
    'turn X the light',
    'switch X the bulb',
    'switch X the light',
    'switch the bulb X',
    'turn the light X',
    'please turn X the lights',
  ]) {
    for (const direction of ['on', 'off']) {
      const command = template.replace('X', direction)
      const input = name + ' ' + command
      const opposite =
        name + ' ' + template.replace('X', direction === 'on' ? 'off' : 'on')
      const expected = direction === 'on'
      const cases = {
        combined(d) {
          d.say(input)
          return [expected]
        },
        followup(d) {
          d.say(name)
          d.say(command)
          return [expected]
        },
        standby(d) {
          d.say(command)
          return []
        },
        expired(d) {
          d.say(name)
          d.session.final(tokens(command, d.session.deadline))
          return []
        },
        beforeDeadline(d) {
          d.say(name)
          d.session.final(tokens(command, d.session.deadline - 0.1))
          return [expected]
        },
        unrelated(d) {
          d.say('someone ' + input)
          return []
        },
        negated(d) {
          d.say(name + ' do not ' + command, { blocked: true })
          return []
        },
        disagreement(d) {
          d.say(input, { blocked: blocked(tokens(input), tokens(opposite)) })
          return []
        },
        lowDirection(d) {
          const words = tokens(input)
          words.find((w) => w.word === direction).conf = 0.01
          d.session.final(words)
          return []
        },
        lowDevice(d) {
          const words = tokens(input)
          words.find((w) => /^(lights?|bulb)$/.test(w.word)).conf = 0.01
          d.session.final(words)
          return []
        },
        repeatedFinal(d) {
          d.say(input)
          d.session.final(tokens(input))
          return [expected]
        },
        halfConfidence(d) {
          d.session.final(tokens(input).map((w) => ({ ...w, conf: 0.5 })))
          return [expected]
        },
        reactivation(d) {
          d.say(name)
          d.session.final(tokens(input, 20))
          return [expected]
        },
      }
      for (const [scenario, run] of Object.entries(cases)) {
        test(input + ' / ' + scenario, () => {
          const d = device(name)
          const result = run(d)
          assert.deepEqual(d.commands, result)
          assert.equal(d.notes.value, '')
        })
      }
    }
  }
}

test('dictation, corrections, punctuation, case and history', () => {
  const d = device()
  for (const text of [
    'alexa hello world',
    'comma',
    'type friend',
    'new line',
    'capital letters',
    'type monday',
    'normal case',
    'replace monday with tuesday',
  ])
    d.say(text)
  assert.equal(d.notes.value, 'Hello world, friend\ntuesday')
  d.say('undo')
  assert.ok(d.notes.value.endsWith('MONDAY'))
  d.say('redo')
  d.say('delete last word')
  assert.equal(d.notes.value, 'Hello world, friend')
  d.say('new paragraph')
  d.say('how are you')
  d.say('delete last sentence')
  assert.equal(d.notes.value, 'Hello world, friend')
})
test('clear takes separate, timely confirmation and is reversible', () => {
  const d = device()
  d.say('alexa hello')
  d.say('clear the text box')
  assert.equal(d.notes.value, 'Hello.')
  d.say('cancel')
  d.say('confirm clear')
  assert.equal(d.notes.value, 'Hello.')
  d.say('clear transcript')
  d.say('confirm clear')
  assert.equal(d.notes.value, '')
  d.say('undo')
  assert.equal(d.notes.value, 'Hello.')
  d.say('clear text')
  d.session.final(tokens('alexa confirm clear', 40))
  assert.equal(d.notes.value, 'Hello.')
})
test('literal command text, paused dictation, standby and new wake', () => {
  const d = device()
  d.say('alexa type bulb on', { uncertain: true })
  d.say('stop dictation')
  d.say('a private conversation')
  d.say('turn on the light')
  d.say('stop listening')
  d.say('bulb off')
  assert.deepEqual(d.commands, [true])
  assert.equal(d.notes.value, 'bulb on')
  d.say('alexa start dictation')
  d.say('how are you')
  assert.equal(d.notes.value, 'bulb on How are you?')
})
test('weak wake matches and unrelated command hypotheses do not activate', () => {
  for (const name of [
    'alex',
    'algebra',
    'alert',
    'alexander',
    'alexia',
    'alice',
  ]) {
    const d = device()
    d.say(name + ' bulb on')
    assert.deepEqual(d.commands, [])
  }
  const words = tokens('alexa my mom')
  const hints = tokens('alexa bulb off')
  const names = [['alexa']]
  assert.deepEqual(verifyPhrase(words, hints, hints, names, true), words)
  assert.deepEqual(reconcile(words, hints, 'alexa'), words)
  const d = device()
  d.say('alexa my mom', { uncertain: true })
  assert.equal(d.notes.value, '')
})
test('extended controls parse only complete valid commands', () => {
  assert.deepEqual(action('turn off after five minutes'), {
    kind: 'timer',
    value: 300,
  })
  assert.deepEqual(action('set brightness to fifty percent'), {
    kind: 'brightness',
    value: 50,
  })
  assert.equal(action('change bulb color to red').value, 'red')
  for (const text of [
    'do not toggle bulb',
    'turn off after zero seconds',
    'turn off after ninety minutes',
    'brightness one hundred one percent',
    'he said clear text',
    'change color to unknown',
  ])
    assert.equal(action(text), null)
})

test('clear prompt can recover ambiguous trailing nouns but never clears immediately', () => {
  const d = device()
  d.say('alexa meeting at home')
  const words = tokens('clear attacks marks', 3)
  words[2].end = 4.2
  const check = tokens('clear the text box', 3)
  d.session.final(verifyPhrase(words, [], check, [['alexa']], true))
  assert.deepEqual(d.actions, ['prompt'])
  assert.equal(d.notes.value, 'Meeting at home.')
  d.session.final(tokens('confirm clear', 6))
  assert.equal(d.notes.value, '')
})

test('a contradictory sentence cannot be repaired into a control, and literal content stays text', () => {
  const words = tokens('type mile mark')
  const hints = tokens('type bulb off')
  const result = verifyPhrase(words, hints, hints, [['alexa']], true)
  assert.equal(result.map((w) => w.word).join(' '), 'type bulb off')
  assert.equal(
    blocked(tokens('turn off the light'), tokens('switch the light on')),
    true,
  )
  assert.equal(
    blocked(tokens('turn on the light'), tokens('turn off the light')),
    true,
  )
  assert.equal(
    blocked(tokens('do not turn on the light'), tokens('turn on the light')),
    true,
  )
})

import { recoverShort } from '../site/engine.js'
const wakeNames = [
  'alexa',
  'jarvis',
  'hey chitti',
  'nova',
  'friday',
  'siri',
  'computer',
  'my assistant',
]
for (const name of wakeNames) {
  for (const appliance of ['bulb', 'light', 'lights']) {
    for (const direction of ['on', 'off']) {
      for (const form of [
        'DEVICE POWER',
        'turn DEVICE POWER',
        'turn the DEVICE POWER',
        'switch the DEVICE POWER',
        'switch DEVICE POWER',
        'turn POWER the DEVICE',
        'switch POWER the DEVICE',
        'turn POWER DEVICE',
        'switch POWER DEVICE',
        'the DEVICE POWER',
      ]) {
        const cmd = form
          .replace('DEVICE', appliance)
          .replace('POWER', direction)
        for (const politeness of [cmd, 'please ' + cmd, cmd + ' please']) {
          for (const [delay, expected] of [
            [0, true],
            [9.99, true],
            [10, false],
            [10.01, false],
          ]) {
            test(name + ' / ' + politeness + ' after ' + delay + 's', () => {
              const d = device(name)
              d.say(name)
              const words = tokens(politeness, d.session.lastEnd + delay)
              d.session.final(words, { verifiedOnly: true })
              d.session.final(words, { verifiedOnly: true })
              assert.deepEqual(d.commands, expected ? [direction === 'on'] : [])
              assert.equal(d.notes.value, '')
            })
          }
          for (const prefix of ['type', 'write', 'dictate']) {
            test(name + ' / ' + prefix + ' ' + politeness, () => {
              const d = device(name)
              d.say(name + ' ' + prefix + ' ' + politeness)
              assert.equal(d.notes.value, politeness)
              assert.deepEqual(d.commands, [])
            })
          }
          for (const prefix of ['never', 'do not', 'someone said']) {
            test(name + ' / ' + prefix + ' ' + politeness, () => {
              const d = device(name)
              const w = tokens(name + ' ' + politeness)
              d.session.final(w, {
                blocked: blocked(w, tokens(prefix + ' ' + politeness)),
                verifiedOnly: true,
              })
              assert.deepEqual(d.commands, [])
              assert.equal(d.notes.value, '')
            })
          }
        }
      }
    }
  }
  for (const cmd of [
    'confirm clear',
    'delete last word',
    'delete last sentence',
    'undo',
    'redo',
    'replace one with two',
    'copy text',
    'read my text',
    'clear text',
    'new line',
    'toggle the bulb',
    'increase brightness',
  ]) {
    test(name + ' blocks contradictory ' + cmd, () => {
      const d = device(name)
      d.say(name + ' one two')
      d.say('clear the text box')
      d.say(cmd, { blocked: blocked(tokens(cmd), tokens('do not ' + cmd)) })
      d.say('confirm clear')
      assert.deepEqual(d.actions, ['prompt'])
      assert.equal(d.notes.value, 'One two.')
    })
    test(name + ' text only ' + cmd, () => {
      const d = device(name)
      d.say(name + ' ' + cmd, { literalOnly: true })
      assert.equal(d.notes.value, cmd)
      assert.deepEqual(d.actions, [])
    })
  }
}
for (const dir of ['on', 'off']) {
  test('short control ' + dir + ' requires corroboration', () => {
    const names = [['alexa']]
    const words = tokens('alexa mo ma')
    words.slice(1).forEach((w) => (w.conf = 0.55))
    const hints = tokens('alexa bulb'),
      short = tokens('bulb ' + dir, 0.3)
    assert.equal(
      recoverShort(words, hints, hints, short, names).at(-1).word,
      dir,
    )
    for (const other of [
      'alexa do not',
      'type bulb',
      'alexa bulb ' + (dir === 'on' ? 'off' : 'on'),
      'alexa bulb tomorrow',
      'alexa light',
    ])
      assert.equal(
        recoverShort(words, hints, tokens(other), short, names),
        words,
      )
    assert.equal(
      recoverShort(words, hints, hints, tokens('bulb ' + dir, 2), names),
      words,
    )
  })
}

test('wake pattern required even with an exact spoken prefix', () => {
  const d = device()
  d.say('alexa bulb on', { patternOnly: true })
  assert.deepEqual(d.commands, [])
  d.session.wake(2, 3)
  d.session.final(tokens('bulb on', 4), { patternOnly: true })
  d.session.final(tokens('alexa bulb off', 15), { patternOnly: true })
  assert.deepEqual(d.commands, [true])
})
test('overlapping clear confirmation never erases', () => {
  const d = device()
  d.say('alexa one two')
  d.say('clear text')
  d.session.final(tokens('confirm clear', d.session.lastEnd - 0.15))
  assert.equal(d.notes.value, 'One two.')
})
import { SpeechLevel } from '../site/acoustic.js'
test('clipping warning uses input before amplification', () => {
  const level = new SpeechLevel()
  assert.equal(level.process(new Float32Array(1600).fill(0.02)).clipping, false)
  assert.equal(level.process(new Float32Array(1600).fill(1)).clipping, true)
})

import { shortConsensus, actionConflict } from '../site/engine.js'
test('empty transcript needs three complete aligned commands', () => {
  const a = tokens('bulb on')
  assert.equal(shortConsensus(a, a, a), a)
  for (const other of [
    [],
    tokens('bulb off'),
    tokens('alexa bulb on'),
    tokens('bulb on', 1),
    tokens('type bulb on'),
  ])
    assert.equal(shortConsensus(a, a, other), null)
})
test('aligned question opening after a split wake', () => {
  const a = tokens('how are you')
  assert.deepEqual(reconcile(a.slice(1), a, 'alexa'), a)
  assert.deepEqual(
    reconcile(a.slice(1), tokens('how are you', 1), 'alexa'),
    a.slice(1),
  )
})
for (const a of [
  'undo',
  'redo',
  'delete last word',
  'confirm clear',
  'replace one with two',
  'new line',
  'read text',
  'clear text',
  'bulb on',
  'bulb off',
])
  for (const b of [
    'undo',
    'redo',
    'delete last word',
    'confirm clear',
    'replace one with two',
    'new line',
    'read text',
    'clear text',
    'bulb on',
    'bulb off',
  ])
    test('verify ' + a + ' vs ' + b, () => {
      assert.equal(
        actionConflict(tokens('alexa ' + a), tokens(b), [['alexa']]),
        a !== b,
      )
    })

// Signal-level cases exercise the local gate, without claiming ASR accuracy.
for (let seed = 1; seed <= 1000; seed++) {
  test('noise and silence gate ' + seed, () => {
    const level = new SpeechLevel()
    let n = seed
    const signal = Float32Array.from({ length: 1600 }, () => {
      n = (Math.imul(n, 1664525) + 1013904223) >>> 0
      return (n / 2147483648 - 1) * (0.00001 + (seed % 100) * 0.00012)
    })
    let info
    for (let i = 0; i < 32; i++) info = level.process(signal.slice())
    assert.equal(info.above, false)
    assert.equal(info.gain, 1)
    assert.equal(level.process(new Float32Array(1600)).speech, false)
  })
}

import { verifyNamedPhrase } from '../site/engine.js'
for (const name of ['raju', 'siri', 'alexa', 'nova', 'my assistant']) {
  test(name + ' keeps addressed questions and excludes bulb commands', () => {
    const d = device(name),
      opts = { includeName: true }
    d.say(name + ' bulb on', opts)
    d.say(name + ' bulb off', opts)
    assert.deepEqual(d.commands, [true, false])
    assert.equal(d.notes.value, '')
    d.say(name + ' what are you doing', opts)
    assert.equal(d.notes.value, name + ' what are you doing')
    d.say(name + ' bulb on', opts)
    assert.equal(d.notes.value, name + ' what are you doing')
    d.say('hello there', opts)
    assert.equal(d.notes.value, name + ' what are you doing Hello there.')
  })
  test(name + ' keeps a split prefix once', () => {
    const d = device(name),
      opts = { includeName: true }
    d.say(name, opts)
    d.say('what are you doing', opts)
    d.say('what are you doing', opts)
    assert.equal(
      d.notes.value,
      name + ' what are you doing What are you doing?',
    )
  })
}
test('short name recovery requires agreement and rejects conflicting commands', () => {
  const names = [['raju']],
    on = tokens('raju bulb on'),
    raw = tokens('roger male body')
  assert.deepEqual(verifyNamedPhrase(raw, on, on, on, names), on)
  for (const check of [
    [],
    tokens('raju bulb off'),
    tokens('siri bulb on'),
    tokens('raju bulb on', 1),
  ])
    assert.equal(verifyNamedPhrase(raw, on, check, on, names), null)
  for (const words of [
    'type bulb on',
    'raju bulb off',
    'raju not now',
    'raju delete text',
    'raju do not turn on the bulb',
  ])
    assert.equal(verifyNamedPhrase(tokens(words), on, on, on, names), null)
})
test('named transcript is silent before a wake or after timeout', () => {
  const d = device('Raju')
  const opts = { includeName: true, verifiedOnly: true }
  d.say('alexa bulb on', opts)
  d.say('what are you doing', opts)
  d.say('raju bulb on', opts)
  d.session.final(tokens('bulb off', d.session.lastEnd + 10), opts)
  d.session.final(tokens('hello', d.session.lastEnd + 1), opts)
  assert.deepEqual(d.commands, [true])
  assert.equal(d.notes.value, '')
})

test('a short name split into two weak tokens requires aligned content', () => {
  const question = tokens('raju what are you doing')
  const raw = [
    { word: 'broad', conf: 0.65, start: 0, end: 0.18 },
    { word: 'you', conf: 0.57, start: 0.18, end: 0.3 },
    ...question.slice(1),
  ]
  const names = [['raju']]
  assert.deepEqual(
    verifyNamedPhrase(raw, question, question, question, names),
    question,
  )
  assert.equal(
    verifyNamedPhrase(raw, question, question.slice(0, 3), question, names),
    null,
  )
  assert.equal(verifyNamedPhrase(raw, question, [], question, names), null)
})

test('combined name and command survive a weak device token across audio frames', () => {
  const name = [['raju']]
  const raw = [
    { word: 'broad', start: 0.36, end: 0.72, conf: 0.89 },
    { word: 'your', start: 0.72, end: 0.84, conf: 0.89 },
    { word: 'mailbox', start: 0.87, end: 1.65, conf: 0.89 },
  ]
  const narrow = [
    { word: 'raju', start: 0.416, end: 0.864, conf: 1 },
    { word: 'bulb', start: 0.864, end: 1.248, conf: 1 },
    { word: 'on', start: 1.248, end: 1.664, conf: 1 },
  ]
  const hints = narrow.slice(0, 2),
    check = [
      narrow[0],
      { ...narrow[1], conf: 0.49 },
      { word: 'you', start: 1.53, end: 1.68, conf: 0.25 },
    ]
  assert.equal(verifyNamedPhrase(raw, hints, check, narrow, name), narrow)
  assert.equal(
    verifyNamedPhrase(raw, hints, check.slice(0, 1), narrow, name),
    null,
  )
  assert.equal(
    verifyNamedPhrase(
      raw,
      hints,
      [...check, { ...narrow[2], word: 'off' }],
      narrow,
      name,
    ),
    null,
  )
})
test('two agreed directions survive an unknown device token on the other pass', () => {
  const off = tokens('raju bulb off')
  const partial = tokens('raju [unk] off')
  const raw = [
    tokens('roger')[0],
    { word: 'mailbox', start: 0.3, end: 0.9, conf: 1 },
  ]
  assert.equal(verifyNamedPhrase(raw, off, off, partial, [['raju']]), off)
  assert.equal(
    verifyNamedPhrase(raw, off, off, tokens('raju not off'), [['raju']]),
    null,
  )
})

const atConfidence = (text, conf, start = 0) =>
  tokens(text, start).map((w) => ({ ...w, conf }))
for (const conf of [0.499, 0.5, 0.501, 0.51, 0.75, 1]) {
  for (const dir of ['on', 'off']) {
    const accepted = conf >= 0.5
    const command = 'raju bulb ' + dir
    test('explicit and repaired ' + command + ' at ' + conf, () => {
      const named = atConfidence(command, conf)
      const d = device('Raju')
      d.session.final(named, { verifiedOnly: true })
      assert.deepEqual(d.commands, accepted ? [dir === 'on'] : [])
      const repaired = verifyNamedPhrase(
        tokens('roger male body'),
        named,
        named,
        named,
        [['raju']],
      )
      assert.equal(repaired, accepted ? named : null)
      const short = named.slice(1)
      assert.equal(shortConsensus(short, short, short), accepted ? short : null)
    })
    test('secondary polarity at ' + conf + ' for ' + command, () => {
      const primary = tokens(command)
      const other = tokens('raju bulb ' + (dir === 'on' ? 'off' : 'on'))
      other[2].conf = conf
      assert.equal(blocked(primary, other), accepted)
      assert.equal(actionConflict(primary, other, [['raju']]), accepted)
      assert.equal(
        blocked(primary, atConfidence('do not ' + command, conf)),
        true,
      )
    })
    test('aligned short ' + dir + ' at ' + conf, () => {
      const words = tokens('alexa mo ma')
      words.slice(1).forEach((w) => (w.conf = 0.7))
      const h = atConfidence('alexa bulb', conf)
      const result = recoverShort(
        words,
        h,
        h,
        atConfidence('bulb ' + dir, conf, 0.3),
        [['alexa']],
      )
      assert.equal(result.at(-1).word, accepted ? dir : 'ma')
    })
  }
  test('Raju dictation at ' + conf, () => {
    const d = device('Raju')
    const note = 'raju what are you doing'
    const words = atConfidence(note, conf)
    words[0].conf = 1
    d.session.final(words, { verifiedOnly: true, includeName: true })
    assert.equal(d.notes.value, conf >= 0.5 ? note : '')
  })
}

test('a 120ms boundary shift on a weak initial sound retains three aligned wake votes', () => {
  const seq = (text, times, scores) =>
    text
      .split(' ')
      .map((word, i) => ({
        word,
        start: times[i],
        end: times[i + 1],
        conf: scores[i],
      }))
  const raw = seq(
    'broad male body',
    [0.24, 0.57, 1.02, 1.5],
    [0.429, 0.804, 0.804],
  )
  const hints = seq('raju bulb', [0.258, 0.7, 1.24], [1, 1])
  const check = seq('raju bulb you', [0.24, 0.69, 1.08, 1.5], [1, 1, 0.4])
  const narrow = seq(
    'raju bulb on',
    [0.256, 0.704, 1.088, 1.504],
    [1, 0.828, 0.828],
  )
  const verify = () => verifyNamedPhrase(raw, hints, check, narrow, [['raju']])
  assert.equal(verify(), narrow)
  raw[0].conf = 0.95
  assert.equal(verify(), null)
  raw[0].conf = 0.429
  narrow[2].conf = 0.499
  assert.equal(verify(), null)
})
