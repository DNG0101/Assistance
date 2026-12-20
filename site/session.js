import { config } from './config.js'

export const normalize = (text = '') =>
  String(text ?? '')
    .toLowerCase()
    .replace(/[^a-z' ]/g, ' ')
    .trim()
    .replace(/ +/g, ' ')
export function cleanName(value) {
  const name = value.trim().replace(/\s+/g, ' ')
  return /^[a-z]{2,}( [a-z]+){0,2}$/i.test(name) && name.length <= 32
    ? name.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase())
    : ''
}

export function intent(text) {
  const phrase = normalize(text).replace(/^please | please$/g, '')
  const match =
    /^(?:(?:(?:switch|turn) )?(?:the )?(?:bulb|lights?) (on|off)|(?:switch|turn) (on|off) (?:the )?(?:bulb|lights?))$/.exec(
      phrase,
    )
  return match ? (match[1] || match[2]) === 'on' : null
}

export function sentence(text) {
  const words = text
    .replace(/\bi\b/g, 'I')
    .replace(/\bhyderabad\b/g, 'Hyderabad')
  const question =
    /^(what|why|when|which|how|who|where|can|could|is|are|do|does|did|would|will)\b/i.test(
      words,
    )
  return words[0].toUpperCase() + words.slice(1) + (question ? '?' : '.')
}

// Normalized edit similarity is a heuristic, not a calibrated audio probability.
export function similarity(a, b) {
  if (!a || !b) return 0
  let row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++)
      next[j] = Math.min(next[j - 1] + 1, row[j] + 1,
        row[j - 1] + Number(a[i - 1] !== b[j - 1]))
    row = next
  }
  return 1 - row[b.length] / Math.max(a.length, b.length)
}
// Match complete words, not arbitrary substrings. Very short names and
// common prefixes of longer words are unsafe for fuzzy activation.
export function nearWake(heard, target) {
  if (!heard || !target) return false
  if (heard === target) return true
  if (target.length < 4 || heard.length < 3 ||
      heard.slice(0, 2) !== target.slice(0, 2) ||
      heard.startsWith(target) ||
      Math.abs(heard.length - target.length) > Math.ceil(target.length / 2))
    return false
  return similarity(heard, target) >= config.wakeSimilarity
}
const score = (words) =>
  words.reduce((sum, w) => sum + w.conf, 0) / words.length
// Prefer an exact multiword name or alias over any fuzzy single-word
// match. Recognize split dictionary tokens (e.g. "a lexa") without
// accepting arbitrary words merely because they contain the name.
export function wakePrefix(words, names) {
  if (!words?.length) return 0
  const offsets = words[0].word === 'hey' ? [1, 0] : [0]
  let exact = 0, fuzzy = 0
  for (const name of names) {
    for (const offset of offsets) {
      const part = words.slice(offset, offset + name.length)
      if (part.length === name.length && score(part) >= config.wakeConfidence) {
        if (name.every((w, i) => part[i].word === w))
          exact = Math.max(exact, offset + part.length)
        else if (name.every((w, i) => nearWake(part[i].word, w)))
          fuzzy = Math.max(fuzzy, offset + part.length)
      }
      if (name.length === 1 && name[0].length >= 5) {
        for (const length of [2, 3]) {
          const split = words.slice(offset, offset + length)
          if (split.length === length &&
              split.map(w => w.word).join('') === name[0] &&
              score(split) >= config.wakeConfidence &&
              split.every((w, i) => !i || w.start - split[i-1].end <= 0.35))
            exact = Math.max(exact, offset + length)
        }
      }
    }
  }
  return exact || fuzzy
}
// All times are monotonic seconds on the captured PCM timeline.
// Preserve the last deadline even after the UI has timed out. A late
// decoder result is eligible only if its first word really began in time.
export class Session {
  constructor(name, emit, alias = '') {
    this.names = [normalize(name), normalize(alias)]
      .filter(Boolean)
      .map((n) => n.split(' '))
    this.emit = emit
    this.deadline = -Infinity
    this.lastEnd = -Infinity
    this.state = 'UNINITIALIZED'
    this.set('STANDBY')
  }
  set(state, data) {
    if (this.state !== state || data !== undefined)
      this.emit((this.state = state), data)
  }
  remaining(now) {
    return Math.max(0, this.deadline - now)
  }
  tick(now) {
    if (!this.remaining(now)) this.set('STANDBY')
  }
  wake(start, end) {
    if (start <= this.lastEnd) return
    this.lastEnd = end
    this.deadline = end + config.silenceSeconds
    this.set('WAKE_WORD_DETECTED')
    this.set('ACTIVE_LISTENING')
  }
  final(words, options = {}) {
    if (!words?.length) return
    // A delayed decoder must not merge speech across a real ten-second pause.
    const gap = words.findIndex((w, i) => i > 0 && w.start - words[i-1].end >= config.silenceSeconds)
    if (gap > 0) {
      this.final(words.slice(0, gap), options)
      return this.final(words.slice(gap), options)
    }
    const end = words.at(-1).end
    if (end <= this.lastEnd) return
    this.lastEnd = end
    const start = words[0].start
    const count = wakePrefix(words, this.names)
    if (!count && start >= this.deadline) return 'Waiting for wake word'
    if (count) {
      this.set('WAKE_WORD_DETECTED')
      this.deadline = words[count - 1].end + config.silenceSeconds
      this.set('ACTIVE_LISTENING')
    }
    const body = words.slice(count)
    if (!body.length) return 'Name recognized'

    const text = body.map((w) => w.word).join(' ')
    let power = intent(text)
    if (power !== null && options.blocked) return 'Conflicting command ignored'
    if (power === null && !options.blocked && body.length <= 2)
      power = options.trained?.(body) ?? null
    if (power === null && options.uncertain && body.length <= 2)
      return 'Repeat the command'
    if (
      power !== null &&
      intent(text) !== null &&
      score(body) < config.commandConfidence
    )
      return 'Low command confidence'
    if (power === null && score(body) < config.dictationConfidence)
      return 'Low dictation confidence'
    this.deadline = end + config.silenceSeconds
    if (power === null) this.set('TRANSCRIBING', sentence(text))
    else {
      this.set('COMMAND_PROCESSING')
      this.set('COMMAND_EXECUTED', power)
    }
    this.set('SILENCE_MONITORING')
    return power === null ? 'Added to notes' : power ? 'Bulb on' : 'Bulb off'
  }
}
