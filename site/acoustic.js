// Twenty millisecond log-spectrum fingerprints. Keep only relative band
// energies. No samples or phase data are saved to persistent storage.
const frequencies = [
  170, 255, 355, 480, 625, 800, 1000, 1250, 1550, 1900, 2300, 2800, 3450, 4150,
  5000, 6100,
]
const coeff = frequencies.map((f) => 2 * Math.cos((2 * Math.PI * f) / 16000))
const taper = Float32Array.from(
  { length: 320 },
  (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / 319),
)
function feature(data, offset) {
  const bands = coeff.map((c) => {
    let a = 0,
      b = 0
    for (let i = 0; i < 320; i++) {
      const n = taper[i] * data[offset + i] + c * a - b
      b = a
      a = n
    }
    return Math.log(1e-9 + a * a + b * b - c * a * b)
  })
  const mean = bands.reduce((a, b) => a + b, 0) / bands.length
  const norm = Math.hypot(...bands.map((b) => b - mean)) || 1
  return bands.map((v) => Math.round((100 * (v - mean)) / norm))
}
export function features(packet) {
  const out = []
  for (let i = 0; i + 320 <= packet.length; i += 320)
    out.push(feature(packet, i))
  return out
}
// Band-limited dynamic time warping tolerates small changes in speed.
export function distance(a, b) {
  if (
    !a.length ||
    !b.length ||
    Math.max(a.length, b.length) > 1.55 * Math.min(a.length, b.length)
  )
    return Infinity
  let prev = new Float64Array(b.length + 1).fill(Infinity)
  prev[0] = 0
  for (let i = 1; i <= a.length; i++) {
    const next = new Float64Array(b.length + 1).fill(Infinity)
    for (let j = 1; j <= b.length; j++) {
      if (Math.abs(i / a.length - j / b.length) > 0.24) continue
      let d = 0
      for (let k = 0; k < 16; k++) d += (a[i - 1][k] - b[j - 1][k]) ** 2
      next[j] =
        d / 20000 + Math.min(prev[j - 1], prev[j] + 0.06, next[j - 1] + 0.06)
    }
    prev = next
  }
  return prev[b.length] / Math.max(a.length, b.length)
}
export function matches(profile, sample) {
  if (profile?.length !== 3 || sample.length < 10 || sample.length > 125)
    return false
  return profile.filter((ref) => distance(ref, sample) < 0.36).length >= 2
}
// Estimate voicing independently of amplitude. Ignore steady tones and
// isolated impulses when deciding which frames can train a template.
export function voiced(data) {
  let crossings = 0,
    energy = 0
  for (let i = 1; i < data.length; i++) {
    energy += data[i] * data[i]
    if (data[i] * data[i - 1] < 0) crossings++
  }
  if (crossings < 18 || crossings > 680 || energy < 1e-5) return false
  for (let lag = 40; lag <= 210; lag += 4) {
    let dot = 0,
      left = 0,
      right = 0
    for (let i = lag; i < data.length; i += 4) {
      const a = data[i],
        b = data[i - lag]
      dot += a * b
      left += a * a
      right += b * b
    }
    if (dot > 0.32 * Math.sqrt(left * right)) return true
  }
  return false
}
export class PhraseDetector {
  constructor() {
    this.reset()
  }
  reset() {
    this.frames = []
    this.voicedFrames = 0
    this.gap = 0
    this.start = 0
  }
  add(packet, t, above, voice) {
    if (above) {
      if (!this.frames.length) this.start = Math.round(t * 10 - 1) / 10
      if (voice) this.voicedFrames++
      this.gap = 0
    } else if (!this.frames.length) return
    else this.gap++
    if (this.frames.length < 150) this.frames.push(...features(packet))
    if (this.gap < 5) return
    const end = Math.round(t * 10 - 5) / 10
    const result =
      this.voicedFrames >= 2 && Math.round((end - this.start) * 10) <= 25
        ? { sample: this.frames.slice(0, -25), start: this.start, end }
        : null
    this.reset()
    return result
  }
}

export function validProfile(value) {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every(
      (x) =>
        Array.isArray(x) &&
        x.length <= 125 &&
        x.length >= 10 &&
        x.every(
          (f) =>
            Array.isArray(f) && f.length === 16 && f.every(Number.isFinite),
        ),
    )
  )
}
// Both contrast classes must be enrolled. Ambiguous matches abstain.
export function commandScores(controls, sample) {
  if (!controls || !Array.isArray(sample) || sample.length < 10 || sample.length > 125)
    return {on:Infinity,off:Infinity,power:null}
  const cost = (refs) =>
    refs.map((ref) => distance(ref, sample)).sort((a, b) => a - b)[1]
  const on = cost(controls.on), off = cost(controls.off)
  const power = Math.min(on,off) <= 0.34 && Math.abs(on-off) >= 0.055
    ? on < off : null
  return {on,off,power}
}
export function classify(controls,sample) {
  return commandScores(controls,sample).power
}

// Analyze unamplified 100 ms packets. A rolling lower percentile tracks
// steady room noise without learning every spoken syllable as background.
export class SpeechLevel {
  constructor() {
    this.history = Array(4).fill(0.000025)
    this.gain = 1
    this.hold = 0
  }
  process(data) {
    let sum = 0,
      peak = 0,
      clipped = 0
    for (const x of data) {
      if (Math.abs(x) >= 0.99) clipped++
      sum += x * x
      peak = Math.max(peak, Math.abs(x))
    }
    const rms = Math.sqrt(sum / data.length)
    const sorted = this.history.slice().sort((a, b) => a - b)
    const floor = Math.max(
      0.000015,
      sorted[Math.floor(sorted.length * 0.15)] ?? 0.00004,
    )
    this.history.push(rms)
    if (this.history.length > 40) this.history.shift()

    const speech = rms > 0.000065 && voiced(data)
    const above =
      (speech && rms > Math.max(0.000065, floor * 1.28)) ||
      rms > Math.max(0.00035, floor * 1.85)
    // Hold gain across low-energy consonants. Never boost a sustained
    // bed of noise or apply extra gain to an already loud input.
    if (above && speech) this.hold = 5
    const boost = this.hold > 0 && rms > floor * 1.12
    const target = boost
      ? Math.min(32, Math.max(1, 0.014 / Math.max(rms, 0.00001)))
      : 1
    if (this.hold) this.hold--
    const limit = Math.max(1, 0.9 / (peak || 1))
    const previous = Math.min(this.gain, limit)
    this.gain = Math.min(target, limit)
    if (this.gain !== 1 || previous !== 1) {
      for (let i = 0; i < data.length; i++)
        data[i] *= previous + (this.gain - previous) * Math.min(1, i / 160)
    }
    return {
      rms,
      floor,
      speech,
      above,
      clipping: clipped >= 3,
      gain: this.gain,
    }
  }
}
