from pathlib import Path
import hashlib, subprocess


def recording():
    path = Path(".cache/test.wav")
    expected = "dcfea5712c43a43ba7ae8083afb39d36993e5a69c46e88b68aaa72b65cb615bb"
    if not path.exists():
        subprocess.run(
            [
                "curl",
                "-fsSL",
                "--retry",
                "3",
                "https://raw.githubusercontent.com/alphacep/vosk-api/master/python/example/test.wav",
                "-o",
                str(path),
            ],
            check=True,
        )
    if hashlib.sha256(path.read_bytes()).hexdigest() != expected:
        raise ValueError("Unexpected sample recording")
