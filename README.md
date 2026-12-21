# Assistance

A personal, English-language voice assistant for GitHub Pages. Speech processing runs in the browser. The first visit needs a connection for the app and a roughly 46 MB download including the model.

1. Enter a name such as **Alexa**, tap **Save and Continue** and allow microphone access. Wait for the wake prompt.
2. Say **“Alexa, turn on the light”**. Pause, then say **“Bulb off”**. Try **“Alexa, how are you?”** to dictate. The bulb is virtual.
3. After ten consecutive seconds without accepted speech, say the name again. The bulb stays as it was. Tap the microphone to stop at any time.
4. Use **Test my wake word** and say only the name. If the engine hears the same alternative three times, you can approve it as another wake phrase. Choose a distinctive name if recognition is inconsistent. **Change name** clears an earlier alias when the name changes.
5. Edit or copy the transcript before refreshing. A new page starts with a blank transcript, the light off and, for returning users, the microphone off until tapped.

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

One selected model runs open vocabulary and constrained grammar recognition. Both paths receive speech during standby to preserve the beginning of a combined request. A bounded time join pairs final words regardless of callback order. Optional pitch correction maps grammar timestamps back onto the original clock. The parser considers word alignment, wake prefixes, scores, negation and contradictory on/off evidence before executing. The displayed score is a recognition heuristic, not a calibrated probability. No physical devices or generated replies.

The input gate checks periodicity, signal crossings and an adaptive noise estimate. The browser supplies noise suppression and echo cancellation where supported. Optional enrollment uses 20 ms normalized spectral features and dynamic time warping. Multiple examples must agree. Raw enrollment audio is discarded. Treat saved acoustic patterns as sensitive. They are for phrase matching, not identity authentication. The app may activate for another person, TV or playback.

The monotonic clock counts captured samples. A time map restores skipped silence. Eligibility uses the start of the next recognized utterance relative to the previous final word end. Exactly ten seconds is outside the window. The display uses partial progress and can lag or briefly show standby before slow final results arrive. The acoustic timestamps are estimates. Punctuation and capitalization use simple English rules. See site/config.js for the timeout, three confidence thresholds, capture settings and animation duration. All other behavior is fixed. Add new intents in site/session.js and handlers in site/app.js.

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

Wake and explicit command confidence thresholds are 0.50. Guarded edit similarity accepts some 50% near names; exact names and approved aliases take precedence. Split spellings such as `a lexa` can be joined when their tokens are contiguous. Partial wake candidates give provisional feedback without acting. The capture gate preserves more pre-roll and trailing audio, and accepts weaker voiced speech relative to its adaptive floor. A 10-second gap within a delayed decoder result still requires a new wake word. These heuristics do not imply 50% acoustic accuracy or Alexa-equivalent performance. Browser and human microphone testing remain necessary.

### Quiet speech and noisy commands

The microphone panel displays the raw input level, estimated noise floor and extra digital gain. The gain is automatic, limited to 32× and reduced for peaks. It can help a quiet microphone when the voice is distinguishable from room noise. It cannot separate nearby speakers or reconstruct audio the microphone did not capture.

The two local decoders compare word timestamps before restoring an omitted wake name or repairing a split name and a misheard command verb. If “bulb on” is unclear, say “Alexa, turn on the light” and pause. Use **Teach my voice** and the bulb training controls in your usual listening position.
