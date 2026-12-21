// Only complete utterances can invoke an action. Text after "type" never
// re-enters this parser, even when it contains another command.
const aliases = {
  'clear in the text box': 'clear',
  'clear text': 'clear',
  'clear the text': 'clear',
  'clear text box': 'clear',
  'clear the text box': 'clear',
  'clear transcript': 'clear',
  'confirm clear': 'confirm',
  'confirm delete': 'confirm',
  'cancel clear': 'cancel',
  cancel: 'cancel',
  undo: 'undo',
  'undo last sentence': 'undo',
  redo: 'redo',
  'new line': 'line',
  'new paragraph': 'paragraph',
  'delete last word': 'word',
  'delete the last word': 'word',
  'delete last sentence': 'sentence',
  'delete the last sentence': 'sentence',
  'select all': 'select',
  'copy text': 'copy',
  'copy the text': 'copy',
  'read my text': 'read',
  'read text': 'read',
  'read the text': 'read',
  'capital letters': 'upper',
  'small letters': 'lower',
  'normal case': 'normal',
  'start dictation': 'dictate',
  'stop dictation': 'commands',
  'stop listening': 'sleep',
  'disable microphone': 'mute',
  'turn off the microphone': 'mute',
  'toggle the bulb': 'toggle',
  'toggle bulb': 'toggle',
  'toggle light': 'toggle',
  'what is the bulb status': 'status',
  'bulb status': 'status',
  'increase brightness': 'brighter',
  'decrease brightness': 'dimmer',
  'cancel timer': 'cancelTimer',
  'cancel the timer': 'cancelTimer',
}
export const marks = {
  'full stop': '.',
  period: '.',
  comma: ',',
  'question mark': '?',
  'exclamation mark': '!',
  'exclamation point': '!',
  colon: ':',
  semicolon: ';',
}
const units =
  'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(
    ' ',
  )
const tens =
  'zero ten twenty thirty forty fifty sixty seventy eighty ninety'.split(' ')
function number(text) {
  if (/^\d{1,3}$/.test(text)) return Number(text)
  if (text === 'one hundred') return 100
  if (units.includes(text)) return units.indexOf(text)
  const [a, b, c] = text.split(' ')
  if (
    c ||
    tens.indexOf(a) < 2 ||
    (b && (units.indexOf(b) < 1 || units.indexOf(b) > 9))
  )
    return NaN
  return tens.indexOf(a) * 10 + (b ? units.indexOf(b) : 0)
}
export const colors = {
  red: '#ff5148',
  orange: '#ff942f',
  yellow: '#ffdf75',
  blue: '#478bff',
  green: '#38dc91',
  pink: '#ff7eb6',
  purple: '#ba7bff',
  white: '#ffffff',
  gold: '#ffdf75',
}
export function action(text) {
  const t = text.replace(/^please | please$/g, '')
  if (Object.hasOwn(aliases, t)) return { kind: aliases[t] }
  if (Object.hasOwn(marks, t)) return { kind: 'mark', value: marks[t] }
  let m = /^replace (.+?) with (.+)$/.exec(t)
  if (m) return { kind: 'replace', from: m[1], value: m[2] }
  m = /^(?:set |change )?(?:the )?(?:bulb |light )?colou?r (?:to )?(\w+)$/.exec(
    t,
  )
  if (m && Object.hasOwn(colors, m[1])) return { kind: 'color', value: m[1] }
  m =
    /^(?:set )?(?:the )?brightness (?:to )?(.+?)(?: percent| per cent)?$/.exec(
      t,
    )
  if (m && number(m[1]) <= 100)
    return { kind: 'brightness', value: number(m[1]) }
  m =
    /^turn off(?: (?:the )?(?:bulb|light))? (?:in|after) (.+) (seconds?|minutes?)$/.exec(
      t,
    )
  if (m) {
    const seconds = number(m[1]) * (m[2].startsWith('minute') ? 60 : 1)
    if (seconds >= 1 && seconds <= 3600)
      return { kind: 'timer', value: seconds }
  }
  return null
}

export class Notes {
  constructor() {
    this.undo = []
    this.redo = []
    this.mode = 'normal'
    this.value = ''
  }
  change(next) {
    if (next === this.value) return false
    this.undo.push(this.value)
    if (this.undo.length > 40) this.undo.shift()
    this.redo.length = 0
    this.value = next
    return true
  }
  append(text) {
    if (this.mode === 'upper') text = text.toUpperCase()
    if (this.mode === 'lower') text = text.toLowerCase()
    this.change(
      this.value + (this.value && !/\s$/.test(this.value) ? ' ' : '') + text,
    )
  }
  edit({ kind, from, value }) {
    const old = this.value
    if (kind === 'undo' || kind === 'redo') {
      const stack = this[kind]
      if (!stack.length) return 'Nothing to ' + kind
      this[kind === 'undo' ? 'redo' : 'undo'].push(old)
      this.value = stack.pop()
    } else if (['upper', 'lower', 'normal'].includes(kind)) {
      this.mode = kind
      return {
        upper: 'Uppercase on',
        lower: 'Lowercase on',
        normal: 'Normal case',
      }[kind]
    } else if (kind === 'line' || kind === 'paragraph')
      this.change(old + (kind === 'line' ? '\n' : '\n\n'))
    else if (kind === 'mark')
      this.change(old.trimEnd().replace(/[.!?,:;]$/, '') + value)
    else if (kind === 'word')
      this.change(old.trimEnd().replace(/\S+$/, '').trimEnd())
    else if (kind === 'sentence')
      this.change(
        old
          .trimEnd()
          .replace(/[^.!?\n]+[.!?]*$/, '')
          .trimEnd(),
      )
    else if (kind === 'clear') this.change('')
    else if (kind === 'replace') {
      // Speech grammar restricts tokens to letters and apostrophes.
      if (!/^[a-z' ]+$/i.test(from)) return 'Invalid phrase'
      const re = new RegExp('\\b' + from + '\\b', 'i')
      if (!re.test(old)) return 'Phrase not found'
      this.change(old.replace(re, () => value))
    }
    return old === this.value ? 'No change' : 'Transcript updated'
  }
}

export const commandPhrases = [
  ...Object.keys(aliases),
  ...Object.keys(marks),
  'bulb on',
  'bulb off',
  'turn on the light',
  'turn off the light',
  'light on',
  'light off',
  'do not',
  'never',
  'type',
  'type bulb on',
  'type bulb off',
  'type clear text box',
  'type turn on the light',
  'type turn off the light',
  'write',
  'replace',
  'with',
  'please',
  'how are you',
  'i am going to hyderabad',
  'i am going to mumbai',
  'i am going to delhi',
  'i am going to chennai',
  'i am going to bangalore',
  'set brightness to fifty percent',
  'turn off after five minutes',
  ...Object.keys(colors).map((c) => 'change bulb color to ' + c),
]
