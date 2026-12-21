# Assistance

For English wake-name commands, select **Offline Vosk**. This is the default on a fresh visit. Returning users keep their previous engine. The first download is about 46 MB. Browser Web Speech may use the browser provider's servers and accepts direct commands. Select Offline Vosk for the ten-second wake window.

### Optional local improvements

- **Add Whisper for local dictation** reuses the English Transformers.js worker on GitHub Pages. Allow about 75 MB extra on first use. Vosk handles wake timing and clear commands. Whisper reviews eligible speech in order. The mean top-token probability must reach 50% and the transcript must agree with the first pass before it can replace text. This score does not measure real-world accuracy. The second pass cannot create edit commands. If it fails, Vosk continues. Up to 26 seconds of mono audio stay in a rolling memory buffer while this option runs. Stopping clears the buffer. Model files can be reused offline while cached.
- **Microphone & audio test → Teach full commands** asks for three examples each of the named on command, off command and an ordinary question. Pause for a second between examples. Select **Save voice pattern**. Spectral features stay in local browser storage. The question provides a comparison sample to help reject unrelated sounds. Conflicting directions and negative words veto a match. This does not authenticate the speaker. Delete the saved patterns in settings or change the name.
- Try an unrelated sentence and an unnamed command after ten seconds of silence. Check the heard words in the audio panel. Speech during an active window can become dictation. No recognizer guarantees perfect rejection.

### Getting started


1. Every opening shows the name screen. Enter **Raju** or another name, or keep the prefilled name. Tap **Save and Continue**, allow microphone access and wait for the wake prompt.
2. Say **“Raju bulb on”** and **“Raju bulb off”** to control the virtual light without changing your transcript. Say **“Raju what are you doing”** to append **raju what are you doing**.
3. After ten consecutive seconds without accepted speech, say the name again. The bulb stays as it was. Tap the microphone to stop at any time.
4. Use **Test my wake word** and say only the name. If the engine hears the same alternative three times, you can approve it as another wake phrase. Choose a distinctive name if recognition is inconsistent. **Change name** clears an earlier alias when the name changes.
5. Edit or copy the transcript before refreshing. A new page starts with a blank transcript, the light off and the microphone off until you continue.

## Choosing a listening mode

- **Keep the spoken name in notes** is on by default. Addressed notes use lowercase words, the chosen name and no automatic punctuation. When a recognizer splits the name from the following phrase, the name carries forward once for up to 0.85 seconds. Commands never write their wake word. Uncheck this option for automatic sentence formatting without the name. Follow-ups without a name still use sentence formatting.

- Select **Text only** to dictate commands as plain text. This also disables spoken editing. Uncheck it to restore voice actions. In normal mode, say “type bulb off” to write those words once.
- In **Microphone & audio test**, enable **Require trained wake pattern** after saving three name samples. Say your name for the assistant alone and wait for Listening. Say the command next. This mode rejects a spoken prefix alone as a way to open a session. It cannot authenticate a speaker. Both switches reset the listening window and apply to this tab until reload.
- If the input clips, move the microphone farther away. The app resets the listening window when a muted audio track resumes. A disconnected device requires a new microphone start.
- A conflicting edit or negative result cancels a pending clear. Confirm with a separate utterance before ten seconds pass. The transcript must still match what was visible at the prompt.

## Voice controls

Say your assistant name, then an instruction. Pause between commands. You can omit the name for the next ten seconds after a recognized phrase. Use **Voice commands** under the transcript as a quick reference.

| Say | Effect |
| --- | --- |
| Turn on the light, turn off the light, toggle the bulb, bulb status | Control the virtual light or display its state |
| Set brightness to fifty percent, increase brightness, decrease brightness | Change brightness, with zero switching the light off |
| Change bulb color to blue | Choose red, orange, yellow, blue, green, pink, purple, white or gold |
| Turn off after five minutes, cancel timer | Set or cancel one local countdown of up to an hour. Keep the page open |
| Type bulb on | Insert the literal words without operating the bulb |
| Stop dictation, start dictation | Pause or resume ordinary text entry. Commands still work |
| Delete last word, delete last sentence, undo, redo | Edit with up to 40 recent changes kept in memory |
| Clear the text box | Say “confirm clear” within ten seconds or “cancel”. Manual edits cancel confirmation |
| New line, new paragraph, comma, full stop, question mark | Format dictated text |
| Replace Monday with Tuesday | Replace the first match |
| Capital letters, small letters, normal case | Set capitalization for subsequent notes |
| Select all, copy text, read my text | Clipboard permissions and a local English speech synthesis voice may be required |
| Stop listening, disable microphone | Return to standby or release the microphone respectively |

