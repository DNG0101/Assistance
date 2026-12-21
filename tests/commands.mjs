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
