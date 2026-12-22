"""Run the genuine packaged Whisper model, without any external audio API."""
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from threading import Thread
from playwright.sync_api import sync_playwright, expect
from audio import synth


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


synth("Please turn on the light.", ".cache/whisper-test.wav")
synth("Please turn off the light.", ".cache/whisper-off.wav")
synth("Raju, please turn on the light.", ".cache/whisper-named-on.wav")
synth("Raju, please turn off the light.", ".cache/whisper-named-off.wav")
server = ThreadingHTTPServer(("127.0.0.1", 0), Quiet)
Thread(target=server.serve_forever, daemon=True).start()
url = f"http://127.0.0.1:{server.server_port}/dist/"
try:
    with sync_playwright() as p:
        browser = p.chromium.launch(args=["--no-sandbox", "--no-proxy-server",
                                         "--use-fake-device-for-media-stream",
                                         "--use-fake-ui-for-media-stream"])
        context = browser.new_context(service_workers="block")
        page = context.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(url)
        transcribe = """async options => {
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
              if(data.type==='ready')worker.postMessage({type:'audio',id:1,pcm,review:options.review},[pcm.buffer])
              if(data.type==='result')finish(resolve,options.review?data:data.text)
              if(data.type==='error')finish(reject,Error(data.message))
            }
            worker.postMessage({type:'init',...options})
          })
        }"""
        result = page.evaluate(transcribe, {})
        print("Whisper real PCM transcription:", repr(result), flush=True)
        assert isinstance(result, str) and result.strip(), "Whisper returned no text"
        assert page.evaluate("""async text => (await import('./native.js')).nlpPower(text) === true""", result)
        review = page.evaluate(transcribe, {"review": True})
        assert 0.5 <= review["confidence"] <= 1, review
        assert page.evaluate("""async text => (await import('./native.js')).nlpPower(text) === true""", review["text"])
        print("English scored Whisper second pass verified", flush=True)
        multilingual = page.evaluate(transcribe, {"model": "Xenova/whisper-tiny", "language": "english"})
        print("Multilingual Whisper real PCM transcription (English fixture):", repr(multilingual), flush=True)
        assert page.evaluate("""async text => (await import('./native.js')).nlpPower(text) === true""", multilingual)
        assert not errors, errors
        context.close()
        # Genuine model + real PCM through the actual application capture path.
        context = browser.new_context(service_workers="block", permissions=["microphone"])
        page = context.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.add_init_script("""(() => {
          const original = AudioContext.prototype.createMediaStreamSource
          AudioContext.prototype.createMediaStreamSource = function(stream) {
            window.whisperTrack=stream.getAudioTracks()[0]
            const source=original.call(this,stream)
            const mute=this.createGain(), input=this.createGain()
            mute.gain.value=0
            source.connect(mute).connect(input)
            window.playWhisper=async path=>{
              const player=this.createBufferSource()
              player.buffer=await this.decodeAudioData(await fetch(path).then(r=>r.arrayBuffer()))
              player.connect(input)
              player.start(.1+this.currentTime)
            }
            return input
          }
        })()""")
        page.goto(url)
        page.set_default_timeout(180000)
        page.fill("#name","Raju")
        page.select_option("#setupEngine","auto")
        page.click(".primary")
        expect(page.locator("#notice")).to_contain_text("Local Whisper AI",timeout=180000)
        expect(page.locator("#power")).to_have_text("OFF")
        page.evaluate("playWhisper('../.cache/whisper-test.wav')")
        expect(page.locator("#result")).to_contain_text("token score",timeout=90000)
        expect(page.locator("#power")).to_have_text("OFF")
        page.wait_for_timeout(900)
        page.locator("#result").evaluate("(node)=>node.textContent=''")
        page.evaluate("playWhisper('../.cache/whisper-named-on.wav')")
        expect(page.locator("#result")).to_contain_text("token score",timeout=90000)
        print("Named ON transcript:",page.inner_text("#result"),"Help:",page.inner_text("#help"),flush=True)
        expect(page.locator("#power")).to_have_text("ON",timeout=15000)
        expect(page.locator("#result")).to_contain_text("token score")
        print("Whisper scored PCM → microphone capture → VAD → NLP → ON: PASS",flush=True)
        page.wait_for_timeout(900)
        page.evaluate("playWhisper('../.cache/whisper-off.wav')")
        page.wait_for_timeout(4500)
        expect(page.locator("#power")).to_have_text("ON")
        page.locator("#result").evaluate("(node)=>node.textContent=''")
        page.evaluate("playWhisper('../.cache/whisper-named-off.wav')")
        expect(page.locator("#result")).to_contain_text("token score",timeout=90000)
        print("Named OFF transcript:",page.inner_text("#result"),"Help:",page.inner_text("#help"),flush=True)
        expect(page.locator("#power")).to_have_text("OFF",timeout=15000)
        expect(page.locator("#result")).to_contain_text("token score")
        print("Whisper scored PCM → microphone capture → VAD → NLP → OFF: PASS",flush=True)
        page.click("#mic")
        assert page.evaluate("whisperTrack.readyState==='ended'")
        assert not errors, errors
        context.close()
        browser.close()
finally:
    server.shutdown()
    server.server_close()
