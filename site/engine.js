import { SpeechLevel, PhraseDetector } from './acoustic.js'
import { normalize, intent, nearWake, wakePrefix } from './session.js'

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function download(signal, accent) {
  const [file, expected] =
    accent === 'india'
      ? ['india.tar.gz', 'INDIA_HASH']
      : ['english.tar.gz', 'MODEL_HASH']
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await fetch(file + (attempt ? '?repair' : ''), {
        signal,
      })
      if (!r.ok) throw Error()
      const bytes = await r.arrayBuffer()
      const digest = await crypto.subtle.digest('SHA-256', bytes)
      if (
        Array.from(new Uint8Array(digest), (b) =>
          b.toString(16).padStart(2, '0'),
        ).join('') !== expected
      )
        throw Error()
      return new Blob([bytes])
    } catch (error) {
      if (signal.aborted || attempt === 2) throw error
      await delay(500 * 2 ** attempt)
    }
  }
}
let library
function loadScript() {
  if (!library)
    library = new Promise((resolve, reject) => {
      const script = document.createElement('script')
      script.integrity = 'sha256-ENGINE_HASH'
      script.src = 'vosk.js'
      script.onload = resolve
      script.onerror = () => {
        library = null
        script.remove()
        reject(Error())
      }
      document.head.append(script)
    })
  return library
}

export async function load(run, fail) {
  const signal = run.abort.signal
  if (navigator.serviceWorker && !navigator.serviceWorker.controller)
    await Promise.race([navigator.serviceWorker.ready, delay(3500)])
  const [archive] = await Promise.all([
    download(signal, run.accent),
    loadScript(),
    run.ctx.audioWorklet.addModule('capture.js'),
  ])
  signal.throwIfAborted()
  const url = URL.createObjectURL(archive)
  try {
    const model = (run.model = new Vosk.Model(url, -1))
    await new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(Error()), { once: true })
      model.worker.onerror = fail
      model.on('error', fail)
      model.on('load', (m) => (m.result ? resolve() : reject(Error())))
    })
  } finally {
    URL.revokeObjectURL(url)
  }
}

