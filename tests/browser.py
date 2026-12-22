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
    # No enrollment controls or voice samples are needed on any start.
    assert page.locator("#teach,#teachNamed,#teachBulb,#quickBulb,#personalMode,#patternOnly,#storeVoice").count() == 0
    # Same-turn restart must wait for the old microphone lock to release.
    page.evaluate("""() => {
      const mic = document.getElementById('mic')
      mic.click()
      mic.click()
    }""")
    page.wait_for_selector("body[data-state=STANDBY],body[data-state=ERROR_RECOVERY]")
    assert page.get_attribute("body","data-state") == "STANDBY", page.inner_text("#help")
    # Simulate upgrading a previously enrolled installation.
    page.click("#mic")
    page.evaluate("""() => {
      const key='assistance:/dist/'
      const prefs=JSON.parse(localStorage.getItem(key))
      Object.assign(prefs,{profile:[[1]],controls:{on:[[1]],off:[[2]]},
        named:{on:[[1]],off:[[2]],other:[[3]]},personalMode:true,alias:'wrongname'})
      localStorage.setItem(key,JSON.stringify(prefs))
    }""")
    page.reload()
    assert page.input_value("#name") == "Alexa"
    expect(page.locator("#setup")).to_be_hidden()
    expect(page.locator("#desk")).to_be_visible()
    assert page.input_value("#speechEngine") == "device"
    page.select_option("#speechEngine","offline")
    assert page.evaluate("""() => {
      const prefs=JSON.parse(localStorage.getItem('assistance:/dist/'))
      return ['profile','controls','named','personalMode','alias'].every(key=>!(key in prefs))
    }""")
    page.click("#mic")
    page.wait_for_selector("body[data-state=STANDBY]")
    page.evaluate("play('../.cache/command.wav')")
    expect(page.locator("#power")).to_have_text("ON",timeout=90000)
    assert page.locator("#teach,#teachNamed,#teachBulb,#quickBulb,#personalMode,#patternOnly,#storeVoice").count() == 0
    print("No enrollment UI; legacy voice data migrated; immediate pretrained recognition: PASS",flush=True)
    page.click("#audio summary")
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
    expect(page.locator("#setup")).to_be_hidden()
    page.select_option("#speechEngine","offline")
    page.click("#mic")
    page.wait_for_selector("body[data-state=STANDBY],body[data-state=ERROR_RECOVERY]")
    print("Offline", page.inner_text("#help"), errors, flush=True)
    assert page.get_attribute("body", "data-state") == "STANDBY"
    page.click("#mic")
    page.click("#rename")
    page.fill("#name", "Jarvis")
    page.select_option("#setupEngine","offline")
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
    browser.close()
