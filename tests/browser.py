from fetch import recording

recording()
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from threading import Thread
from playwright.sync_api import sync_playwright, expect
from audio import synth
import os, time


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


server = ThreadingHTTPServer(("127.0.0.1", 0), Quiet)
Thread(target=server.serve_forever, daemon=True).start()
url = f"http://127.0.0.1:{server.server_port}/dist/"
synth("Alexa turn on the light", ".cache/command.wav")
for word in ["Alexa", "Bulb on", "Bulb off"]:
    synth(word, ".cache/" + word.replace(" ", "-") + ".wav")
with sync_playwright() as p:
    browser = p.chromium.launch(
        executable_path=os.getenv("CHROME"),
        args=[
            "--no-sandbox",
            "--no-proxy-server",
            "--disable-gpu",
            "--disable-software-rasterizer",
            "--use-fake-device-for-media-stream",
            "--use-fake-ui-for-media-stream",
        ],
    )
    print(browser.version, flush=True)
    context = browser.new_context(viewport={"width": 360, "height": 780})
    errors = []
    page = context.new_page()
    page.add_init_script("""(()=>{
      const original=AudioContext.prototype.createMediaStreamSource
      AudioContext.prototype.createMediaStreamSource=function(stream) {
        const source=original.call(this,stream)
        window.track=stream.getAudioTracks()[0]
        const input=this.createGain()
        const mute=this.createGain()
        mute.gain.value=0
        source.connect(mute).connect(input)
        window.play=async (path,duration)=>{
          const player=this.createBufferSource()
          player.buffer=await this.decodeAudioData(await fetch(path).then(r=>r.arrayBuffer()))
          player.connect(input)
          player.start(0,0,duration||player.buffer.duration)
        }
        return input
      }
      const worker=window.Worker
      window.Worker=class extends worker {
        constructor(...a){
          super(...a)
          this.addEventListener('message',({data})=>{
            if(data?.result?.text)console.log('ASR',JSON.stringify(data.result))
          })
        }
      }
    })()""")
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on(
        "console",
        lambda m: (
            print(m.text[:400], flush=True)
            if m.type == "error" or m.text.startswith("ASR")
            else None
        ),
    )
    page.goto(url)
    page.set_default_timeout(90000)
    page.wait_for_selector("#setup")
    page.evaluate("navigator.serviceWorker.ready")
    page.reload()
    assert page.evaluate("document.body.scrollWidth<=innerWidth")
    page.fill("#name", "  aLEXa ")
    page.select_option("#setupEngine", "offline")
    start = time.monotonic()
    page.click(".primary")
    page.wait_for_selector("body[data-state=STANDBY],body[data-state=ERROR_RECOVERY]")
    print(
        "Ready", time.monotonic() - start, page.inner_text("#help"), errors, flush=True
    )
    assert page.get_attribute("body", "data-state") == "STANDBY"
    assert page.evaluate("document.body.scrollWidth<=innerWidth")
    assert page.inner_text("#power") == "OFF"
    started = time.monotonic()
    page.evaluate("play('../.cache/test.wav',2.8)")
    page.wait_for_timeout(5200)
    assert page.input_value("#text") == "" and page.inner_text("#power") == "OFF"
    page.evaluate("play('../.cache/command.wav')")
    page.wait_for_selector(".lamp.lit", timeout=90000)
    print(
        "Recognized command",
        page.inner_text("#power"),
        "sequence seconds",
        time.monotonic() - started,
    )
    assert page.input_value("#text") == ""
    page.click("#audio summary")
    assert page.locator("#device").count() == 1
    assert page.evaluate("document.body.scrollWidth<=innerWidth")
    page.click("#teach")

    def capture(word, count):
        # Wait for the actual capture before switching command classes.
        for attempt in range(count):
            page.evaluate(f"play('../.cache/{word}.wav')")
            expected = attempt + 1 + (3 if word == "Bulb-off" else 0)
            final = expected == (3 if word == "Alexa" else 6)
            if final:
                page.wait_for_selector("#storeVoice", timeout=6000)
            else:
                expect(page.locator("#heard")).to_contain_text(
                    f"{expected} of ", timeout=6000
                )
            page.wait_for_timeout(550)
            print("Enrollment", page.inner_text("#heard"))

    capture("Alexa", 3)
    page.locator("#storeVoice").click(timeout=8000)
    page.evaluate("play('../.cache/Alexa.wav')")
    page.wait_for_timeout(2000)
    assert page.is_visible("#forgetVoice")
    page.click("#teachBulb")
    capture("Bulb-on", 3)
    capture("Bulb-off", 3)
    page.locator("#storeVoice").click(timeout=8000)
    assert page.is_visible("#forgetBulb")
    page.locator("#personalMode").check()
    page.evaluate("play('../.cache/Bulb-off.wav')")
    expect(page.locator("#power")).to_have_text("OFF", timeout=8000)
    page.wait_for_timeout(700)
    page.evaluate("play('../.cache/Bulb-on.wav')")
    expect(page.locator("#power")).to_have_text("ON", timeout=8000)
    page.click("#mic")
    page.route("**/*.tar.gz*", lambda route: route.abort())
    page.route("**/vosk.js", lambda route: route.abort())
    page.click("#mic")
    expect(page.locator("#notice")).to_contain_text("Lightweight bulb mode")
    page.evaluate("play('../.cache/Bulb-off.wav')")
    expect(page.locator("#power")).to_have_text("OFF", timeout=8000)
    page.wait_for_timeout(700)
    page.evaluate("play('../.cache/Bulb-on.wav')")
    expect(page.locator("#power")).to_have_text("ON", timeout=8000)
    page.unroute("**/*.tar.gz*")
    page.unroute("**/vosk.js")
    page.locator("#personalMode").uncheck()
    page.wait_for_selector("body[data-state=STANDBY]")
    page.click("#forgetVoice")
    page.click("#forgetBulb")
    assert page.evaluate(
        "!JSON.parse(localStorage.getItem('assistance:/dist/')).controls"
    )
    page.click("#audio summary")
    page.fill("#text", "Editable")
    page.click("#clear")
    assert page.input_value("#text") == ""
    page.click("#undo")
    assert page.input_value("#text") == "Editable"
    page.click("#redo")
    assert page.input_value("#text") == ""
    page.click("#commands summary")
    assert page.evaluate("document.body.scrollWidth<=innerWidth")
    page.click("#mic")
    assert page.evaluate("track.readyState==='ended'")
    from replay import replay
    replay(page)
    page.reload()
    assert page.input_value("#name") == "Raju"
    context.set_offline(True)
    page.reload()
    page.click(".primary")
    page.wait_for_selector("body[data-state=STANDBY],body[data-state=ERROR_RECOVERY]")
    print("Offline", page.inner_text("#help"), errors, flush=True)
    assert page.get_attribute("body", "data-state") == "STANDBY"
    page.click("#mic")
    page.click("#rename")
    page.fill("#name", "Jarvis")
    page.click(".primary")
    page.click("#mic")
    assert page.inner_text("#title") == "Jarvis"
    page.set_viewport_size({"width": 1280, "height": 800})
    assert page.evaluate("document.body.scrollWidth<=innerWidth")
    page.evaluate("""async()=>{
      for(let i=0;i<100;i++){
        const mic=document.getElementById('mic')
        mic.click()
        mic.click()
        if(mic.getAttribute('aria-pressed')!=='false')throw Error('Stop failed')
        await new Promise(r=>setTimeout(r,15))
      }
    }""")
    page.click("#reset")
    page.wait_for_selector("#setup")
    assert not errors, errors
    context.set_offline(False)
    native_context=browser.new_context()
    native_page=native_context.new_page()
    native_errors=[]
    native_page.on("pageerror", lambda e: native_errors.append(str(e)))
    native_page.add_init_script("""() => {
      window.SpeechRecognition=class {
        constructor(){window.speech=this}
        start(){queueMicrotask(()=>this.onstart?.())}
        abort(){}
        emit(text,final=true,confidence=.9){
          const result=[{transcript:text,confidence}]
          result.isFinal=final
          this.onresult?.({resultIndex:0,results:[result]})
        }
      }
    }""")
    native_page.goto(url)
    native_page.fill("#name","Raju")
    native_page.select_option("#setupEngine","browser")
    native_page.click(".primary")
    expect(native_page.locator("#status")).to_have_text("Listening")
    native_page.evaluate("speech.emit('please turn on the light', false)")
    expect(native_page.locator("#power")).to_have_text("OFF")
    native_page.evaluate("speech.emit('please turn on the light')")
    expect(native_page.locator("#power")).to_have_text("ON")
    native_page.evaluate("speech.emit('do not turn off the light')")
    expect(native_page.locator("#power")).to_have_text("ON")
    native_page.evaluate("speech.emit('could you switch off the bulb please')")
    expect(native_page.locator("#power")).to_have_text("OFF")
    native_page.evaluate("speech.emit('Raju bulb on')")
    expect(native_page.locator("#power")).to_have_text("ON")
    native_page.click("#mic")
    native_page.evaluate("speech.emit('bulb off')")
    expect(native_page.locator("#power")).to_have_text("ON")
    assert not native_errors, native_errors
    native_context.close()
    browser.close()
