import { normalize, intent, wakePrefix } from './session.js'
import { action } from './actions.js'
import { config } from './config.js'
import { blocked } from './engine.js'

const phrase = (words) => words.map((w) => w.word).join(' ')
const literal = /^(type|write|dictate|replace)\b/
const device = /\b(bulb|lights?)\b/
const textCommand =
  /\b(clear|undo|delete|replace|dictate|type|write|redo|confirm)\b/

// Keep only the last 26 seconds of 16 kHz mono audio in volatile memory.
export class AudioWindow {
  constructor() {
    this.clear()
  }
  clear() {
    this.buffer = []
  }
  add(frame, data) {
    this.buffer.push({ frame, data: data.slice() })
    if (this.buffer.length > 260) this.buffer.shift()
  }
  read(start, end) {
    const first = Math.max(1, Math.floor(start * 10) - 1)
    const last = Math.min(
      this.buffer.at(-1)?.frame ?? 0,
      Math.ceil(end * 10) + 3,
    )
    const packets = this.buffer.filter(
      (x) => x.frame >= first && x.frame <= last,
    )
    if (
      !packets.length ||
      packets[0].frame > Math.floor(start * 10) + 1 ||
      packets.at(-1).frame < Math.floor(end * 10) ||
      packets.at(-1).frame - packets[0].frame + 1 !== packets.length
    )
      return null
    const audio = new Float32Array(packets.length * 1600)
    packets.forEach((x, i) => audio.set(x.data, i * 1600))
    return audio
  }
}