The on-screen Undo and Redo controls also work with manual changes. Dictation and its history disappear on reload. During readback the app discards microphone input to avoid hearing its own voice. Readback ends in standby. Browser suspension can delay a timer. Use full commands if short forms are ambiguous. The bulb is a screen illustration only.

## If your voice is missed

1. Open **Microphone & audio test**. Select the correct input after permission is granted. Watch the level and queue. A flat signal suggests muted or incorrect input. A growing queue means processing cannot keep up. Close busy apps and try again. The open panel shows the latest decoded phrase, including standby speech. Close it to clear.
2. Use **Teach my voice**. Say only the name three times, leaving at least a second of silence after each. Follow the capture count and tap **Save voice pattern**. Try the name by itself and wait for Listening before giving a command. A trained name can independently wake the app when the dictionary misses it. **Test my wake word** still supports text aliases.
3. If short commands fail, select **Teach bulb on and off** in the audio panel. Say “bulb on” three times, then “bulb off” three times, following the prompts. Save both together. This is optional. The backup classifier needs evidence of a bulb command, a valid wake window and a clear difference between the two patterns. Ambiguous commands may need repeating. A complete “turn on the light” often works better.
4. Compare the US and Indian English models with the same speech. The Indian model adds about 38 MB only when selected. Its dictionary may miss names such as Alexa. Train a standalone wake pattern or switch back. If short commands still fail, compare the optional pitch adjustment on and off. It affects only the command decoder.
5. Delete individual patterns in the audio panel or use **Forget preferences**. Changing model, microphone or pitch restarts active capture. These controls are entirely local.

## Architecture

```mermaid
flowchart TD
  A[GitHub Actions] -->|Verified site| B[Pages]
  B --> C[Service worker and cache]
  C --> D[Browser UI]
  D -->|Permission| E[Microphone]
  E --> F[Filters and AudioWorklet]
  F --> G[Quiet detection and pre-roll]
  G --> H[Vosk WASM worker]
  G --> O[Optional acoustic matching]
  O --> L
  H --> I[Open vocabulary]
  H --> J[Lighting grammar]
  H --> Q[Short controls]
  Q --> K
  H --> P[Native-speed command check]
  P --> K
  I --> K[Word timing and confidence]
  J --> K
  K --> L[Session and intent parser]
  L --> M[Editable text]
  L --> N[Virtual bulb]
```

```mermaid
flowchart TD
  A[Open] --> C[Confirm or change assistant name]
  C --> E[Permission and model load]
  E --> F[Standby]
  F -->|Name at start| G[Listening]
  G --> H{Full command?}
  H -->|Yes| I[Set light]
  H -->|No| J[Append speech]
  I --> K[Wait for more]
  J --> K
  K -->|Speech within window| G
  K -->|Silence timeout| F
  E -->|Error| D
```

The Web Audio graph requests mono audio, echo cancellation, noise suppression and gain control. A 95 Hz high-pass filter and 7.4 kHz low-pass filter precede 100 ms transferable PCM packets. A dynamic level gate keeps up to 800 ms of pre-roll and a trailing window for endpoint detection. Volume alone cannot wake the app. Vosk performs speech endpoint detection and word scoring. Only final results change the notes or bulb. A bounded audio backlog stops the session on severe overload.

One selected model runs open vocabulary recognition, a lighting grammar, a short control grammar and a native-speed command and dictation check. All four paths receive speech during standby to preserve the beginning of a combined request. A bounded time join pairs final words regardless of callback order. Optional pitch correction maps grammar timestamps back onto the original clock. The parser considers word alignment, wake prefixes, scores, negation and contradictory on/off evidence before executing. The displayed score is a recognition heuristic, not a calibrated probability. No physical devices or generated replies.