export function connect(run, onFrame, onFinal, onPartial, fail) {
  const { ctx, stream, model } = run
  const source = ctx.createMediaStreamSource(stream)
  const high = ctx.createBiquadFilter()
  high.type = 'highpass'
  high.frequency.value = 95
  const low = ctx.createBiquadFilter()
  low.type = 'lowpass'
  low.frequency.value = 7400
  const capture = (run.capture = new AudioWorkletNode(ctx, 'capture', {
    channelCount: 1,
    channelCountMode: 'explicit',
  }))
  source.connect(high).connect(low).connect(capture).connect(ctx.destination)
  const rate = 16000
  const full = new model.KaldiRecognizer(rate)
  const commands = new model.KaldiRecognizer(
    rate,
    JSON.stringify(grammar(run.name, run.alias)),
  )
  const detector = new PhraseDetector()
  run.resetDetector = () => detector.reset()
  const wakeNames = [normalize(run.name), normalize(run.alias)].filter(Boolean).map(n => n.split(' '))
  const pending = []
  const ratio = run.pitch ? 1600 / 1455 : 1
  let grammarFrames = 0
  const level = new SpeechLevel()
  let frames = 0,
    processed = 0,
    hints = [],
    sent = 0,
    tail = 0
  // Skip long quiet stretches without shortening the silence deadline.
  // Each discontinuity maps compressed decoder time back to captured time.
  const segments = [{ at: 0, offset: 0 }],
    pre = []
  const clock = (t) => {
    const segment = segments.findLast((s) => s.at <= t)
    return t + (segment?.offset || 0)
  }
  const timed = (words) =>
    words.map((w) => ({
      ...w,
      start: clock(w.start),
      end: clock(w.end - 0.000001) + 0.000001,
    }))
  function send(packet) {
    if (sent - processed > 900)
      return fail(
        'This device cannot keep up with speech. Close other tabs and retry.',
      )
    const offset = (packet.index - sent) / 10
    if (offset !== segments.at(-1).offset)
      segments.push({ at: sent / 10, offset })
    sent++
    // Optional pitch compensation is confined to the grammar path.
    const input =
      ratio === 1
        ? packet.data
        : Float32Array.from({ length: 1455 }, (_, i) => {
            const x = i * ratio,
              k = Math.floor(x)
            return (
              packet.data[k] + (packet.data[k + 1] - packet.data[k]) * (x - k)
            )
          })
    commands.acceptWaveformFloat(input, rate)
    full.acceptWaveformFloat(packet.data, rate)
  }
  for (const r of [commands, full]) {
    r.setWords(true)
    r.on('error', fail)
  }

  // Join by captured speech times, not callback order. Neither recognizer
  // is guaranteed to finalize first or to use identical phrase boundaries.
  function drain() {
    while (pending.length) {
      const words = pending[0]
      const end = words.at(-1).end
      if (
        Math.max(grammarFrames, processed - 5) / 10 < end + 1.35 &&
        (hints.at(-1)?.end ?? -1) < end - 0.08
      )
        return
      pending.shift()
      const nearby = hints.filter(
        (w) => w.end > words[0].start - 1.5 && w.start < end + 0.1,
      )
      hints = hints.filter((w) => w.start >= end + 0.1)
      const original = timed(words)
      const paired = timed(nearby)
      const restored = recoverWake(original, paired, wakeNames)
      onFinal(restored, paired.filter(w => w.end > restored[0].start - 0.1))
      while (segments.length > 1 && segments[1].at <= end) segments.shift()
    }
  }
  commands.on('partialresult', () => {
    grammarFrames++
    drain()
  })
  commands.on('result', (e) => {
    grammarFrames++
    for (const w of e.result.result || [])
      hints.push({ ...w, start: w.start * ratio, end: w.end * ratio })
    hints = hints.slice(-64)
    drain()
  })
  full.on('partialresult', (e) => {
    processed++
    onPartial(e.result.partial, clock(processed / 10))
    drain()
  })
  full.on('result', (e) => {
    processed++
    if (e.result.result?.length) pending.push(e.result.result)
    drain()
  })
  capture.port.onmessage = ({ data }) => {
    if (run.abort.signal.aborted) return
    frames++
    // Worklet packets are 100 ms at the actual hardware/context rate.
    // All recognition, voicing and enrollment use a consistent 16 kHz.
    if (data.length !== 1600) {
      const input = data
      data = Float32Array.from({ length: 1600 }, (_, i) => {
        const x = i * input.length / 1600
        const k = Math.floor(x)
        return input[k] + (input[Math.min(k + 1, input.length - 1)] - input[k]) * (x - k)
      })
    }
    const { rms, floor, speech, above, gain } = level.process(data)
    if (run.learning || run.profile?.length || run.controls) {
      const phrase = detector.add(data, frames / 10, above, speech)
      if (phrase && phrase.start >= run.cutoff) run.onPhrase(phrase)
    } else detector.reset()
    onFrame(frames / 10, Math.min(1, Math.sqrt(rms) * 2.8), {
      rms,
      floor,
      speech,
      gain,
      lag: Math.max(0, sent - processed) / 10,
    })
    // Enrollment needs the local acoustic detector only. Finish flushing
    // earlier speech with silence so it cannot merge into later dictation.
    if (run.learning) {
      pre.length = 0
      if (tail > 0) {
        tail--
        send({ index: frames - 1, data: new Float32Array(data.length) })
      }
      return
    }
    pre.push({ index: frames - 1, data })
    if (pre.length > 8) pre.shift()
    if (above) tail = 30
    if (tail > 0) {
      tail--
      while (pre.length && !run.abort.signal.aborted) send(pre.shift())
    }
    // Silence with no recognized tokens may never yield a nonempty final.
    while (segments.length > 2 && segments[1].at < processed / 10 - 180)
      segments.shift()
  }
  capture.onprocessorerror = fail
}

