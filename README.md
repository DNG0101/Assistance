# Assistance

A personal, English-language voice assistant for GitHub Pages. Speech processing runs in the browser. The first visit needs a connection for the app and a roughly 46 MB download including the model.

1. Enter a name such as **Alexa**, tap **Save and Continue** and allow microphone access. Wait for the wake prompt.
2. Say **“Alexa, turn on the light”**. Pause, then say **“Bulb off”**. Try **“Alexa, how are you?”** to dictate. The bulb is virtual.
3. After ten consecutive seconds without accepted speech, say the name again. The bulb stays as it was. Tap the microphone to stop at any time.
4. Use **Test my wake word** and say only the name. If the engine hears the same alternative three times, you can approve it as another wake phrase. Choose a distinctive name if recognition is inconsistent. **Change name** clears an earlier alias when the name changes.
5. Edit or copy the transcript before refreshing. A new page starts with a blank transcript, the light off and, for returning users, the microphone off until tapped.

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
  H --> I[Open vocabulary]
  H --> J[Constrained grammar]
  I --> K[Word timing and confidence]
  J --> K
  K --> L[Session and intent parser]
  L --> M[Editable text]
  L --> N[Virtual bulb]
```

```mermaid
flowchart TD
  A[Open] --> B{Saved name?}
  B -->|No| C[Name setup]
  B -->|Yes| D[Tap microphone]
  C --> E[Permission and model load]
  D --> E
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

The Web Audio graph requests mono audio, echo cancellation, noise suppression and gain control. A 95 Hz high-pass filter and 7.4 kHz low-pass filter precede 100 ms transferable PCM packets. A dynamic level gate keeps half a second of pre-roll and a trailing window for endpoint detection. Volume alone cannot wake the app. Vosk performs speech endpoint detection and word scoring. Only final results change the notes or bulb. A bounded audio backlog stops the session on severe overload.

One small English model supports both unrestricted words and a second grammar. Both receive speech in standby to preserve the beginning of a combined request. The constrained path can reinforce matching words and correct a low-confidence noun under strict alignment checks. A whole-utterance parser handles on/off variants and rejects extra words including negation. Recognition errors, especially dropped words or long pauses, can still change the meaning. No generative replies or physical devices.

The monotonic clock counts captured samples. A time map restores skipped silence. Eligibility uses the start of the next recognized utterance relative to the previous final word end. Exactly ten seconds is outside the window. The display uses partial progress and can lag or briefly show standby before slow final results arrive. The acoustic timestamps are estimates. Punctuation and capitalization use simple English rules. See site/config.js for the timeout, three confidence thresholds, capture settings and animation duration. All other behavior is fixed. Add new intents in site/session.js and handlers in site/app.js.

## Privacy and limitations

- Everyone within microphone range can activate the app. Speech including background voices is decoded locally during standby and discarded unless accepted. Fans, TV, similar voices and accents may cause misses or false activations. No biometric identification or voiceprints. Enrollment stores only an approved text alias.
- The page fetches same-origin files. GitHub receives ordinary web requests. The app sends no audio, notes or telemetry. The name and alias use localStorage. Forget preferences clears them. Browser site data controls can clear downloaded assets. The service worker checks build digests and lazily caches the model. Cache eviction or denied storage requires another online visit. Close open app tabs to activate updates.
- A browser shares origin storage with other projects on the same Pages hostname. Only host trusted projects there. Clipboard data goes to the system when copied.
- Hiding or leaving the tab stops capture. Locked screens, sleep, microphone changes, permission denial and memory pressure can interrupt use. Reopen and tap to restart. Web Locks prevent overlapping capture where available. No listening after the browser closes.
- English letters, up to three words, 2–32 characters. Names outside the model vocabulary may require an alias. This build uses US English. Indian English performance needs real speaker tests. Try complete phrases and pause between commands.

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

Final local run on 20 December 2026 passed 15/15 Node tests and the Chromium integration script. The artifact occupied 46,565,362 bytes including directory metadata. Startup took 21.8 s. The two-clip sequence took 15.57 s including the scheduled pause and playback. These are host-specific timings. The 100 cycles exercise immediate cancellation, not prolonged recording.