The input gate checks periodicity, signal crossings and an adaptive noise estimate. The browser supplies noise suppression and echo cancellation where supported. Optional enrollment uses 20 ms normalized spectral features and dynamic time warping. Multiple examples must agree. Raw enrollment audio is discarded. Treat saved acoustic patterns as sensitive. They are for phrase matching, not identity authentication. The app may activate for another person, TV or playback.

The monotonic clock counts captured samples. A time map restores skipped silence. Eligibility uses the start of the next recognized utterance relative to the previous final word end. Exactly ten seconds is outside the window. The display uses partial progress and can lag or briefly show standby before slow final results arrive. The acoustic timestamps are estimates. Punctuation and capitalization use simple English rules. See site/config.js for the timeout, three confidence thresholds, capture settings and animation duration. Add new intents in site/session.js and handlers in site/app.js.

## Privacy and limitations

- Everyone within microphone range can activate the app. Speech including background voices is decoded locally during standby and discarded unless accepted. Fans, TV, similar voices and accents may cause misses or false activations. No speaker authentication. Voice patterns are saved only after explicit enrollment.
- The page fetches same-origin files. GitHub receives ordinary web requests. The app sends no audio, notes or telemetry. Preferences, selected device ID, approved alias and optional spectral patterns use localStorage. Forget preferences clears them. Browser site data controls can clear downloaded assets. The service worker checks build digests and lazily caches the model. Cache eviction or denied storage requires another online visit. Close open app tabs to activate updates.
- A browser shares origin storage with other projects on the same Pages hostname. Only host trusted projects there. Clipboard data goes to the system when copied.
- Hiding or leaving the tab stops capture. Locked screens, sleep, microphone changes, permission denial and memory pressure can interrupt use. Reopen and tap to restart. Web Locks prevent overlapping capture where available. No listening after the browser closes.
- English letters, up to three words, 2–32 characters. Names outside the model vocabulary may require an alias. US English is the default. Indian English performance needs real speaker tests. Try complete phrases and pause between commands.

## Build, test and deployment

On Ubuntu with Python 3.12, Node 22+, curl and common-licenses, use a virtual environment and run

```sh
python -m pip install -r requirements.txt
python -m playwright install --with-deps chromium --only-shell
node --test tests/session.test.mjs
python build.py
python tests/browser.py
python -m http.server 8000 --bind 127.0.0.1 --directory dist
```

Open http://127.0.0.1:8000/ in a browser. Set CHROME to select an existing Chromium executable. Serve **dist**, since site contains build-time hash markers. The workflow checks sources, downloads pinned and hashed speech inputs, repacks the model, verifies the application and publishes dist on successful main runs. Set Settings → Pages → Source to **GitHub Actions**. Pull requests only run verification. There is no runtime CDN or backend. See [dependency notices](THIRD_PARTY_NOTICES.md).

The [Pages limits](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits) include 1 GB published size, ten minutes for deployment and a soft 100 GB monthly transfer limit. At about 46.6 MB per cold download, roughly 2,100 full downloads approach that transfer limit. Cache reuse and compression affect actual traffic. The model is built into the artifact and stays out of Git history.

## Validation and browser support

- Local Node tests cover name validation, all requested command forms, negatives, standby, reactivation, dictation, stale results, 9.9/10/10.1 second gaps, a delayed minute-long segment and eight hours of simulated events. These are deterministic logic checks.
- The Chromium test uses a virtual microphone with a recorded Vosk numbers sample and synthesized English injected into Web Audio. It checks a 360 px viewport, saved name, editing, clearing, bulb action, microphone release, offline reload, renaming and rapid start cancellations. Test audio and automation stay out of the deployment.
- Chromium 131 headless on Linux loaded the local model and restarted offline. Early runs took 22–31 seconds to reach standby on a constrained test host. Full-phrase synthetic “Alexa turn on the light” worked. A separate short synthetic “Alexa bulb on” sample lost the last word during constrained decoding. Do not infer human accuracy or latency from these samples.
- Modern desktop Chrome and Edge are the primary targets. Android Chrome, Firefox and Safari/iOS need device testing for WebAssembly, AudioWorklet, 16 kHz contexts, microphone permissions, storage, installation and memory. No cross-browser pass is claimed. HTTPS or loopback is required.
- Outstanding measurements include strong Indian accents, television and real fan noise, a physical microphone endurance run, Bluetooth transitions, 100 complete model reloads, multiple real tabs, memory drift, frame rate, CPU, battery and subsecond reaction times. The thresholds are starting values. Vosk was selected for streaming, grammar support and compact packaging. Whisper, ONNX and dedicated wake engines have not been benchmarked head to head.

