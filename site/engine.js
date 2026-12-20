import { config } from './config.js'
import { normalize, intent } from './session.js'

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function download(signal) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await fetch('english.tar.gz' + (attempt ? '?repair' : ''), {
        signal,
      })
      if (!r.ok) throw Error()
      const bytes = await r.arrayBuffer()
      const digest = await crypto.subtle.digest('SHA-256', bytes)
      if (
        Array.from(new Uint8Array(digest), (b) =>
          b.toString(16).padStart(2, '0'),
        ).join('') !== 'MODEL_HASH'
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
    download(signal),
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
  const rate = ctx.sampleRate
  const full = new model.KaldiRecognizer(rate)
  const commands = new model.KaldiRecognizer(
    rate,
    JSON.stringify([
      normalize(run.name),
      run.alias || normalize(run.name),
      'hey',
      'bulb on',
      'bulb off',
      'light on',
      'light off',
      'lights on',
      'lights off',
      'switch on the bulb',
      'turn off the light',
      'please',
      'do not',
      'never',
      '[unk]',
    ]),
  )
  let floor = 0.001,
    frames = 0,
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
    commands.acceptWaveformFloat(packet.data, rate)
    full.acceptWaveformFloat(packet.data, rate)
  }
  for (const r of [commands, full]) {
    r.setWords(true)
    r.on('error', fail)
  }
  commands.on('result', (e) => {
    hints.push(...(e.result.result || []))
    hints = hints.slice(-64)
  })
  full.on('partialresult', (e) => {
    processed++
    onPartial(e.result.partial, clock(processed / 10))
  })
  full.on('result', (e) => {
    processed++
    const words = e.result.result || []
    if (!words.length) return
    const end = words.at(-1).end
    const nearby = hints.filter(
      (w) => w.end > words[0].start - 0.1 && w.start < end + 0.1,
    )
    hints = hints.filter((w) => w.start >= end + 0.1)
    onFinal(timed(words), timed(nearby))
    while (segments.length > 1 && segments[1].at <= end) segments.shift()
  })
  capture.port.onmessage = ({ data }) => {
    if (run.abort.signal.aborted) return
    frames++
    let energy = 0
    for (const v of data) energy += v * v
    const rms = Math.sqrt(energy / data.length)
    floor = Math.min(0.008, floor + (rms - floor) * (rms < floor ? 0.1 : 0.003))
    onFrame(frames / 10, Math.min(1, Math.max(0, rms - floor) * 10))
    pre.push({ index: frames - 1, data })
    if (pre.length > 6) pre.shift()
    if (rms > Math.max(0.001, floor * 1.7)) tail = 22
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

// Constrained decoding can hallucinate a command from unrelated speech.
// Retain the open transcript, reinforcing matching, time-aligned words.
// Permit a correction only for a single uncertain appliance noun, with
// an unchanged command verb/polarity and no extra words.
export function reconcile(words, hints) {
  const supported = words.map((w) => {
    const peer = hints.find(
      (h) => h.word === w.word && h.start < w.end && h.end > w.start,
    )
    return peer ? { ...w, conf: (w.conf + peer.conf) / 2 } : w
  })
  if (hints.length !== words.length) return supported
  const changed = words.filter((w, i) => hints[i].word !== w.word)
  if (changed.length !== 1 || changed[0].conf > 0.5) return supported
  const i = words.indexOf(changed[0])
  const hint = hints[i]
  if (
    !/^(bulb|lights?)$/.test(hint.word) ||
    hint.conf < 0.9 ||
    Math.abs(hint.start - words[i].start) > 0.16 ||
    Math.abs(hint.end - words[i].end) > 0.16
  )
    return supported
  if (
    ![0, 1].some(
      (n) =>
        intent(
          hints
            .slice(n)
            .map((w) => w.word)
            .join(' '),
        ) !== null,
    )
  )
    return supported
  supported[i] = hint
  return supported
}
