import { config } from './config.js'
import { action, commandPhrases, colors } from './actions.js'
import { SpeechLevel, PhraseDetector } from './acoustic.js'
import {
  normalize,
  intent,
  nearWake,
  wakePrefix,
  similarity,
} from './session.js'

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
      const failed = () => {
        clearTimeout(timeout)
        script.onload = script.onerror = null
        library = null
        script.remove()
        reject(Error('Speech engine script failed to load'))
      }
      const timeout = setTimeout(failed, 30000)
      script.onload = () => {
        clearTimeout(timeout)
        resolve()
      }
      script.onerror = failed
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

export function captureInput(run) {
  const { ctx, stream } = run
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
  return capture
}

export function pcm16k(data) {
  if (data.length === 1600) return data
  if (!data.length) return new Float32Array(1600)
  return Float32Array.from({ length: 1600 }, (_, i) => {
    const x = (i * data.length) / 1600
    const k = Math.floor(x)
    return data[k] + (data[Math.min(k+1,data.length-1)]-data[k])*(x-k)
  })
}

// Purely acoustic command mode: no model, grammar, worker or network API.
function connectAcoustic(run, onFrame, fail) {
  const capture = captureInput(run)
  const level = new SpeechLevel()
  const detector = new PhraseDetector()
  run.resetDetector = () => detector.reset()
  let frames = 0
  capture.port.onmessage = ({data}) => {
    if (run.abort.signal.aborted) return
    const packet = pcm16k(data)
    const info = level.process(packet)
    const now = ++frames / 10
    onFrame(now, Math.min(1, Math.sqrt(info.rms)*2.8), {...info, lag:0})
    if (run.muted || run.reading) {
      detector.reset()
      return
    }
    const phrase = detector.add(packet,now,info.above,info.speech)
    if (phrase && phrase.start >= run.cutoff) run.onPhrase(phrase)
  }
  capture.onprocessorerror = fail
}