// Streaming recognition owns activation, timestamps and explicit actions.
// Whisper can supply text but cannot turn a sentence into an editing action.
export function needsReview(words, names, active) {
  const n = wakePrefix(words, names, true)
  const text = phrase(words.slice(n))
  return !!(
    (n || active) &&
    text &&
    !literal.test(text) &&
    !action(text) &&
    intent(text) === null
  )
}
export function review(words, names, hints, check, reply) {
  if (!reply || !(reply.confidence >= config.dictationConfidence)) return {}
  const n = wakePrefix(words, names, true)
  const body = words.slice(n),
    raw = phrase(body)
  if (!raw || action(raw) || literal.test(raw) || intent(raw) !== null)
    return {}
  const parts = normalize(reply.text).split(' ').filter(Boolean)
  if (
    !parts.length ||
    parts.length > body.length * 2 + 2 ||
    parts.length * 2 < body.length
  )
    return {}
  const prefix = names.find((name) => name.every((w, i) => parts[i] === w))
  if (prefix) parts.splice(0, prefix.length)
  // Normalize a misheard first word only if the assistant already woke
  // and the following content anchors the same phrase.
  else if (
    n &&
    parts.length === body.length + 1 &&
    parts[0][0] === names[0][0][0] &&
    parts.slice(1).some((w, i) => w === body[i]?.word)
  )
    parts.shift()
  else if (n && parts.length > body.length && parts[0] !== body[0].word)
    return {}
  const text = parts.join(' ')
  if (!text || action(text) || textCommand.test(text) || textCommand.test(raw))
    return {}
  const power = intent(text)
  if (power !== null) {
    // A second engine may confirm a command only with aligned, complete
    // device and direction evidence from the original recognizers.
    if (
      body.length > 5 ||
      [words, hints, check].some(
        (seq) =>
          blocked(
            seq,
            parts.map((word) => ({ word, conf: reply.confidence })),
          ) || textCommand.test(phrase(seq)),
      )
    )
      return {}
    for (const seq of [hints, check]) {
      const candidate = seq.slice(wakePrefix(seq, names, true))
      if (
        intent(phrase(candidate)) === power &&
        candidate.every((w) => w.conf >= config.commandConfidence) &&
        Math.abs(candidate[0].start - body[0].start) < 0.2 &&
        Math.abs(candidate.at(-1).end - body.at(-1).end) < 0.22 &&
        body.some((w) =>
          candidate.some(
            (v) => v.word === w.word && /^(bulb|lights?|on|off)$/.test(w.word),
          ),
        )
      )
        return { words: [...words.slice(0, n), ...candidate] }
    }
    return {}
  }
  if (
    device.test(text) ||
    device.test(raw) ||
    parts.length < 2 ||
    /\b(\w+)( \1){2,}\b/.test(text)
  )
    return {}
  const common = body.filter((w) => parts.includes(w.word)).length
  if (common < Math.ceil(Math.min(parts.length, body.length) * 0.3)) return {}
  if (
    body.some(
      (w) =>
        /^(no|not|never|don't|dont)$/.test(w.word) && !parts.includes(w.word),
    )
  )
    return {}
  return { dictation: text }
}

export function openWhisper(run, notice) {
  return new Promise((resolve) => {
    let worker,
      timer,
      pending,
      serial = 0,
      closed = false
    const close = (failed = false) => {
      if (closed) return
      closed = true
      clearTimeout(timer)
      worker?.terminate()
      run.window?.clear()
      run.reviewAudio = null
      pending?.(null)
      pending = null
      if (failed) notice('Whisper unavailable. Standard recognition is active.')
      resolve()
    }
    run.abort.signal.addEventListener('abort', () => close(), { once: true })
    try {
      worker = new Worker('./whisper-worker.js', { type: 'module' })
      const timeout = (ms) => {
        clearTimeout(timer)
        timer = setTimeout(() => close(true), ms)
      }
      worker.onerror = worker.onmessageerror = () => close(true)
      worker.onmessage = ({ data }) => {
        if (closed) return
        if (data.type === 'error') return close(true)
        if (data.type === 'ready') {
          clearTimeout(timer)
          run.window = new AudioWindow()
          run.reviewAudio = (audio) =>
            new Promise((done) => {
              pending = done
              timeout(20000)
              worker.postMessage(
                { type: 'audio', id: ++serial, pcm: audio, review: true },
                [audio.buffer],
              )
            })
          notice('Whisper ready · Local dictation and voice controls')
          resolve()
        } else if (data.id === serial && pending) {
          clearTimeout(timer)
          pending(data)
          pending = null
        }
      }
      timeout(90000)
      worker.postMessage({ type: 'init' })
    } catch {
      close(true)
    }
  })
}

// Preserve capture order when a slow transcript precedes another command.
export function orderedFinals(run, accept, progress) {
  const queue = []
  let busy = false
  async function drain() {
    if (busy) return
    busy = true
    try {
      while (queue.length && !run.abort.signal.aborted) {
        const { args, session } = queue.shift()
        const [words] = args
        const stale = () =>
          run.abort.signal.aborted ||
          run.session !== session ||
          run.reading ||
          run.muted ||
          words[0].start < run.cutoff
        if (stale()) continue
        let result = null
        if (
          run.reviewAudio &&
          !run.training &&
          !run.learning &&
          queue.length < 2 &&
          needsReview(words, session.names, session.remaining(words[0].start))
        ) {
          const audio = run.window.read(words[0].start, words.at(-1).end)
          if (audio) {
            progress(true)
            try {
              result = await run.reviewAudio(audio)
            } finally {
              progress(false)
            }
          }
        }
        if (!stale()) accept(...args, result)
      }
    } finally {
      busy = false
    }
  }
  run.abort.signal.addEventListener('abort', () => (queue.length = 0), {
    once: true,
  })
  return (...args) => {
    if (!run.reviewAudio && !busy) return accept(...args)
    queue.push({ args, session: run.session })
    if (queue.length > 8) queue.shift()
    drain()
  }
}

import { classify, distance } from './acoustic.js'
// Three negative examples keep ordinary named questions out of the
// two lighting classes. Never act on a contradiction or literal request.
export function personalCommand(profile, sample, passes, alternative = '') {
  const power = classify(profile, sample)
  if (power === null) return null
  const cost = (refs) =>
    refs.map((r) => distance(r, sample)).sort((a, b) => a - b)[1]
  const best = cost(power ? profile.on : profile.off)
  if (best > 0.27 || cost(profile.other) < best + 0.06) return null
  const all = passes.map(phrase).concat(normalize(alternative))
  const opposite = power ? /\boff\b/ : /\bon\b/
  if (
    all.some(
      (s) =>
        opposite.test(s) ||
        textCommand.test(s) ||
        action(s) ||
        /\b(do|not|no|dont|don't|never|stop|cancel|why|what|how|said|say|if|without)\b/.test(
          s,
        ),
    )
  )
    return null
  if (
    !passes.some((seq) =>
      seq.some(
        (w) =>
          w.conf >= config.commandConfidence &&
          /^(bulb|lights?|on|off)$/.test(w.word),
      ),
    )
  )
    return null
  return power
}
