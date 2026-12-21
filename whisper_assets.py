"""Bundle a pinned, quantized Whisper model and browser runtime for Pages."""
import hashlib
import json
import shutil
import subprocess
import tarfile
from pathlib import Path

REV = "587f87336f46d17831cc9a2539389bef5f082537"
MODEL = "Xenova/whisper-tiny.en"
MULTI_REV = "ce70c25689c3694faf5ec8206517cd53f0cfb03f"
MULTI_MODEL = "Xenova/whisper-tiny"
VERSION = "2.17.2"
BASE = "https://huggingface.co"
FILES = ("config.json", "generation_config.json", "preprocessor_config.json",
         "tokenizer.json", "tokenizer_config.json", "special_tokens_map.json",
         "added_tokens.json", "normalizer.json", "merges.txt", "vocab.json",
         "onnx/encoder_model_quantized.onnx", "onnx/decoder_model_merged_quantized.onnx")


def curl(url, target):
    subprocess.run(["curl", "-fsSL", "--retry", "3", "--retry-all-errors",
                    "--connect-timeout", "20", "--max-time", "240",
                    url, "-o", str(target)], check=True)


def verify(path, entry):
    if not path.is_file() or path.stat().st_size != entry["size"]:
        return False
    data = path.read_bytes()
    if entry.get("lfs"):
        return hashlib.sha256(data).hexdigest() == entry["lfs"]["oid"]
    return hashlib.sha1(f"blob {len(data)}\0".encode() + data).hexdigest() == entry["oid"]


def build_whisper(out):
    cache = Path(".cache/whisper")
    cache.mkdir(parents=True, exist_ok=True)
    target = out / "whisper"
    target.mkdir()
    # npm pack checks the registry package integrity; no dependency installation
    # or lifecycle scripts execute. Pin the exact published browser runtime.
    proc = subprocess.run(["npm", "pack", f"@xenova/transformers@{VERSION}",
                           "--ignore-scripts", "--json", "--pack-destination", str(cache),
                           "--cache", str(cache / "npm")], check=True, capture_output=True, text=True)
    archive = cache / json.loads(proc.stdout)[0]["filename"]
    with tarfile.open(archive) as tar:
        selected = [m for m in tar.getmembers() if m.isfile() and
                    (m.name == "package/LICENSE" or
                     m.name == "package/dist/transformers.min.js" or
                     (m.name.startswith("package/dist/ort-wasm") and m.name.endswith(".wasm")))]
        assert any(m.name.endswith("transformers.min.js") for m in selected)
        assert any(m.name.endswith("ort-wasm.wasm") for m in selected)
        for m in selected:
            (target / Path(m.name).name).write_bytes(tar.extractfile(m).read())
    # ONNX Runtime's own license, distributed alongside the browser bundle.
    proc = subprocess.run(["npm", "pack", "onnxruntime-web@1.14.0",
                           "--ignore-scripts", "--json", "--pack-destination", str(cache),
                           "--cache", str(cache / "npm")], check=True, capture_output=True, text=True)
    with tarfile.open(cache / json.loads(proc.stdout)[0]["filename"]) as tar:
        for m in tar.getmembers():
            if m.isfile() and m.name.lower().split("/")[-1] in ("license", "license.txt", "thirdpartynotices.txt"):
                (target / ("onnx-" + Path(m.name).name)).write_bytes(tar.extractfile(m).read())
    bundle_model(cache, target, MODEL, REV)
    bundle_model(cache / "multilingual", target, MULTI_MODEL, MULTI_REV)
    (target / "version.json").write_text(json.dumps({
        "runtime": VERSION, "models": {MODEL: REV, MULTI_MODEL: MULTI_REV}}))


def bundle_model(cache, target, model, revision):
    cache.mkdir(parents=True, exist_ok=True)
    entries = {}
    for folder in ("", "/onnx"):
        meta = cache / ("tree-onnx.json" if folder else "tree.json")
        if not meta.exists():
            part = meta.with_suffix(".part")
            curl(f"{BASE}/api/models/{model}/tree/{revision}{folder}", part)
            json.loads(part.read_text())
            part.replace(meta)
        entries.update({item["path"]: item for item in json.loads(meta.read_text()) if item["type"] == "file"})
    for name in FILES:
        entry = entries[name]
        path = cache / "model" / name
        path.parent.mkdir(parents=True, exist_ok=True)
        if not verify(path, entry):
            part = path.with_suffix(path.suffix + ".part")
            for attempt in range(2):
                curl(f"{BASE}/{model}/resolve/{revision}/{name}", part)
                if verify(part, entry):
                    part.replace(path)
                    break
            else:
                raise ValueError("Whisper asset failed integrity check: " + name)
        dest = target / "models" / model / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(path, dest)