export function grammar(name, alias = '') {
  const wake = normalize(name)
  const names = [wake, normalize(alias)].filter(Boolean)
  return [
    ...new Set(
      [
        ...names.flatMap((n) => [
          n, 'hey ' + n, n + ' bulb on', n + ' bulb off',
          n + ' turn on the light', n + ' turn off the light',
          'hey ' + n + ' bulb on', 'hey ' + n + ' bulb off',
        ]),
        'bulb on',
        'bulb off',
        'light on',
        'light off',
        'lights on',
        'lights off',
        'turn on the light',
        'turn off the light',
        'switch on the bulb',
        'switch off the bulb',
        wake + ' how are you',
        'do not',
        'never',
        '[unk]',
      ].filter(Boolean),
    ),
  ]
}

const phrase = (words) => words.map((w) => w.word).join(' ')
const negative =
  /\b(no|not|never|don't|dont|stop|cancel|forgot|if|why|say|said|someone|without|don't)\b/
export function blocked(words, hints) {
  const text = phrase(words),
    candidate = phrase(hints)
  if (negative.test(text) || negative.test(candidate)) return true
  return (
    (/\bon$/.test(text) && /\boff$/.test(candidate)) ||
    (/\boff$/.test(text) && /\bon$/.test(candidate))
  )
}
export function reconcile(words, hints, name = '', alias = '') {
  const supported = words.map((w) => {
    const peer = hints.find(
      (h) => h.word === w.word && h.start < w.end && h.end > w.start,
    )
    return peer
      ? { ...w, conf: Math.max(w.conf, (w.conf + 2 * peer.conf) / 3) }
      : w
  })
  if (!hints.length || !words.length) return supported
  const prefixes = [normalize(name), normalize(alias)]
    .filter(Boolean)
    .map((n) => n.split(' '))
  const offset = words[0].word === 'hey' ? 1 : 0
  for (const prefix of prefixes) {
    if (
      prefix.length === 1 &&
      hints[offset]?.word === prefix[0] &&
      hints[offset].conf >= 0.8 &&
      nearWake(words[offset]?.word, prefix[0]) &&
      Math.abs(words[offset].end - hints[offset].end) < 0.14
    ) {
      supported[offset] = {
        ...words[offset],
        word: prefix[0],
        conf: hints[offset].conf,
      }
    }
  }
  const turnVariant = /^(third|term|turned|torn|tern)$/
  // A single wake name may be decoded as "Alex the". Only merge
  // an aligned filler when the direction and appliance also agree.
  const wake = hints[offset]
  if (wake && wake.conf >= 0.9 && prefixes.some(p => p.length === 1 && p[0] === wake.word) &&
      nearWake(supported[offset]?.word, wake.word) &&
      /^(a|the|uh)$/.test(supported[offset + 1]?.word) &&
      Math.abs(supported[offset + 1].end - wake.end) < 0.12 &&
      Math.abs(supported[offset].start - wake.start) < 0.14 &&
      intent(phrase(hints.slice(offset + 1))) !== null &&
      (phrase(supported.slice(offset + 2)) === phrase(hints.slice(offset + 1)) ||
        (hints[offset + 1].word === 'turn' && turnVariant.test(supported[offset + 2]?.word) &&
          phrase(supported.slice(offset + 3)) === phrase(hints.slice(offset + 2)))))
    supported.splice(offset, 2, wake)
  const n = wakePrefix(supported, prefixes)
  const body = supported.slice(n)
  const hintBody = hints.filter(
    (w) => !n || w.start >= supported[n - 1].end - 0.09,
  )
  if (!body.length || !hintBody.length) return supported
  const text = phrase(body),
    candidate = phrase(hintBody)
  const aligned =
    Math.abs(body[0].start - hintBody[0].start) < 0.19 &&
    Math.abs(body.at(-1).end - hintBody.at(-1).end) < 0.24
  if (negative.test(text) || negative.test(candidate)) return supported
  if (!aligned) return supported
  if (intent(text) !== null) return supported
  if (hintBody.some((h) => h.conf < 0.78)) return supported
  // Repair only a misheard verb. Preserve the spoken direction and noun.
  if (intent(candidate) !== null && body.length >= 3 && body.length === hintBody.length &&
      hintBody[0].word === 'turn' && turnVariant.test(body[0].word) &&
      body.every((w,i) => (!i || w.word === hintBody[i].word) &&
        Math.abs(w.end - hintBody[i].end) <= 0.16 && hintBody[i].conf >= 0.9))
    return [...supported.slice(0,n), ...hintBody]
  // Recover a complete, closely aligned short command. Never infer
  // polarity from a bare noun or change a spoken on into off.
  if (intent(candidate) !== null && hintBody.length === 2 && body.length <= 2) {
    if (
      body.some(
        (w) => ['on', 'off'].includes(w.word) && w.word !== hintBody[1].word,
      )
    )
      return supported
    if (body.length === 1) {
      // The open decoder can merge both syllables into one noun. Only
      // recover it with strong, time-aligned evidence for BOTH words.
      const token = body[0]
      const fused = hintBody[0].word === 'bulb' &&
        hintBody.every(w => w.conf >= 0.94 && w.end - w.start >= 0.14) &&
        token.end - token.start >= 0.42 &&
        Math.abs(token.start - hintBody[0].start) <= 0.13 &&
        Math.abs(token.end - hintBody[1].end) <= 0.15 &&
        token.word === (hintBody[1].word === 'on' ? 'bone' : 'both')
      if (!fused && (token.conf > 0.65 || /^(bulb|lights?|on|off)$/.test(token.word)))
        return supported
    }
    if (
      body.length === 2 &&
      !body.some((w) => hintBody.some((h) => h.word === w.word)) &&
      !body.every(
        (w, i) =>
          Math.abs(w.end - hintBody[i].end) < 0.235 && hintBody[i].conf > 0.94,
      )
    )
      return supported
    return [...supported.slice(0, n), ...hintBody]
  }
  // Only restore an omitted opening word with acoustic support and
  // at least two matching words. Do not complete a command this way.
  if (
    n &&
    body.length >= 2 &&
    hintBody.length === body.length + 1 &&
    !candidate.includes('[unk]') &&
    intent(candidate) === null &&
    body.every((w, i) => w.word === hintBody[i + 1].word)
  )
    return [...supported.slice(0, n), ...hintBody]
  return supported
}

