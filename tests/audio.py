from pathlib import Path
from ctypes import CFUNCTYPE, c_int, c_void_p, string_at
import espeakng_loader as loader
import wave

lib = loader.load_library()
rate = lib.espeak_Initialize(2, 0, str(Path(loader.get_data_path()).parent).encode(), 0)
samples = []


@CFUNCTYPE(c_int, c_void_p, c_int, c_void_p)
def receive(data, n, events):
    if data and n:
        samples.append(string_at(data, n * 2))
    return 0


lib.espeak_SetSynthCallback(receive)


def synth(text, path, voice="en-us", speed=145):
    samples.clear()
    assert lib.espeak_SetVoiceByName(voice.encode()) == 0
    lib.espeak_SetParameter(1, speed, 0)
    raw = text.encode()
    assert lib.espeak_Synth(raw, len(raw) + 1, 0, 1, 0, 1, None, None) == 0
    with wave.open(path, "wb") as f:
        f.setparams((1, 2, rate, 0, "NONE", ""))
        f.writeframes(b"".join(samples))


if __name__ == "__main__":
    synth("Alexa, bulb on.", "/tmp/bulb.wav")