The expanded suite includes deterministic tests and Chromium checks for microphone selection controls, three name samples, six bulb samples, deletion, offline restart and rapid cancellation. Initial synthetic testing showed the Indian model could transcribe words while missing “Alexa”. Keep US English as the initial choice and evaluate the other model with your own voice. Prior timings above are historical. See the Actions logs for current run measurements.

### Wake sensitivity update

The minimum confidence is 50% inclusive for the spoken name, explicit commands and the average of the words being dictated. Bulb commands require both the device and direction to reach 50% individually. The microphone panel displays each of these scores alongside the average. An unclear direction cannot ride on a high average. Negation and competing directions at or above 50% still veto the action. Inferred edits, reconstructing a missing name, and splitting a single sound into two words retain stricter checks. A partial match can suggest a candidate. Live activation requires an exact or split name, an approved alias, matching decoder evidence or a trained pattern. Exact names and approved aliases take precedence. Split spellings such as `a lexa` can be joined when their tokens are contiguous. Partial wake candidates give provisional feedback without acting. The capture gate preserves more pre-roll and trailing audio, and accepts weaker voiced speech relative to its adaptive floor. A 10-second gap within a delayed decoder result still requires a new wake word. These heuristics do not imply 50% acoustic accuracy or Alexa-equivalent performance. Browser and human microphone testing remain necessary.

### Quiet speech and noisy commands

The microphone panel displays the raw input level, estimated noise floor and extra digital gain. The gain is automatic, limited to 32× and reduced for peaks. It can help a quiet microphone when the voice is distinguishable from room noise. It cannot separate nearby speakers or reconstruct audio the microphone did not capture.

The local decoders compare word timestamps before restoring an omitted wake name or repairing a split name and a misheard command verb. If “bulb on” is unclear, say “Alexa, turn on the light” and pause. Use **Teach my voice** and the bulb training controls in your usual listening position.


## Regression coverage

Run `node --test tests/session.test.mjs` for the unit suite, including the parameterized matrix in `tests/commands.mjs`. Five names, ten command forms, two directions and thirteen conditions yield 1,300 parser cases. These are generated token sequences, not recordings. They exercise timeouts, retries, contradictory evidence, negation and independent direction and appliance scores. The browser test exercises Web Audio, a recorded negative sample, speech synthesis fixtures, offline restart, training and editing controls. No test estimates a particular user's microphone accuracy.

The command parser keeps low-confidence directions from passing on the strength of the noun alone. If the decoders disagree on direction, say the full command again. Test with quiet and noisy recordings from the intended device and accent before relying on recognition. The system is not an identity check.


### Reproducible checks

Run the build and browser commands above. The workflow requires both the Node suite and the browser suite to succeed before publication. The new matrix combines eight names, three device nouns, two directions, ten word orders, three politeness forms and ten timing, literal and negation variants. It supplements the original 1,300 cases. A separate set of 1,000 seeded noise inputs checks the signal gate after calibration. These tests do not measure speech recognition accuracy.

The browser suite also runs tests/replay.py. It renders eighteen synthetic phrases across Alexa and Raju into 16 kHz packets at the capture boundary, waits for all decoder messages and checks both the lamp and the actual text box after each phrase. The earlier live Web Audio test still covers the worklet. All decoders share one Vosk model and can make correlated mistakes. Short-command recovery discards weak auxiliary directions below 0.50 and checks timing and agreement between recognizers. The mean word score describes the chosen words only.

