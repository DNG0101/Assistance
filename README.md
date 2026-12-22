# Assistance

A GitHub Pages voice assistant with a virtual bulb, voice commands and dictation.
**Every recognition engine uses a pretrained model. There is no voice
enrollment, pronunciation calibration, personal classifier or sample collection.**

## Start

1. Enter your assistant name (2–32 English letters, up to three words).
2. Choose a recognition engine. Offline Vosk is the existing default.
3. Select Save and Continue, grant microphone permission, and speak.

Say “Raju bulb on”, “Raju bulb off”, or “Raju what are you doing”. Offline
Vosk uses the assistant name to open a ten-second listening window. Browser
speech and local Whisper support direct bulb commands. Say “type bulb off”
during an active session to dictate the phrase instead of executing it.

Browser Web Speech may transmit audio to the browser provider. Local Whisper,
Automatic private and Vosk keep inference on your device. Select the language
in the recognition settings. Offline Vosk is English only. Optional Vosk plus
Whisper review uses a second pretrained model, not voice training.

## Controls

The manual bulb ON/OFF buttons check the visual state independently of speech.
Voice commands support power, brightness, colors, timers, transcript editing,
dictation, copy, read aloud and a confirmation step before clearing notes.
The microphone panel displays device selection, audio levels, recognized words
and available confidence estimates. The 50% threshold applies to supported
scores; it is not a calibrated guarantee of recognition accuracy.

Previously stored voice profiles, command templates, enrollment aliases and
personal-mode flags are removed from browser preferences when the upgraded app
opens. Assistant name, engine, language, microphone and other ordinary settings
are preserved. No new training data is collected. Raw local audio is processed
in memory; the optional second pass retains only a bounded volatile window.
Notes disappear on refresh. Close old Assistance tabs and reopen to activate a
waiting service-worker update.

## Testing and deployment

GitHub Actions validates syntax, unit regressions, model digests, the native
speech adapter, real local Whisper inference, offline browser audio and
production deployment. The browser test verifies that enrollment controls
are absent, legacy training data is removed, and pretrained recognition works
immediately after upgrade. Synthetic audio fixtures are not evidence of
accuracy with every human speaker. Run `node --test tests/session.test.mjs`
and the Python browser tests against the generated `dist` directory.
No remote speech service is needed by automated tests.

### No-training browser Web Speech + NLP

Select Browser Web Speech API when saving the assistant name, or click
Start browser voice (no training). The native browser recognition API uses
English (India) by default, with other language options. The browser provider
may process microphone audio remotely; no API key is used or exposed. Choose
Browser on-device speech to request local browser recognition (requires an
installed language pack and browser support), or Offline Vosk to keep all
recognition local. A service/network error automatically switches to offline
Vosk with direct NLP bulb commands enabled. Permission errors stop listening
and provide instructions, instead of attempting to bypass permission.

The local rule-based NLP router recognizes complete natural-language power
requests including polite variants, synonyms, optional wake names and selected
Telugu commands. No examples need to be recorded. Final recognition results
only change the bulb, with negative/literal requests rejected. Other English
commands use the existing wake/session parser. Native recognition automatically
restarts after normal service endings, with bounded retries; stopping or
leaving the page cancels restarts. Browser mode uses the system/browser-selected
microphone. Offline Vosk uses the app's device selector.  JSVoice and annyang informed the native lifecycle and command
routing; the implementation is an independent adapter, not either npm library.
The native API mock in browser tests verifies the complete result-to-bulb
path, but cannot guarantee the browser vendor's live speech service accuracy.


### CI reliability and production deployment

Every push and pull request runs independent verification. Older tests are
not interrupted by newer commits. Unit tests, verified asset construction,
mocked native Web Speech integration and real PCM offline browser tests are
separate named steps for precise diagnosis. Pinned model downloads are cached
and SHA-256 checked; invalid or partial files are replaced. Production Pages
deployments alone are serialized, with a current-main check before publishing
to prevent a stale rerun overwriting the website. The production concurrency group uses `queue: max` to retain up to 100
pending deployment jobs, with `cancel-in-progress: false`. Superseded revisions
finish successfully without overwriting the latest site. GitHub can still cancel
jobs beyond the queue limit or due to manual cancellation or platform limits;
historical cancelled runs remain in Actions history. No failed tests are ignored. No remote speech
service is required for automated native API tests.


### Pretrained local Whisper recognition (no enrollment)

The additional Local Whisper AI engine uses the quantized Xenova/whisper-tiny.en
model through Transformers.js 2.17.2 in a dedicated module worker. The build
bundles the runtime, WASM and model at an immutable upstream revision. The
model files are checked against Git/LFS object digests; the service worker
verifies and lazily caches the resulting same-origin files. No microphone
audio is sent to Hugging Face or any external inference API. The first use
requires a substantial model/runtime download. The English model is separate from the multilingual model.
Offline Vosk is the default. Select Local Whisper AI when the browser
service misunderstands your voice. Vosk remains available as a fallback.

