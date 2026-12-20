import { config } from './config.js'
import { cleanName, normalize, Session } from './session.js'
import { load, connect, reconcile } from './engine.js'

const $ = (id) => document.getElementById(id)
const key = 'assistance:' + location.pathname.replace(/index\.html$/, '')
let name = '',
  alias = '',
  current = null
try {
  const saved = JSON.parse(localStorage.getItem(key))
  name = cleanName(saved?.name || '')
  alias = normalize(saved?.alias || '')
} catch {}
function save() {
  try {
    if (name) localStorage.setItem(key, JSON.stringify({ name, alias }))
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
  $('test').hidden = $('training').hidden = true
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
    $('heard').textContent += 'Name recognized. Choose Done.'
    return
  }
  if (!cleanName(heard) || words.some((w) => w.conf < 0.6)) {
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
  $('test').hidden = false
  connect(
    run,
    (now, level) => {
      if (current !== run) return
      run.now = now
      $('level').value = level
      if (run.training) return
      const left = run.session.remaining(now)
      if (now < run.pending) {
        $('count').textContent = 'Hearing speech…'
        return
      }
      run.session.tick(now)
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
      if (run.training) return training(run, words)
      run.session.final(reconcile(words, hints))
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
      if (run.session.remaining(t) || run.pending >= t) run.pending = t + 2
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
    run.ctx = new AudioContext({ sampleRate: 16000 })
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
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation,
        noiseSuppression,
        autoGainControl,
      },
    })
    if (current !== run) return stream.getTracks().forEach((t) => t.stop())
    run.stream = stream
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
  if (name !== value) alias = ''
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
  name = alias = ''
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
$('test').onclick = () => {
  current.training = true
  current.cutoff = current.now
  current.samples = []
  $('count').textContent = ''
  $('test').hidden = $('accept').hidden = true
  $('training').hidden = false
  show('ACTIVE_LISTENING', 'Say only “' + name + '”, then pause.')
  $('heard').textContent = 'Commands and dictation are paused.'
}
$('finish').onclick = () => {
  current.training = false
  current.cutoff = current.now
  current.pending = 0
  current.session = session(current)
  $('training').hidden = true
  $('test').hidden = false
}
$('accept').onclick = () => {
  alias = current.candidate
  save()
  $('finish').click()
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