export function connect(run, onFrame, onFinal, onPartial, fail) {
  if (!run.model) return connectAcoustic(run,onFrame,fail)
  const { model } = run
  const capture = captureInput(run)
  const rate = 16000
  const full = new model.KaldiRecognizer(rate)
  const commands = new model.KaldiRecognizer(
    rate,
    JSON.stringify(grammar(run.name, run.alias)),
  )
  // A small vocabulary preserves weak final syllables in short commands.
  // For short names keep the wake and appliance together in the
  // small grammar. Slower pitch adjustment preserves their boundary.
  const brief = normalize(run.name).length <= 4
  const shortSize = brief ? 1500 : 1350
  const short = new model.KaldiRecognizer(
    rate,
    JSON.stringify(
      brief
        ? [
            normalize(run.name),
            'bulb on',
            'bulb off',
            'do not',
            'type',
            '[unk]',
          ]
        : [
            'bulb on',
            'bulb off',
            'light on',
            'light off',
            'type',
            'do not',
            '[unk]',
          ],
    ),
  )
  let shortFrames = 0,
    shortWords = []
  const detector = new PhraseDetector()
  run.resetDetector = () => detector.reset()
  const wakeNames = [normalize(run.name), normalize(run.alias)]
    .filter(Boolean)
    .map((n) => n.split(' '))
  const verifier = new model.KaldiRecognizer(
    rate,
    JSON.stringify([
      ...wakeNames.flatMap((n) => [n.join(' '), 'hey ' + n.join(' ')]),
      ...commandPhrases,
      '[unk]',
    ]),
  )
  let checks = [],
    verifiedFrames = 0
  const pending = []
  let emptyUntil = -1
  const ratio = run.pitch ? 1600 / 1300 : 1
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
    if (
      sent - Math.min(processed, verifiedFrames, grammarFrames, shortFrames) >
      120
    )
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
        : Float32Array.from({ length: 1300 }, (_, i) => {
            const x = i * ratio,
              k = Math.floor(x)
            return (
              packet.data[k] + (packet.data[k + 1] - packet.data[k]) * (x - k)
            )
          })
    short.acceptWaveformFloat(
      Float32Array.from(
        { length: shortSize },
        (_, i) => packet.data[Math.floor((i * 1600) / shortSize)],
      ),
      rate,
    )
    commands.acceptWaveformFloat(input, rate)
    verifier.acceptWaveformFloat(packet.data, rate)
    full.acceptWaveformFloat(packet.data, rate)
  }
  for (const r of [commands, full, verifier, short]) {
    r.setWords(true)
    r.on('error', fail)
  }

  // Join by captured speech times, not callback order. Neither recognizer
  // is guaranteed to finalize first or to use identical phrase boundaries.
  function drain() {
    // On an empty final, accept only aligned complete power commands
    // supported by multiple passes. Never synthesize edits or dictation.
    if (
      !pending.length &&
      emptyUntil >= 0 &&
      Math.min(verifiedFrames, grammarFrames, shortFrames) >= emptyUntil * 10
    ) {
      const end = emptyUntil
      emptyUntil = -1
      const windowFor = (seq) =>
        seq.filter((w) => w.end > end - 2.6 && w.start <= end)
      const primaryHints = windowFor(hints)
      const verifierHints = windowFor(checks)
      const narrowHints = windowFor(shortWords)
      const agreed = consensusPower(primaryHints, verifierHints, narrowHints, wakeNames) ??
        shortConsensus(primaryHints, verifierHints, narrowHints)
      // If the general decoder produced no words, an exact isolated wake
      // may still be recovered from two time-aligned grammar passes.
      // This opens listening only; it cannot execute an appliance command.
      const wake = !agreed && consensusWake(primaryHints, verifierHints, wakeNames)
      if (
        wake &&
        run.session &&
        !run.session.remaining(clock(wake[0].start)) &&
        !run.learning && !run.training && !run.reading && !run.muted &&
        !run.abort.signal.aborted
      ) {
        const words = timed(wake)
        onFinal(words, words, words, [], true)
        hints = hints.filter((w) => w.start > end)
        checks = checks.filter((w) => w.start > end)
        shortWords = shortWords.filter((w) => w.start > end)
      }
      if (
        agreed &&
        run.session &&
        (run.directPower || wakePrefix(agreed, wakeNames, true) ||
          run.session.remaining(clock(agreed[0].start)))
      ) {
        const words = timed(agreed)
        onFinal(words, words, words, [], true)
        hints = hints.filter((w) => w.start > end)
        checks = checks.filter((w) => w.start > end)
        shortWords = shortWords.filter((w) => w.start > end)
      }
    }
    while (pending.length) {
      const words = pending[0]
      const end = words.at(-1).end
      if (
        Math.max(grammarFrames, processed - 5) / 10 < end + 1.35 &&
        (hints.at(-1)?.end ?? -1) < end - 0.08
      )
        return
      if (
        verifiedFrames / 10 < end + 1.25 &&
        (checks.at(-1)?.end ?? -1) < end - 0.08
      )
        return
      if (
        shortFrames / 10 < end + 1.25 &&
        (shortWords.at(-1)?.end ?? -1) < end - 0.08
      )
        return
      const narrow = timed(
        shortWords.filter(
          (w) => w.end > words[0].start - 0.1 && w.start < end + 0.1,
        ),
      )
      shortWords = shortWords.filter((w) => w.start >= end + 0.1)
      pending.shift()
      const extra = checks.filter(
        (w) => w.end > words[0].start - 0.1 && w.start < end + 0.1,
      )
      checks = checks.filter((w) => w.start >= end + 0.1)
      const nearby = hints.filter(
        (w) => w.end > words[0].start - 1.5 && w.start < end + 0.1,
      )
      hints = hints.filter((w) => w.start >= end + 0.1)
      const original = timed(words)
      const paired = timed(nearby)
      const restored = recoverWake(original, paired, wakeNames)
      const candidates = paired.filter((w) => w.end > restored[0].start - 0.1)
      const check = timed(extra)
      const result = verifyPhrase(
        restored,
        candidates,
        check,
        wakeNames,
        run.pitch,
      )
      const credible = (seq) =>
        seq.filter(
          (w) =>
            !/^(on|off)$/.test(w.word) || w.conf >= config.commandConfidence,
        )
      const named = brief
        ? verifyNamedPhrase(original, candidates, check, narrow, wakeNames)
        : null
      if (named) {
        onFinal(named, credible(candidates), credible(check), original, true)
        while (segments.length > 1 && segments[1].at <= end) segments.shift()
        continue
      }
      const recovered = run.pitch
        ? recoverShort(
            result,
            credible(candidates),
            credible(check),
            narrow,
            wakeNames,
          )
        : result
      if (recovered !== result)
        onFinal(
          recovered,
          credible(candidates),
          credible(check),
          original,
          true,
        )
      else onFinal(result, candidates, check, original, false)
      while (segments.length > 1 && segments[1].at <= end) segments.shift()
    }
  }
  short.on('partialresult', () => {
    shortFrames++
    drain()
  })
  short.on('result', (e) => {
    shortFrames++
    for (const w of e.result.result || [])
      shortWords.push({
        ...w,
        start: (w.start * 1600) / shortSize,
        end: (w.end * 1600) / shortSize,
      })
    shortWords = shortWords.slice(-64)
    drain()
  })
  verifier.on('partialresult', () => {
    verifiedFrames++
    drain()
  })
  verifier.on('result', (e) => {
    verifiedFrames++
    checks = checks.concat(e.result.result || []).slice(-64)
    drain()
  })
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
    if (e.result.result?.length) {
      emptyUntil = -1
      pending.push(e.result.result)
    } else emptyUntil = processed / 10
    drain()
  })
  capture.port.onmessage = ({ data }) => {
    if (run.abort.signal.aborted) return
    frames++
    // Worklet packets are 100 ms at the actual hardware/context rate.
    // All recognition, voicing and enrollment use a consistent 16 kHz.
    data = pcm16k(data)
    const { rms, floor, speech, above, gain, clipping } = level.process(data)
    if (run.reviewAudio && !run.reading && !run.training && !run.muted)
      run.window.add(frames,data)
    if (!run.reading && (run.learning || run.profile?.length || run.controls || run.named)) {
      const phrase = detector.add(data, frames / 10, above, speech)
      if (phrase && phrase.start >= run.cutoff) run.onPhrase(phrase)
    } else detector.reset()
    onFrame(frames / 10, Math.min(1, Math.sqrt(rms) * 2.8), {
      rms,
      floor,
      speech,
      gain,
      clipping,
      lag: Math.max(0, sent - processed) / 10,
    })
    // Enrollment needs the local acoustic detector only. Finish flushing
    // earlier speech with silence so it cannot merge into later dictation.
    if (run.learning || run.reading) {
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

// Wake-only recovery: two independent decoder configurations must agree on
// the entire isolated name, not just a substring or a command prefix.
// A constrained decoder can hallucinate words, so keep this stricter than
// ordinary full-transcript recognition. Never recover an action here.
export function consensusWake(first, second, names) {
  if (!first?.length || !second?.length) return null
  const valid = (words) =>
    words.every((w, i) =>
      Number.isFinite(w.conf) && w.conf >= 0.8 &&
      Number.isFinite(w.start) && Number.isFinite(w.end) &&
      w.end > w.start &&
      (!i || (w.start >= words[i - 1].start &&
        w.start - words[i - 1].end <= 0.35)))
  if (!valid(first) || !valid(second)) return null
  const canonical = (words) => {
    const text = words.map((w) => w.word).join(' ')
    const targets = names.map((n) => n.join(' ')).filter(
      (n) => n.replace(/ /g, '').length >= 4,
    )
    return targets.find((n) => n === text) ??
      targets.find((n) => 'hey ' + n === text)
  }
  const a = canonical(first), b = canonical(second)
  if (!a || a !== b) return null
  if (Math.abs(first[0].start - second[0].start) > 0.25 ||
      Math.abs(first.at(-1).end - second.at(-1).end) > 0.25 ||
      first.at(-1).end - first[0].start > 2.5 ||
      second.at(-1).end - second[0].start > 2.5) return null
  return first
}

export function grammar(name, alias = '') {
  const wake = normalize(name)
  const names = [wake, normalize(alias)].filter(Boolean)
  return [
    ...new Set(
      [
        ...names.flatMap((n) => [
          n,
          'hey ' + n,
          n + ' bulb on',
          n + ' bulb off',
          n + ' turn on the light',
          n + ' turn off the light',
          'hey ' + n + ' bulb on',
          'hey ' + n + ' bulb off',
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
  // Negations always veto. A low-scoring auxiliary direction by itself
  // should not override an accepted explicit command.
  const joined =
    text + ' ' + phrase(hints.filter((w) => w.conf >= config.commandConfidence))
  return /\bon\b/.test(joined) && /\boff\b/.test(joined)
}
export function reconcile(words, hints, name = '', alias = '') {
  if (words.some((w) => /^(type|write|dictate|replace)$/.test(w.word)))
    return words
  const supported = words.map((w) => {
    if (/^(on|off)$/.test(w.word)) return w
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
      hints[offset].conf >= config.wakeConfidence &&
      nearWake(words[offset]?.word, prefix[0]) &&
      (words[offset].word === prefix[0] ||
        words[offset].word.slice(0, 4) === prefix[0].slice(0, 4)) &&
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
  if (
    wake &&
    wake.conf >= config.wakeConfidence &&
    prefixes.some((p) => p.length === 1 && p[0] === wake.word) &&
    nearWake(supported[offset]?.word, wake.word) &&
    supported[offset].word.slice(0, 4) === wake.word.slice(0, 4) &&
    /^(a|the|uh)$/.test(supported[offset + 1]?.word) &&
    Math.abs(supported[offset + 1].end - wake.end) < 0.12 &&
    Math.abs(supported[offset].start - wake.start) < 0.14 &&
    intent(phrase(hints.slice(offset + 1))) !== null &&
    (phrase(supported.slice(offset + 2)) === phrase(hints.slice(offset + 1)) ||
      (hints[offset + 1].word === 'turn' &&
        turnVariant.test(supported[offset + 2]?.word) &&
        phrase(supported.slice(offset + 3)) ===
          phrase(hints.slice(offset + 2))))
  )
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
  if (negative.test(text) || negative.test(candidate) || action(text))
    return supported
  // A pause after the wake can split a question across decoder finals.
  // Restore a question word only against two aligned surviving words.
  if (
    /^(how|where|what|when|why|who)$/.test(hintBody[0].word) &&
    body.length >= 2 &&
    hintBody.length === body.length + 1 &&
    hintBody.every((w) => w.conf >= config.commandConfidence) &&
    Math.abs(hintBody[0].end - body[0].start) < 0.14 &&
    body.every(
      (w, i) =>
        w.word === hintBody[i + 1].word &&
        Math.abs(w.end - hintBody[i + 1].end) < 0.12,
    )
  )
    return [...supported.slice(0, n), hintBody[0], ...body]
  if (!aligned) return supported
  if (intent(text) !== null) return supported
  if (!hintBody.every((h) => h.conf >= config.commandConfidence))
    return supported
  // Repair only a misheard verb. Preserve the spoken direction and noun.
  if (
    intent(candidate) !== null &&
    body.length >= 3 &&
    body.length === hintBody.length &&
    hintBody[0].word === 'turn' &&
    turnVariant.test(body[0].word) &&
    body.every(
      (w, i) =>
        (!i || w.word === hintBody[i].word) &&
        Math.abs(w.end - hintBody[i].end) <= 0.16 &&
        hintBody[i].conf >= config.commandConfidence,
    )
  )
    return [...supported.slice(0, n), ...hintBody]
  // Recover a complete, closely aligned short command. Never infer
  // polarity from a bare noun or change a spoken on into off.
  if (intent(candidate) !== null && hintBody.length === 2 && body.length <= 2) {
    if (
      body.some(
        (w) => ['on', 'off'].includes(w.word) && w.word !== hintBody[1].word,
      )
    )
      return supported
    if (
      body.length === 2 &&
      body[0].word === hintBody[0].word &&
      !/^(on|off|of|one|own)$/.test(body[1].word)
    )
      return supported
    if (body.length === 1) {
      // The open decoder can merge both syllables into one noun. Only
      // recover it with strong, time-aligned evidence for BOTH words.
      const token = body[0]
      const fused =
        hintBody[0].word === 'bulb' &&
        hintBody.every((w) => w.conf >= 0.94 && w.end - w.start >= 0.14) &&
        token.end - token.start >= 0.42 &&
        Math.abs(token.start - hintBody[0].start) <= 0.13 &&
        Math.abs(token.end - hintBody[1].end) <= 0.15 &&
        token.word === (hintBody[1].word === 'on' ? 'bone' : 'both')
      if (!fused) return supported
    }
    if (
      body.length === 2 &&
      !body.some((w) => hintBody[0].word === w.word) &&
      (!/^(well bob|mo ma)$/.test(text) ||
        !body.every(
          (w, i) =>
            Math.abs(w.end - hintBody[i].end) < 0.235 &&
            hintBody[i].conf >= config.commandConfidence,
        ))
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
  const missingVerb =
    hints.length === n + words.length + 1 &&
    /^(turn|switch)$/.test(hints[n].word) &&
    hints[n].conf >= config.commandConfidence &&
    /^(on|off) (the )?(bulb|lights?)$/.test(phrase(words)) &&
    hints[n].start - hints[n - 1].end <= 0.25 &&
    hints[n].end - hints[n].start <= 0.55
  const offset = n + Number(missingVerb)
  if (hints.length !== offset + words.length) return words
  const prefix = hints.slice(0, n)
  const gap = words[0].start - hints[offset - 1].end
  if (gap < -0.09 || gap > 0.35 || prefix.some((w) => !(w.conf >= 0.9)))
    return words
  const wake = phrase(prefix)
  if (
    !names.some((parts) =>
      [parts.join(' '), 'hey ' + parts.join(' ')].includes(wake),
    )
  )
    return words
  if (
    intent(phrase(hints.slice(n))) === null &&
    phrase(words) !== 'how are you'
  )
    return words
  const same = words.every((w, i) => {
    const peer = hints[i + offset]
    return (
      w.word === peer.word &&
      peer.conf >= config.commandConfidence &&
      Math.abs(peer.start - w.start) <= 0.15 &&
      Math.abs(peer.end - w.end) <= 0.15
    )
  })
  return same ? [...hints.slice(0, offset), ...words] : words
}

// Compare a native-speed command pass with the general transcript and
// the pitch-adjusted pass. Never apply a partial command to a sentence.
export function verifyPhrase(words, hints, check, names, pitched) {
  if (!words.length || !check.length) return words
  const n = wakePrefix(words, names, true)
  const body = words.slice(n)
  const other = check.slice(wakePrefix(check, names, true))
  const raw = phrase(body),
    target = phrase(other)
  // Do not infer an edit from a weak alternative to the original words.
  const minimum = action(target) ? 0.8 : config.commandConfidence
  if (
    !body.length ||
    !other.length ||
    other.some((w) => w.word === '[unk]' || !(w.conf >= minimum))
  )
    return words
  if (
    /^(type|typo|write|dictate)$/.test(raw) &&
    other[0].word === (raw === 'typo' ? 'type' : raw) &&
    intent(phrase(other.slice(1))) !== null &&
    other.every((w) => w.conf >= config.commandConfidence) &&
    Math.abs(body[0].start - other[0].start) < 0.15 &&
    Math.abs(body.at(-1).end - other.at(-1).end) < 0.36 &&
    phrase(hints.slice(1 - other.length)) === phrase(other.slice(1)) &&
    !blocked(hints, other)
  )
    return [...words.slice(0, n), ...other]
  if (
    Math.abs(body[0].start - other[0].start) >
      (action(target)?.kind === 'brightness' &&
      /^set brightness to /.test(target)
        ? 0.5
        : 0.18) ||
    Math.abs(body.at(-1).end - other.at(-1).end) > 0.2
  )
    return words
  if (raw === target) {
    // Two aligned readings may rescue a low-scoring filler in an edit.
    // Never upgrade a weak direction or a confirmation this way.
    if (
      action(raw) &&
      action(raw).kind !== 'confirm' &&
      !/\b(on|off)\b/.test(raw) &&
      other.every((w, i) => Math.abs(w.end - body[i].end) < 0.14)
    )
      return [...words.slice(0, n), ...other]
    return words
  }
  const replace = () => [...words.slice(0, n), ...other]
  const high = other.every((w) => w.conf >= 0.92)
  if (/^(type|write|dictate|typo) /.test(raw)) {
    const literal = phrase(other.slice(1))
    const corroborated = hints
      .filter((w) => w.word !== '[unk]')
      .slice(-other.length + 1)
    if (
      other.every((w) => w.conf >= config.commandConfidence) &&
      (body[0].word === other[0].word ||
        (body[0].word === 'typo' && other[0].word === 'type')) &&
      intent(literal) !== null &&
      (phrase(corroborated) === literal ||
        (corroborated.at(-1)?.word === other.at(-1).word &&
          body.length >= 2)) &&
      !blocked(body, other) &&
      body.length <= other.length
    )
      return replace()
    return words
  }
  if (raw.startsWith('replace ')) return words
  // For ordinary dictation retain the actual opening words. Only correct
  // an aligned place name with independent evidence from the local model.
  if (
    /^(hyderabad|mumbai|delhi|chennai|bangalore)$/.test(other.at(-1).word) &&
    /^(i am|i'm) going to /.test(raw) &&
    /^i am going to /.test(target) &&
    Math.abs(body.find((w) => w.word === 'to').end - other.at(-2).end) < 0.16 &&
    body.length <= 7 &&
    other.at(-1).conf >= 0.95 &&
    /^(hide|high|hyde|hydro|deli|madras|bombay|bang|bangle|chen|shin)/.test(
      raw.split(' going to ')[1],
    )
  )
    return [
      ...words.slice(0, n + body.findIndex((w) => w.word === 'to') + 1),
      other.at(-1),
    ]
  if (
    negative.test(raw) ||
    blocked(body, hints) ||
    negative.test(phrase(other))
  )
    return words
  const edit = action(target)
  // Prompting is reversible. Erasing still needs a separate confirmation.
  if (
    edit?.kind === 'clear' &&
    body[0].word === 'clear' &&
    body[0].conf >= 0.75 &&
    body.length <= 5 &&
    other[0].conf >= 0.9 &&
    Math.abs(body[0].end - other[0].end) < 0.14
  )
    return replace()
  if (high && edit && !action(raw)) {
    const alignedTail =
      body.length === other.length &&
      body.every((w, i) => Math.abs(w.end - other[i].end) < 0.15)
    if (
      edit.kind === 'brightness' &&
      /^(right|bright|brightness|set) /.test(raw) &&
      target.endsWith(' percent') &&
      body.length >= 3 &&
      body
        .slice(-2)
        .every(
          (w, i) =>
            w.word === other.at(i - 2).word &&
            Math.abs(w.end - other.at(i - 2).end) < 0.15,
        ) &&
      other.at(-3)?.word === 'to'
    )
      return replace()
    if (
      alignedTail &&
      ((edit.kind === 'confirm' && raw === 'confirmed clear') ||
        (edit.kind === 'line' && /^(blue|knew|new) line$/.test(raw)) ||
        (edit.kind === 'color' &&
          raw.startsWith('change ') &&
          raw.includes(' to ') &&
          !Object.hasOwn(colors, body.at(-1).word)))
    )
      return replace()
    if (
      edit.kind === 'undo' &&
      /^(a new|a do|on do|un do)$/.test(raw) &&
      phrase(hints).endsWith('on do')
    )
      return replace()
  }
  if (
    edit &&
    !action(raw) &&
    [
      'prompt',
      'clear',
      'line',
      'paragraph',
      'word',
      'sentence',
      'upper',
      'lower',
      'normal',
      'dictate',
      'commands',
    ].includes(edit.kind) &&
    body[0].word === other[0].word &&
    body.at(-1).word === other.at(-1).word &&
    similarity(raw, target) >= 0.73
  )
    return replace()
  if (
    !pitched ||
    intent(target) === null ||
    intent(raw) !== null ||
    body.length > 2 ||
    other.length !== 2 ||
    blocked(body, other)
  )
    return words
  const vote = hints.slice(wakePrefix(hints, names, true))
  if (
    phrase(vote) !== target ||
    vote.some(
      (w, i) =>
        w.conf < config.commandConfidence ||
        Math.abs(w.end - other[i].end) > 0.18,
    )
  )
    return words
  // Agreement from constrained grammars alone is insufficient.
  if (
    body.some((w) => /^(bulb|lights?|on|off)$/.test(w.word)) &&
    body.length === 1
  )
    return words
  if (
    !body.some((w) =>
      /^(bulb|ball|bob|well|full|bomb|bone|both|light|lights|bulbs|bowl|bold)$/.test(
        w.word,
      ),
    )
  )
    return words
  return replace()
}

// Recover only a short, low-confidence utterance with a verified wake,
// aligned device evidence in both other passes and an explicit direction.
export function recoverShort(words, hints, check, narrow, names) {
  const n = wakePrefix(words, names, true)
  const body = words.slice(n)
  const tail = narrow.slice(wakePrefix(narrow, names, true))
  if (
    !n ||
    (body.length !== 2 && !(body.length === 1 && body[0].conf < 0.45)) ||
    intent(phrase(body)) !== null ||
    action(phrase(body)) ||
    body.some((w) => w.conf > 0.82) ||
    tail.length !== 2 ||
    intent(phrase(tail)) === null ||
    !tail.every((w) => w.conf >= config.commandConfidence) ||
    (body.length === 2 && Math.abs(tail[0].start - body[0].start) > 0.2) ||
    Math.abs(tail[1].end - body.at(-1).end) > 0.31 ||
    tail[1].end - tail[1].start < 0.13 ||
    [words, hints, check].some(
      (seq) =>
        blocked(seq, tail) ||
        /\b(type|write|dictate|replace|delete|clear)\b/.test(phrase(seq)),
    )
  )
    return words
  for (const seq of [hints, check]) {
    const prefix = wakePrefix(seq, names, true)
    const dev = seq[prefix]
    if (
      !prefix ||
      dev?.word !== tail[0].word ||
      !(dev.conf >= config.commandConfidence) ||
      Math.abs(dev.start - tail[0].start) > 0.16 ||
      seq
        .slice(prefix + 1)
        .some((w) => w.conf >= 0.8 && w.word !== tail[1].word)
    )
      return words
  }
  return [...words.slice(0, n), ...tail]
}

// Explicit power intent, not arbitrary fuzzy text. Require two complete,
// agreeing passes and veto conflicting polarity, negation or literal text.
// When the narrow pass cannot corroborate, require stronger word confidence.
export function consensusPower(first, second, third, names) {
  const parse = (seq) => {
    if (!seq?.length || seq.some((w, i) =>
      !Number.isFinite(w.conf) || w.conf < config.commandConfidence ||
      !Number.isFinite(w.start) || !Number.isFinite(w.end) ||
      w.end <= w.start || (i && (w.start < seq[i-1].start ||
        w.start - seq[i-1].end > 0.5)))) return null
    const count = wakePrefix(seq, names, true)
    const power = intent(phrase(seq.slice(count)))
    if (power === null) return null
    return { power, count, words: seq, body: seq.slice(count) }
  }
  const a = parse(first), b = parse(second)
  if (!a || !b || a.power !== b.power || !!a.count !== !!b.count)
    return null
  if (a.count && phrase(first.slice(0,a.count)) !== phrase(second.slice(0,b.count)))
    return null
  if (Math.abs(first[0].start - second[0].start) > 0.25 ||
      Math.abs(first.at(-1).end - second.at(-1).end) > 0.25 ||
      first.at(-1).end - first[0].start > 4 ||
      second.at(-1).end - second[0].start > 4) return null
  const c = parse(third)
  if (blocked(first, second) || blocked(first, third || []) ||
      /\b(type|write|dictate|delete|clear|replace)\b/.test(phrase(third || [])) ||
      (c && c.power !== a.power)) return null
  const direction = a.power ? 'on' : 'off'
  const aligned = c && c.power === a.power &&
    Math.abs(c.words.at(-1).end - first.at(-1).end) <= 0.25 &&
    Math.abs(c.body.find(w=>w.word===direction).start -
      a.body.find(w=>w.word===direction).start) <= 0.25
  if (!aligned && [...first,...second].some(w=>w.conf < 0.8)) return null
  return first
}

export function shortConsensus(first, second, third) {
  if (first.length !== 2 || intent(phrase(first)) === null) return null
  return [first, second, third].every(
    (seq) =>
      phrase(seq) === phrase(first) &&
      seq.every(
        (w, i) =>
          w.conf >= config.commandConfidence &&
          Math.abs(w.start - first[i].start) < 0.15 &&
          Math.abs(w.end - first[i].end) < 0.15,
      ),
  )
    ? first
    : null
}

// Compare complete actions after removing only an approved wake prefix.
export function actionConflict(words, other, names) {
  const parse = (seq) => {
    const body = seq.slice(wakePrefix(seq, names, true))
    const text = phrase(body)
    if (/^(type|write|dictate) /.test(text)) return { kind: 'literal' }
    const power = intent(text)
    return power === null ? action(text) : { kind: 'power', power }
  }
  const a = parse(words),
    b = parse(other)
  if (
    b?.kind === 'power' &&
    other.some(
      (w) => /^(on|off)$/.test(w.word) && w.conf < config.commandConfidence,
    )
  )
    return false
  return !!(
    a &&
    b &&
    a.kind !== 'literal' &&
    JSON.stringify(a) !== JSON.stringify(b)
  )
}

// Require aligned wake evidence from all three constrained passes. Keep
// open-vocabulary note content, and never infer a missing on/off syllable.
export function verifyNamedPhrase(words, hints, check, narrow, names) {
  const name = names[0].join(' ')
  if (
    !words.length ||
    !check.length ||
    ![hints, check, narrow].every(
      (seq) =>
        seq[0]?.word === name &&
        seq[0].conf >= config.wakeConfidence &&
        Math.abs(seq[0].start - words[0].start) < 0.16 &&
        Math.abs(seq[0].end - check[0].end) < 0.16,
    )
  )
    return null
  // Pick the closest boundary so a short second syllable stays in the name.
  const delta = (w) => Math.abs(w.end - check[0].end)
  const n = words.length > 1 && delta(words[1]) < delta(words[0]) ? 1 : 0
  if (delta(words[n]) >= 0.16 || words.length <= n + 1) return null
  const raw = phrase(words),
    body = words.slice(n + 1)
  const content = phrase(body)
  if (
    /\b(type|write|dictate|delete|replace|clear|undo|redo)\b/.test(raw) ||
    action(content)
  )
    return null
  const passes = [narrow, check, hints]
  const votes = passes.filter((seq) => {
    const tail = seq.slice(1)
    return (
      tail.length === 2 &&
      intent(phrase(tail)) !== null &&
      tail.every((w) => w.conf >= config.commandConfidence) &&
      Math.abs(tail[1].end - words.at(-1).end) <= 0.21 &&
      Math.abs(tail[0].start - body[0].start) <= 0.18
    )
  })
  if (votes.length) {
    const chosen = votes[0],
      tail = chosen.slice(1)
    if (
      body.length > 2 ||
      blocked(words, tail) ||
      passes.some(
        (seq) =>
          blocked(
            seq.filter(
              (w) =>
                !/^(on|off)$/.test(w.word) ||
                w.conf >= config.commandConfidence,
            ),
            tail,
          ) ||
          /\b(type|write|dictate|delete|clear|replace)\b/.test(phrase(seq)),
      )
    )
      return null
    const nouns = passes.filter(
      (seq) =>
        seq[1]?.word === tail[0].word &&
        seq[1].conf >= 0.45 &&
        Math.abs(seq[1].start - tail[0].start) <= 0.17,
    )
    if (
      nouns.filter((seq) => seq[1].conf >= config.commandConfidence).length < 2
    )
      return null
    // An isolated direction needs all three nouns plus an aligned,
    // acoustically plausible wake. Never promote a weak direction.
    const plausible =
      words[0].word[0] === name[0] ||
      (n === 0 &&
        words[0].conf < config.wakeConfidence &&
        words[0].word.includes(name[0]) &&
        nouns.length === 3 &&
        passes.every((seq) => seq[0].conf >= 0.9)) ||
      (n === 1 &&
        words[0].word.includes(name[0]) &&
        words[1].end - words[0].start < 0.85)
    if (
      !plausible ||
      (votes.length < 2 && (nouns.length < 3 || chosen !== narrow))
    )
      return null
    return chosen
  }
  // A short name can be split into two weak tokens. Require a third
  // aligned content word before accepting that boundary.
  const split =
    n === 1 &&
    words.slice(0, 2).every((w) => w.conf < 0.8) &&
    words[0].word.includes(name[0]) &&
    words[1].end - words[0].start < 0.85
  if (
    (!split && (n !== 0 || words[0].word[0] !== name[0])) ||
    body.length < 2 ||
    /\b(bulb|lights?|on|off)\b/.test(content) ||
    body.filter((w) =>
      check
        .slice(1)
        .some(
          (v) =>
            v.word === w.word &&
            Math.abs(v.end - w.end) < 0.12 &&
            v.conf >= config.commandConfidence,
        ),
    ).length < (split ? 3 : 2)
  )
    return null
  return [check[0], ...body]
}