// Restore an omitted name only when the constrained decoder heard a
// distinct wake phrase and both paths agree on every surviving word.
export function recoverWake(words, hints, names) {
  if (!words.length || !hints.length || wakePrefix(words, names)) return words
  const n = wakePrefix(hints, names)
  if (!n || words.length < 2) return words
  // Quiet speech may lose both the name and an unstressed leading verb.
  // Require an explicit direction AND device from the general decoder.
  const missingVerb = hints.length === n + words.length + 1 &&
    /^(turn|switch)$/.test(hints[n].word) && hints[n].conf >= 0.95 &&
    /^(on|off) (the )?(bulb|lights?)$/.test(phrase(words)) &&
    hints[n].start - hints[n-1].end <= 0.25 &&
    hints[n].end - hints[n].start <= 0.55
  const offset = n + Number(missingVerb)
  if (hints.length !== offset + words.length) return words
  const prefix = hints.slice(0,n)
  const gap = words[0].start - hints[offset-1].end
  if (gap < -0.09 || gap > 0.35 || prefix.some(w => w.conf < 0.9)) return words
  const wake = phrase(prefix)
  if (!names.some(parts => [parts.join(' '), 'hey ' + parts.join(' ')].includes(wake)))
    return words
  if (intent(phrase(hints.slice(n))) === null && phrase(words) !== 'how are you') return words
  const same = words.every((w,i) => {
    const peer = hints[i+offset]
    return w.word === peer.word && peer.conf >= 0.85 &&
      Math.abs(peer.start - w.start) <= 0.15 && Math.abs(peer.end - w.end) <= 0.15
  })
  return same ? [...hints.slice(0, offset), ...words] : words
}
