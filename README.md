# Assistance

## Wake-first voice actions

Browser on-device speech is the default. If unsupported or the local language
pack is unavailable, the application tries local Whisper, then offline Vosk.
Remote browser speech is opt-in. All engines use pretrained recognition; no
voice training is required.

Say your assistant name, then begin one instruction within 4 seconds.
A recognized partial command may continue for 1.2 seconds after its last word,
with a hard limit of 8 seconds after wake. Audio activity extends the display
only; unrelated speech does not authorize a late-starting action. The first valid
bulb command in spoken order wins, even if the utterance contains both ON and
OFF. No further action is accepted until a fresh wake name. Unrelated speech
does not extend the window. Decoder results use audio capture times when
available; native Web Speech and Whisper word timing is estimated from speech
endpoints or utterance duration. Actual response time depends on recognition.

Ordinary speech is ignored in action mode. Say “Raju type ...” or enable Text
only for dictation. Other voice actions also consume one wake. Manual bulb
controls remain available. Only assistant name and language are saved in
localStorage. Engine, audio preferences, transcripts and diagnostic data are
session-only. The verified model cache remains available for offline use.
Legacy training data and obsolete settings are migrated away on startup.

## Testing

GitHub Actions verifies the application with a mocked on-device speech API,
actual English/multilingual Whisper inference, and real audio replay through
Vosk. Tests cover wake expiry, command order, one-action rearming, no-wake
rejection, language preservation and minimal preferences. Synthetic audio and
mocked API results are not proof of real-world voice accuracy.

## Wake reset and returning visits

The name is requested only on first setup or when explicitly changed. A saved
name opens the main dashboard directly; tap the microphone to begin a new
browser session. A fresh wake name discards the previous partial command and
starts a new four-second window, including repeated names in the same final
recognition result. Only one action is accepted per utterance. Common
misrecognitions such as “bulb of” are repaired only when a credible alternative
explicitly confirms the same OFF instruction. Conflicting alternatives remain
blocked. The offline replay uses a full named ON instruction for the baseline,
plus short named ON and OFF fixtures, rather than inferring a missing direction
from an unreliable short recording.