For a real-room check, use fresh speech after training. Repeat each command in quiet, with a fan, and with nearby talking at multiple distances. Record missed wakes, wrong actions, literal-text errors, false wakes per idle hour and the delay to the visible result separately. Compare both English models. Avoid sharing other people's voices without consent.


### Wake-only recovery and upstream design references

The four local Vosk passes remain the production recognizers. When the full
decoder returns an empty final, two time-aligned constrained passes can now
recover an exact isolated wake name of at least four letters (both must score
at least 0.8). A recovered wake never executes a command. The existing 0.5
threshold for normal recognized words and the command conflict checks are
unchanged. Very short or out-of-vocabulary names should use voice enrollment.

Design references reviewed:
- [JSVoice](https://github.com/VoiceUI-js/JSVoice): distinguish provisional
  speech feedback from finalized intent and keep a clear listening state.
- [Whisper Web](https://github.com/xenova/whisper-web): local browser inference
  and asynchronous processing; a separate neural ASR model is not bundled.
- [TensorFlow.js Speech Commands](https://github.com/tensorflow/tfjs-models/tree/master/speech-commands):
  small-vocabulary recognition, personalized enrollment and rejection of unknown speech.
- [Sherpa-ONNX](https://github.com/k2-fsa/sherpa-onnx): separate keyword
  detection, voice activity and streaming recognition.
- [whisper.cpp](https://github.com/ggml-org/whisper.cpp): offline inference
  and resource-conscious deployment.

These are architectural references, not additional runtime dependencies.
No microphone audio is sent to an external service by this change. Actual
wake accuracy and false activation rates require real microphone recordings
across voices, environments and devices; synthetic regression tests are not
an accuracy guarantee.


### Personal bulb mode (direct acoustic command control)

If a custom name or pronunciation is difficult for the English speech model:
start the microphone, expand Microphone & audio test, choose Teach bulb on and
off, record three isolated examples of each command, and save. Enable Personal
bulb mode beside the bulb. Say the exact trained phrases separately, pausing
between them. No wake name or recognized text is required in this opt-in mode;
dictation and all other spoken commands are intentionally paused. Disable it
to return to ordinary wake-based operation. Only local acoustic fingerprints
are stored. Unknown or ambiguous sounds are ignored; the classifier is not a
speaker authentication system. A TV or another voice with similar acoustics may
activate the on-screen bulb. This is not a physical smart-home controller.

The ordinary mode also recovers complete, time-aligned power commands when
the general decoder returns no text, including named commands and pitch
adjustment disabled. Two agreeing passes must each meet 0.8 confidence unless
the narrow pass corroborates the same direction at the ordinary 0.5 threshold.
Negation, literal speech and opposite directions are rejected. No dictation is
invented from an empty final. The browser test now enrolls both commands and
checks direct ON/OFF transitions from PCM audio.

Design references: JSVoice command-mode separation; TensorFlow.js Speech
Commands personalized limited-vocabulary classification with unknown rejection;
Sherpa-ONNX separate keyword detection and decoder thresholds; Whisper Web
local asynchronous processing; whisper.cpp VAD/utterance-oriented command
recognition. These patterns are adapted to the existing Vosk and acoustic
template implementation, not imported neural models. Actual accuracy depends
on microphone quality, environment and representative enrollment samples.


### Lightweight model-free recovery

Quick voice setup beside the on-screen bulb can enroll commands directly
using the microphone and local acoustic features, without downloading or
initializing Vosk. Saving from this setup enables personal bulb mode. On
subsequent starts with personal mode enabled, the browser uses this smaller
audio-only pipeline. Disable personal mode to restart normal recognition.
The Test ON and Test OFF buttons isolate rendering/state problems from speech
recognition failures. The audio panel reports both acoustic distances when
a personal command is rejected; lower distance means a closer template,
not a calibrated probability. The normal model remains available and its
existing wake, dictation, safety and command checks remain in place.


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
microphone. Offline Vosk uses the app's device selector. Personalized training
remains optional. JSVoice and annyang informed the native lifecycle and command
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
files, and do not provide a universal accuracy guarantee. The existing
optional acoustic enrollment is retained but not required.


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
