import { distance, matches, classify, validProfile } from './acoustic.js'
import { config } from './config.js'
import { cleanName, normalize, Session, wakePrefix } from './session.js'
import { load, connect, reconcile, blocked } from './engine.js'

const $ = (id) => document.getElementById(id)
const key = 'assistance:' + location.pathname.replace(/index\.html$/, '')
let controls = null,
  profile = [],
  device = '',
  accent = 'english',
  pitch = true
let name = '',
  alias = '',
  current = null
try {
  const saved = JSON.parse(localStorage.getItem(key))
  name = cleanName(saved?.name || '')
  alias = normalize(saved?.alias || '')
  device = typeof saved?.device === 'string' ? saved.device : ''
  accent = saved?.accent === 'india' ? 'india' : 'english'
  pitch = saved?.pitch !== false
  if (validProfile(saved?.profile)) profile = saved.profile
  if (validProfile(saved?.controls?.on) && validProfile(saved?.controls?.off))
    controls = saved.controls
} catch {}
function save() {
  try {
    if (name)
      localStorage.setItem(
        key,
        JSON.stringify({
          name,
          alias,
          profile,
          accent,
          device,
          pitch,
          controls,
        }),
      )
    else localStorage.removeItem(key)
  } catch {
    $('notice').textContent =
      'Browser storage unavailable. Preferences may not persist.'
  }
}
const labels = {
  PERMISSION_REQUIRED: 'Allow microphone access',
  MODEL_LOADING: 'Preparing local speech…',
  STANDBY: 'Waiting for “' + name + '”',
  ACTIVE_LISTENING: 'Listening',
  SILENCE_MONITORING: 'Listening',
  TRANSCRIBING: 'Adding your words',
  COMMAND_EXECUTED: 'Command executed',
  MICROPHONE_DISABLED: 'Microphone off',
  ERROR_RECOVERY: 'Microphone stopped',
}
function show(state, detail = '') {
  document.body.dataset.state = state
  $('status').textContent =
    state === 'STANDBY'
      ? 'Waiting for “' + name + '”'
      : labels[state] || 'Listening'
  $('help').textContent =
    detail ||
    {
      STANDBY: 'Try “' + name + ', turn on the light”',
      MICROPHONE_DISABLED: 'Tap the microphone to begin.',
      MODEL_LOADING: 'Keep this tab open. Tap the microphone to stop.',
      PERMISSION_REQUIRED: 'Use your browser’s permission prompt.',
    }[state] ||
    'Speak again without saying the name.'
}
function setup(edit = false) {
  $('setup').hidden = !!name && !edit
  $('desk').hidden = !$('setup').hidden
  $('cancel').hidden = !name
  $('name').value = name
  $('accent').value = accent
  $('pitch').checked = pitch
  $('forgetBulb').hidden = !controls
  $('forgetVoice').hidden = !profile.length
  $('title').textContent = name
  $('invalid').textContent = ''
  show($('setup').hidden ? 'MICROPHONE_DISABLED' : 'SETUP_REQUIRED')
}
function stop(message = '') {
  const run = current
  current = null
  if (run) {
    clearTimeout(run.timer)
    run.abort.abort()
    run.capture?.port.close()
    run.model?.worker.terminate()
    run.stream?.getTracks().forEach((track) => track.stop())
    run.ctx?.close().catch(() => {})
    run.release?.()
  }
  $('test').hidden = $('training').hidden = $('teach').hidden = true
  $('teachBulb').hidden = true
  $('monitor').textContent = 'Microphone stopped.'
  $('result').textContent = ''
  $('heard').textContent = ''
  $('mic').setAttribute('aria-label', 'Start microphone')
  $('mic').setAttribute('aria-pressed', 'false')
  $('level').value = 0
  $('count').textContent = ''
  show(message ? 'ERROR_RECOVERY' : 'MICROPHONE_DISABLED', message)
}
function session(run) {
  return new Session(
    name,
    (state, data) => {
      if (current !== run) return
      if (state === 'COMMAND_EXECUTED') {
        document.querySelector('.lamp').classList.toggle('lit', data)
        $('power').textContent = data ? 'ON' : 'OFF'
        run.commandUntil = run.now + 1.3
      }
      if (state === 'TRANSCRIBING') {
        const box = $('text')
        box.value += (box.value && !/\s$/.test(box.value) ? ' ' : '') + data
        box.scrollTop = box.scrollHeight
      }
      if (state !== 'SILENCE_MONITORING' || run.now >= run.commandUntil)
        show(state)
    },
    alias,
  )
}
function training(run, words) {
  const heard = words.map((w) => w.word).join(' ')
  $('heard').textContent = 'Heard “' + heard + '”. '
  $('accept').hidden = true
  if (heard === normalize(name)) {
    run.samples = []
    $('heard').textContent += 'Name recognized. Choose Done.'
    return
  }
  if (!cleanName(heard) || words.some((w) => w.conf < 0.6)) {
    run.samples = []
    $('heard').textContent +=
      'Try again or choose a distinct name like Computer.'
    return
  }
  run.samples.push(heard)
  run.samples = run.samples.slice(-3)
  if (run.samples.length === 3 && run.samples.every((s) => s === heard)) {
    run.candidate = heard
    $('accept').hidden = false
    $('heard').textContent += 'This phrase will also wake your assistant.'
  } else
    $('heard').textContent += 'Repeat your name until three readings match.'
}
function listen(run, fail) {
  run.now = run.commandUntil = run.pending = 0
  run.session = session(run)
  $('test').hidden = $('teach').hidden = false
  $('teachBulb').hidden = false
  run.onPhrase = ({ sample, start, end }) => {
    if (current !== run || start < run.cutoff) return
    if (run.learning) {
      const limit = run.bulbTraining ? 6 : 3
      if (run.patterns.length >= limit) return
      if (
        run.bulbTraining &&
        run.patterns.length >= 3 &&
        run.patterns.slice(0, 3).some((ref) => distance(ref, sample) < 0.08)
      ) {
        $('heard').textContent = 'Too similar. Say “bulb off” clearly.'
        return
      }
      if (
        run.patterns
          .slice(run.patterns.length >= 3 ? 3 : 0)
          .some((ref) => distance(ref, sample) > 0.43)
      ) {
        $('heard').textContent =
          'That sounded different. Try again at the same pace.'
        return
      }
      run.patterns.push(sample)
      $('heard').textContent =
        run.patterns.length === 3
          ? 'Three samples ready. Save the pattern on this device or choose Done to discard.'
          : run.patterns.length + ' of 3 captured. Repeat the name, then pause.'
      if (run.bulbTraining) {
        $('heard').textContent =
          run.patterns.length === 6
            ? 'Both commands captured. Save to use them on this device.'
            : run.patterns.length +
              ' of 6 captured. Say “' +
              (run.patterns.length < 3 ? 'bulb on' : 'bulb off') +
              '” then pause.'
      }
      $('storeVoice').hidden = run.patterns.length !== limit
      return
    }
    if (!run.training && run.controls) {
      run.phrases.push({ sample, start, end })
      run.phrases = run.phrases.filter((p) => end - p.end < 12).slice(-6)
    }
    if (
      run.training ||
      !matches(run.profile, sample) ||
      run.session.lastEnd >= start
    )
      return
    // A trained name is a wake event only. It can never toggle a device.
    run.acousticEnd = end
    run.session.wake(start, end)
    if ($('audio').open)
      $('result').textContent = 'Saved voice pattern matched.'
  }
  connect(
    run,
    (now, level, info) => {
      if (current !== run) return
      run.now = now
      $('level').value = level
      if ($('audio').open && Math.round(now * 10) % 3 === 0) {
        const db = (x) => Math.round(20 * Math.log10(Math.max(1e-5, x)))
        const status =
          info.lag > 2
            ? 'Processing is behind'
            : info.rms < 0.0001
              ? 'Very low input'
              : info.speech
                ? 'Voiced signal'
                : 'Waiting for speech'
        $('monitor').textContent =
          run.input +
          ' · ' +
          run.ctx.sampleRate +
          ' Hz · ' +
          status +
          ' · Level ' +
          db(info.rms) +
          ' dBFS · Estimated floor ' +
          db(info.floor) +
          ' dBFS · Gain ' + info.gain.toFixed(1) + '× · Queue ' +
          info.lag.toFixed(1) +
          ' s'
      }
      if (run.training) return
      const left = run.session.remaining(now)
      if (now < run.pending) {
        $('count').textContent = 'Hearing speech…'
        return
      }
      run.session.tick(now)
      if (!left && run.partial && now - (run.lastPartialAt ?? 0) > 3) {
        run.partial = ''
        if (run.session.state === 'STANDBY') show('STANDBY')
      }
      $('count').textContent = left ? Math.ceil(left) + ' s' : ''
      if (
        left &&
        now >= run.commandUntil &&
        document.body.dataset.state === 'COMMAND_EXECUTED'
      )
        show('ACTIVE_LISTENING')
    },
    (words, hints) => {
      if (current !== run || words[0].start < run.cutoff) return
      run.pending = 0
      run.partial = ''
      if (run.learning) return
      if (run.training) return training(run, words)
      if (
        run.acousticEnd &&
        words[0].start < run.acousticEnd &&
        words.at(-1).end <= run.acousticEnd + 0.2
      )
        return
      const joined = reconcile(words, hints, name, alias)
      const uncertain = hints.some((w) => w.word === 'bulb' && w.conf > 0.55)
      const outcome = run.session.final(joined, {
        blocked: blocked(words, hints),
        uncertain: uncertain && hints.length <= 3 && !blocked(words, hints),
        trained: (body) => {
          if (!run.controls || !uncertain) return null
          const p = run.phrases.find(
            (p) =>
              Math.abs(p.end - body.at(-1).end) < 0.26 &&
              p.start <= body[0].start + 0.12,
          )
          if (!p) return null
          const sample = p.sample.slice(
            Math.max(0, Math.round((body[0].start - p.start) * 50) - 3),
          )
          const power = classify(run.controls, sample)
          const opposite = power ? 'off' : 'on'
          if (
            [...body, ...hints].some(
              (w) => w.word === opposite && w.conf >= 0.6,
            )
          )
            return null
          return power
        },
      })
      if (
        [
          'Repeat the command',
          'Low command confidence',
          'Conflicting command ignored',
        ].includes(outcome)
      ) {
        $('help').textContent =
          'Please repeat “turn on the light” or “turn off the light”.'
      }
      if ($('audio').open) {
        const format = (list) => list.map((w) => w.word).join(' ') || '—'
        const score = Math.round(
          (joined.reduce((sum, w) => sum + w.conf, 0) * 100) / joined.length,
        )
        $('result').textContent =
          'Heard “' +
          format(words) +
          '” · Command grammar “' +
          format(hints) +
          '” · Combined score ' +
          score +
          '% · ' +
          (outcome || 'Ignored')
      }
    },
    (partial, t) => {
      if (
        current !== run ||
        run.training ||
        !partial ||
        partial === run.partial
      )
        return
      run.partial = partial
      run.lastPartialAt = run.now
      if (run.session.remaining(t) || run.pending >= t) run.pending = t + 2
      // Immediate feedback is provisional: only final words can activate
      // the session or change the bulb/notes.
      if (run.session.state === 'STANDBY') {
        const words = normalize(partial).split(' ').filter(Boolean)
          .map((word, i) => ({ word, conf: 1, start: i, end: i + 1 }))
        if (wakePrefix(words, run.session.names))
          $('help').textContent = 'Possible wake word heard — confirming…'
      }
    },
    fail,
  )
}
async function start() {
  if (current) return
  if (
    !navigator.mediaDevices?.getUserMedia ||
    !window.AudioWorkletNode ||
    !window.AudioContext ||
    !window.WebAssembly
  )
    return stop('Use a recent browser over HTTPS with microphone support.')
  if (document.hidden)
    return stop('Open this tab before starting the microphone.')
  const run = (current = {
    abort: new AbortController(),
    name,
    alias,
    cutoff: 0,
    pitch,
    profile,
    accent,
    controls,
    phrases: [],
  })
  const fail = (message) => {
    if (current === run)
      stop(
        typeof message === 'string'
          ? message
          : 'Speech stopped. Tap the microphone to retry.',
      )
  }
  $('mic').setAttribute('aria-label', 'Stop microphone')
  $('mic').setAttribute('aria-pressed', 'true')
  show('PERMISSION_REQUIRED')
  try {
    try {
      run.ctx = new AudioContext({ sampleRate: 16000 })
    } catch (error) {
      if (error.name !== 'NotSupportedError') throw error
      run.ctx = new AudioContext()
    }
    await run.ctx.resume()
    if (current !== run) return
    if (navigator.locks) {
      const acquired = await new Promise((resolve, reject) => {
        navigator.locks
          .request(key, { ifAvailable: true }, (lock) => {
            resolve(!!lock)
            if (lock && current === run)
              return new Promise((done) => (run.release = done))
          })
          .catch(reject)
      })
      if (!acquired)
        return fail('The microphone is in use in another Assistance tab.')
    }
    if (current !== run) return
    const { echoCancellation, noiseSuppression, autoGainControl } = config
    const audio = { channelCount: 1, echoCancellation, noiseSuppression, autoGainControl }
    let stream
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { ...audio, ...(device ? { deviceId: { exact: device } } : {}) },
      })
    } catch (error) {
      if (!device || !['OverconstrainedError', 'NotFoundError'].includes(error.name) || current !== run)
        throw error
      stream = await navigator.mediaDevices.getUserMedia({ audio })
      if (current === run) {
        device = ''
        save()
        $('notice').textContent = 'Saved microphone unavailable. Using system default.'
      }
    }
    if (current !== run) return stream.getTracks().forEach((t) => t.stop())
    run.stream = stream
    run.input = stream.getAudioTracks()[0].label || 'Microphone'
    refreshInputs()
    stream.getAudioTracks()[0].onended = () =>
      fail('Microphone disconnected. Reconnect and tap to restart.')
    run.ctx.onstatechange = () => {
      if (
        current === run &&
        ['suspended', 'interrupted'].includes(run.ctx.state)
      )
        run.ctx.resume().catch(() => fail('Audio paused. Tap to restart.'))
    }
    show('MODEL_LOADING')
    run.timer = setTimeout(
      () =>
        fail(
          'Speech took too long to load. Check the connection and try again.',
        ),
      120000,
    )
    await load(run, fail)
    if (current !== run) return
    clearTimeout(run.timer)
    listen(run, fail)
  } catch (e) {
    fail(
      {
        NotAllowedError:
          'Allow the microphone in site settings, then tap to retry.',
        OverconstrainedError:
          'Selected microphone unavailable. Choose System default in the audio test panel.',
        NotFoundError: 'Connect a microphone and try again.',
        NotReadableError: 'Close other microphone apps and retry.',
        NotSupportedError:
          'This browser does not support the required audio format.',
      }[e.name] ||
        'Speech could not load. Check your connection and free memory, then retry.',
    )
  }
}
$('setup').onsubmit = (e) => {
  e.preventDefault()
  const value = cleanName($('name').value)
  if (!value) {
    $('invalid').textContent = 'Use 2–32 English letters and up to three words.'
    return
  }
  if (name !== value) {
    alias = ''
    profile = []
  }
  name = value
  save()
  setup()
  start()
}
$('mic').onclick = () => (current ? stop() : start())
$('rename').onclick = () => {
  stop()
  setup(true)
  $('name').select()
}
$('cancel').onclick = () => setup()
$('reset').onclick = () => {
  stop()
  name = alias = device = ''
  profile = []
  controls = null
  accent = 'english'
  pitch = true
  $('device').value = ''
  save()
  setup()
}
$('clear').onclick = () => {
  $('text').value = ''
  $('text').focus()
}
$('copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText($('text').value)
    $('copy').textContent = 'Copied'
  } catch {
    $('text').select()
    $('notice').textContent =
      'Use your device’s Copy action on the selected text.'
  }
  setTimeout(() => ($('copy').textContent = 'Copy'), 1400)
}
$('teach').onclick = () => beginTraining(true)
$('test').onclick = () => beginTraining(false)
$('teachBulb').onclick = () => beginTraining(true, true)
function beginTraining(learning, bulbTraining = false) {
  current.bulbTraining = bulbTraining
  $('teachBulb').hidden = true
  current.phrases = []
  current.learning = learning
  current.patterns = []
  $('storeVoice').hidden = $('teach').hidden = true
  current.training = true
  current.cutoff = current.now
  current.resetDetector()
  current.samples = []
  $('count').textContent = ''
  $('test').hidden = $('accept').hidden = true
  $('training').hidden = false
  show('ACTIVE_LISTENING', 'Say only “' + name + '”, then pause.')
  if (bulbTraining) {
    show('ACTIVE_LISTENING', 'Teach both commands')
    $('heard').textContent =
      'Say “bulb on” three times, pausing a second each time. Then follow the prompt for “bulb off”. Only acoustic features are saved.'
    $('training').scrollIntoView({ block: 'nearest' })
    return
  }
  $('heard').textContent = learning
    ? 'Repeat the name three times with a full second of quiet between samples. Only acoustic features are saved if you choose Save.'
    : 'Commands and dictation are paused.'
}
$('finish').onclick = () => {
  $('teachBulb').hidden = false
  current.training = current.learning = false
  current.patterns = []
  $('teach').hidden = false
  current.cutoff = current.now
  current.resetDetector()
  current.pending = 0
  current.session = session(current)
  $('training').hidden = true
  $('test').hidden = false
}
$('accept').onclick = () => {
  if (!current?.candidate) return
  alias = current.candidate
  save()
  // The grammar is constructed at startup; rebuild it with the saved alias.
  stop()
  start()
}
$('storeVoice').onclick = () => {
  if (
    current?.learning &&
    current.bulbTraining &&
    current.patterns.length === 6
  ) {
    controls = current.controls = {
      on: current.patterns.slice(0, 3),
      off: current.patterns.slice(3),
    }
    save()
    $('forgetBulb').hidden = false
    $('finish').click()
    return
  }
  if (
    current?.learning &&
    !current.bulbTraining &&
    current.patterns.length === 3
  ) {
    profile = current.profile = current.patterns
    save()
    $('forgetVoice').hidden = false
    $('finish').click()
  }
}
$('forgetBulb').onclick = () => {
  controls = null
  if (current) {
    current.controls = null
    current.phrases = []
  }
  save()
  $('forgetBulb').hidden = true
}
$('forgetVoice').onclick = () => {
  profile = []
  if (current) current.profile = profile
  save()
  $('forgetVoice').hidden = true
}
async function refreshInputs() {
  try {
    const inputs = (await navigator.mediaDevices.enumerateDevices()).filter(
      (d) => d.kind === 'audioinput' && d.deviceId,
    )
    const choices = [
      new Option('System default', ''),
      ...inputs.map(
        (d, i) => new Option(d.label || 'Input ' + (i + 1), d.deviceId),
      ),
    ]
    if (device && !inputs.some((d) => d.deviceId === device))
      choices.push(new Option('Saved microphone', device))
    $('device').replaceChildren(...choices)
    $('device').value = device
  } catch {}
}
$('audio').ontoggle = () => {
  if ($('audio').open) refreshInputs()
  else $('result').textContent = ''
}
navigator.mediaDevices?.addEventListener?.('devicechange', refreshInputs)
for (const id of ['device', 'accent', 'pitch'])
  $(id).onchange = () => {
    const active = !!current
    if (active) stop()
    device = $('device').value
    accent = $('accent').value
    pitch = $('pitch').checked
    save()
    if (active) start()
  }
window.addEventListener('pagehide', () => {
  if (current) stop()
})
document.addEventListener('visibilitychange', () => {
  if (document.hidden && current)
    stop('Listening paused while away. Tap to restart.')
})
document.documentElement.style.setProperty(
  '--speed',
  config.transitionMs + 'ms',
)
setup()
if ('serviceWorker' in navigator) {
  navigator.serviceWorker
    .register('./sw.js')
    .then((reg) => {
      const update = () => {
        $('notice').textContent =
          'Update available. Copy notes, close all Assistance tabs and reopen.'
      }
      if (reg.waiting) update()
      reg.onupdatefound = () => {
        const worker = reg.installing
        worker.onstatechange = () => {
          if (
            worker.state === 'installed' &&
            navigator.serviceWorker.controller
          )
            update()
        }
      }
    })
    .catch(() => {
      $('notice').textContent = 'Offline storage unavailable.'
    })
}
