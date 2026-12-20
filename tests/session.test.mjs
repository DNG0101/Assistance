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
