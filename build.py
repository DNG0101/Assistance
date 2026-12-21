"""Build a self-contained Pages artifact from pinned, checked inputs."""

import gzip, base64, hashlib, json, re, shutil, subprocess, tarfile, zipfile
from pathlib import Path


def digest(data):
    return hashlib.sha256(data).hexdigest()


def get(name, url, checksum):
    path = Path(".cache") / name
    path.parent.mkdir(exist_ok=True)
    if path.exists() and digest(path.read_bytes()) == checksum:
        return path
    partial = path.with_suffix(path.suffix + ".part")
    try:
        for attempt in range(3):
            try:
                subprocess.run(
                    ["curl", "--retry", "3", "--retry-all-errors", "--connect-timeout", "20",
                     "--max-time", "180", "-fsSL", url, "-o", str(partial)], check=True
                )
                if digest(partial.read_bytes()) == checksum:
                    partial.replace(path)
                    return path
            except (OSError, subprocess.CalledProcessError):
                if attempt == 2:
                    raise
        raise ValueError(name + " failed verification")
    finally:
        partial.unlink(missing_ok=True)


out = Path("dist")
shutil.rmtree(out, ignore_errors=True)
shutil.copytree("site", out)
lib = get(
    "lib.tgz",
    "https://registry.npmjs.org/vosk-browser/-/vosk-browser-0.0.8.tgz",
    "fd16fc7e64c935d7a79cf07c8f67d84232b6485376a59144af8a234979a9a4b4",
)
model = get(
    "model.zip",
    "https://alphacephei.com/vosk/models/vosk-model-small-en-us-0.15.zip",
    "30f26242c4eb449f948e42cb302dd7a686cb29a3423a8367f99ff41780942498",
)
india = get(
    "india.zip",
    "https://alphacephei.com/vosk/models/vosk-model-small-en-in-0.4.zip",
    "20663dcac4d5cb783a579c54d98339344a688e4ec6e1b4a4b059fd1235454cc7",
)
uuid = get(
    "uuid.tgz",
    "https://registry.npmjs.org/uuid/-/uuid-9.0.0.tgz",
    "567f987accbdaf335dc77e9d387b296965dae6831e941b6bb29c0ba29c47634f",
)
(out / "uuid.txt").write_bytes(
    tarfile.open(uuid).extractfile("package/LICENSE.md").read()
)
shutil.copy("/usr/share/common-licenses/Apache-2.0", out / "Apache.txt")
shutil.copy("THIRD_PARTY_NOTICES.md", out)
# Use one integrity-checked compressed cache. Avoid a second, unverified
# extracted copy in global IDBFS, especially in private browsing.
source = tarfile.open(lib).extractfile("package/dist/vosk.js").read().decode()
match = re.search("WorkerFactory = createBase64WorkerFactory\\('([^']+)", source)
worker = base64.b64decode(match[1]).decode()
for old in [
    "this.Vosk.FS.mount(this.Vosk.IDBFS, {}, storagePath);",
    "return this.Vosk.syncFilesystem(true);",
    "return this.Vosk.syncFilesystem(false);",
]:
    assert worker.count(old) == 1
    worker = worker.replace(old, "")
(out / "speech-worker.js").write_text(worker)
source = re.sub(
    r"var WorkerFactory = createBase64WorkerFactory.*",
    "var WorkerFactory = function(){return new Worker(\x27speech-worker.js\x27)};",
    source,
)
(out / "vosk.js").write_text(source)
for archive, target in [(model, "english.tar.gz"), (india, "india.tar.gz")]:
    with zipfile.ZipFile(archive) as z, gzip.GzipFile(
        out / target, "wb", compresslevel=2, mtime=0
    ) as compressed, tarfile.open(fileobj=compressed, mode="w") as tar:
        for name in sorted(z.namelist()):
            if name.endswith("/"):
                folder = tarfile.TarInfo("model/" + name.split("/", 1)[1])
                folder.type = tarfile.DIRTYPE
                folder.mode = 0o755
                tar.addfile(folder)
                continue
            item = tarfile.TarInfo("model/" + name.split("/", 1)[1])
            item.size = z.getinfo(name).file_size
            tar.addfile(item, z.open(name))

from PIL import Image, ImageDraw

for size in (192, 512):
    icon = Image.new("RGB", (size, size), "#007465")
    draw = ImageDraw.Draw(icon)
    u = size // 64
    for x, h in zip(range(12, 53, 10), [3, 12, 20, 11, 3]):
        draw.rounded_rectangle(
            ((x - 2) * u, (32 - h) * u, (x + 2) * u, (32 + h) * u),
            radius=2 * u,
            fill="white",
        )
    icon.save(out / f"{size}.png")


from whisper_assets import build_whisper
build_whisper(out)


def sha(file):
    return digest((out / file).read_bytes())


if (out / "app.js").exists():
    for file in ["engine.js", "sw.js", "index.html"]:
        p = out / file
        p.write_text(
            p.read_text()
            .replace("INDIA_HASH", sha("india.tar.gz"))
            .replace("MODEL_HASH", sha("english.tar.gz"))
            .replace(
                "ENGINE_HASH", base64.b64encode(bytes.fromhex(sha("vosk.js"))).decode()
            )
        )
    files = {p.relative_to(out).as_posix(): digest(p.read_bytes())
             for p in sorted(out.rglob("*")) if p.is_file() and p != out / "sw.js"}
    sw = out / "sw.js"
    sw.write_text(
        sw.read_text()
        .replace("ASSET_MAP", json.dumps(files))
        .replace("BUILD_ID", digest((str(files) + sw.read_text()).encode())[:16])
    )
    assert sum(p.stat().st_size for p in out.rglob("*") if p.is_file()) < 250_000_000
