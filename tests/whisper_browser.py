"""Run the genuine packaged Whisper model, without any external audio API."""
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from threading import Thread
from playwright.sync_api import sync_playwright
from audio import synth


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


synth("Please turn on the light.", ".cache/whisper-test.wav")
server = ThreadingHTTPServer(("127.0.0.1", 0), Quiet)
Thread(target=server.serve_forever, daemon=True).start()
url = f"http://127.0.0.1:{server.server_port}/dist/"
try:
    with sync_playwright() as p:
        browser = p.chromium.launch(args=["--no-sandbox", "--no-proxy-server"])
        context = browser.new_context(service_workers="block")
        page = context.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(url)
        result = page.evaluate("""async () => {
          const ctx = new OfflineAudioContext(1,16000,16000)
          const wav = await ctx.decodeAudioData(await fetch('../.cache/whisper-test.wav').then(r=>r.arrayBuffer()))
          const render = new OfflineAudioContext(1,Math.ceil(wav.duration*16000)+8000,16000)
          const source = render.createBufferSource()
          source.buffer=wav
          source.connect(render.destination)
          source.start(.15)
          const pcm=(await render.startRendering()).getChannelData(0)
          const worker=new Worker('./whisper-worker.js',{type:'module'})
          return await new Promise((resolve,reject)=>{
            const timer=setTimeout(()=>{worker.terminate();reject(Error('Whisper smoke timeout'))},240000)
            const finish=(fn,v)=>{clearTimeout(timer);worker.terminate();fn(v)}
            worker.onerror=e=>finish(reject,Error(e.message))
            worker.onmessage=({data})=>{
              if(data.type==='ready')worker.postMessage({type:'audio',id:1,pcm},[pcm.buffer])
              if(data.type==='result')finish(resolve,data.text)
              if(data.type==='error')finish(reject,Error(data.message))
            }
            worker.postMessage({type:'init'})
          })
        }""")
        print("Whisper real PCM transcription:", repr(result), flush=True)
        assert isinstance(result, str) and result.strip(), "Whisper returned no text"
        assert not errors, errors
        context.close()
        browser.close()
finally:
    server.shutdown()
    server.server_close()