The local utterance buffer uses pre-roll, a speech qualification gate,
600 ms of endpoint silence and a bounded 12-second window. At most one
inference and two queued segments are retained; generation checks discard
stale results after reset. ON/OFF commands use the shared complete-utterance
NLP router. The browser engine also checks alternate hypotheses with polarity
and negation vetoes. No alternative can execute arbitrary transcript edits.

Upstream implementation references inspected:
- JSVoice CommandProcessor, CommandManager, VadPlugin and local-asr worker:
  separate command parsing, VAD, asynchronous model lifecycle.
- Whisper Web worker and AudioUtils: one reusable pipeline, quantization,
  worker messages, normalized PCM.
- TensorFlow.js speech-commands browser FFT recognizer/extractor: fixed audio
  windows, unknown/noise rejection and suppression of duplicate detections.
- Sherpa-ONNX streaming and keyword-spotter microphone examples: endpoint
  rules, sample-rate normalization, separate keyword/recognition decisions.
- whisper.cpp command, stream and WASM examples: guided command vocabulary,
  bounded windows, silence endpoints, local WASM and model portability.

Actual neural integration here is Whisper through Transformers.js; the
TensorFlow.js and Sherpa-ONNX models and whisper.cpp binary are not separately
bundled. They would duplicate audio/model compute, require additional model
files, and do not provide a universal accuracy guarantee. Voice enrollment has been removed entirely.


### Automatic engine recovery and stronger verification

Automatic private starts Whisper and falls back once to offline Vosk. Native
browser mode tries local Whisper if the browser service is unavailable, then
Vosk. Permission denial and unavailable microphones stop rather than retrying
indefinitely. Local modes never promote themselves to a remote speech service.
Explicit offline Vosk retains its original wake-word behavior, while recovery
uses direct power commands. Browser phrase biasing (when supported) prioritizes
the configured name and canonical bulb commands. Complete Telugu, Hindi and
Romanized variants are recognized by the local command parser; actual Telugu
and Hindi speech recognition can use the multilingual Whisper bundle or a compatible browser engine.

The real Whisper browser test now checks both the actual model transcription
and the full application microphone/PCM, endpoint, inference, NLP and visual
bulb state path for ON and OFF, without enrollment. It also verifies microphone
release on stop. The fixture uses synthetic recorded English audio rather than
a live human voice. This adapts JSVoice's hybrid fallback/circuit breaker
concept, Whisper Web's worker pipeline, TFJS's rejection rules, Sherpa's
endpoint approach and whisper.cpp's command mode without duplicating models.


### Multilingual local recognition and strict command recovery

The language selector now chooses the original English checkpoint for English,
or the separately pinned multilingual Xenova/whisper-tiny checkpoint for Hindi
and Telugu. Both are packaged by the build, loaded on demand, and run locally
with the same browser runtime. The multilingual quantized model adds roughly
61 MB of ONNX weights to the site (not to the English session download).
No audio is sent to an external inference service in local modes. Offline
Vosk remains an English-only fallback and is labeled accordingly. Actual
Hindi/Telugu accuracy varies with speech and model quality; the browser
regression verifies the multilingual model's actual English fixture inference,
not native-language speech accuracy.

Inspired by JSVoice phrase routing and Whisper.cpp guided commands, alternative
recognition now requires a complete canonical command shape and independent
polarity agreement, rather than allowing a device/direction mention to promote
ordinary conversation into a command. Mixed-script Telugu/Hindi phrases are
accepted only in bounded complete command forms. The worker limits generated
tokens and selects only known model identifiers and supported language prompts.
The same audio VAD, noise rejection, endpoint, bounded queues and resource
cleanup described above are retained.


### Scored English recognition and Unicode-safe dictation

Standalone English Whisper now uses the same greedy-token score estimator
already validated for the optional local second pass. Results below 0.5 are
rejected before command execution or transcription. The displayed token score
is an uncalibrated decoding heuristic, not a measured recognition accuracy.
Multilingual Whisper remains on its language-conditioned inference pipeline
without inventing confidence values. The browser engine also rejects credible
alternative hypotheses containing negated/literal power requests.

Browser and Whisper dictation preserve Unicode letters, combining marks,
numbers and contractions, including Hindi and Telugu. Their complete-utterance
NLP router is the sole power-command parser for these engines, preventing
a second ASCII-only parser from removing foreign-language context and
accidentally activating the bulb. English-only Vosk and its existing tests
are unchanged. Worker transfer failures are handled by the existing local
fallback chain.

The test suite checks Unicode text through the actual browser application with
mocked recognition events, mixed-script negation rejection, alternative vetoes,
and actual scored English Whisper inference through the microphone/endpoint/
NLP/visual bulb path. Native-language acoustic accuracy is not established by
these tests. Relevant upstream patterns: JSVoice command routing, Whisper Web
worker inference, TFJS confidence gating, Sherpa-ONNX endpoint/reset handling,
and whisper.cpp token-logprob command validation.
