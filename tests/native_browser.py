"""Test browser API integration without using a real remote speech service."""
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from threading import Thread
from playwright.sync_api import sync_playwright, expect


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


server = ThreadingHTTPServer(("127.0.0.1", 0), Quiet)
Thread(target=server.serve_forever, daemon=True).start()
url = f"http://127.0.0.1:{server.server_port}/dist/"
try:
    with sync_playwright() as p:
        browser = p.chromium.launch(args=["--no-sandbox", "--no-proxy-server"])
        context = browser.new_context(service_workers="block")
        page = context.new_page()
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.add_init_script("""(() => {
          class MockSpeechRecognition {
            static available(){return Promise.resolve('available')}
            processLocally=false
            constructor(){window.mockSpeech=this;this.starts=0}
            start(){this.starts++;queueMicrotask(()=>this.onstart?.())}
            abort(){this.aborted=true}
            emit(text,final=true,confidence=.9,index=0,alternatives=[]){
              const result=[{transcript:text,confidence},...alternatives]
              result.isFinal=final
              const results=Array(index).fill(null).concat([result])
              this.onresult?.({resultIndex:index,results})
            }
          }
          for(const key of ['SpeechRecognition','webkitSpeechRecognition'])
            Object.defineProperty(window,key,{configurable:true,writable:true,value:MockSpeechRecognition})
          window.mockInstalled=true
        })();""")
        page.goto(url)
        assert page.evaluate("window.mockInstalled===true"), "Speech mock did not execute"
        page.fill("#name", "Raju")
        assert page.input_value("#setupEngine") == "device"
        page.click(".primary")
        expect(page.locator("#status")).to_contain_text("Waiting")
        assert page.evaluate("mockSpeech.starts===1 && mockSpeech.processLocally===true")
        def say(text,index,confidence=.9,final=True):
            page.evaluate("([text,final,confidence,index])=>mockSpeech.emit(text,final,confidence,index)",[text,final,confidence,index])
        def power(value):
            expect(page.locator("#power")).to_have_text(value)
        say("bulb on",0)
        power("OFF")
        say("Raju bulb on",1,final=False)
        power("OFF")
        say("Raju",1)
        expect(page.locator("#count")).to_contain_text("4")
        say("hello there",2)
        say("please bulb on and bulb off",3)
        power("ON")
        say("bulb off",4)
        power("ON")
        say("Raju bulb off then bulb on",5)
        power("OFF")
        say("Raju",6)
        page.wait_for_timeout(4200)
        say("bulb on",7)
        power("OFF")
        say("Raju do not turn on the light",8)
        power("OFF")
        say("Raju bulb on",9,.2)
        power("OFF")
        say("Raju bulb on",10)
        power("ON")
        say("Raju type bulb off",11)
        assert "bulb off" in page.input_value("#text").lower()
        power("ON")
        say("Raju type నాకు తెలుగు తెలుసు",12)
        assert "నాకు తెలుగు తెలుసు" in page.input_value("#text")
        say("Raju type मुझे हिंदी आती है",13)
        assert "मुझे हिंदी आती है" in page.input_value("#text")
        say("Raju bulb off చేయవద్దు",14)
        power("ON")
        page.evaluate("mockSpeech.onend()")
        for _ in range(100):
            if page.evaluate("mockSpeech.starts===2"):
                break
            page.wait_for_timeout(50)
        assert page.evaluate("mockSpeech.starts===2"), "Native speech did not restart"
        say("Raju bulb off",0)
        power("OFF")
        say("bulb on",1)
        power("OFF")
        say("Raju",2)
        page.wait_for_timeout(3700)
        say("bulb",3)
        page.wait_for_timeout(600)
        say("on",4)
        power("ON")
        say("Raju bulb off",5)
        power("OFF")
        assert page.evaluate("Object.keys(JSON.parse(localStorage.getItem('assistance:/dist/'))).sort().join(',')==='name,speechLang'")
        say("Raju bulb",6)
        say("Raju",7)
        say("off",8)
        power("OFF")
        say("bulb on",9)
        power("ON")
        say("Raju Raju bulb off",10)
        power("OFF")
        say("Raju bulb on",11)
        power("ON")
        page.evaluate("mockSpeech.emit('Raju bulb of',true,.9,12,[{transcript:'Raju bulb off',confidence:.85}])")
        power("OFF")
        page.click("#mic")
        assert page.evaluate("mockSpeech.aborted===true")
        say("Raju bulb on",2)
        power("OFF")
        page.reload()
        expect(page.locator("#setup")).to_be_hidden()
        expect(page.locator("#desk")).to_be_visible()
        expect(page.locator("#title")).to_have_text("Raju")
        assert page.input_value("#speechEngine")=="device"
        page.click("#mic")
        expect(page.locator("#status")).to_contain_text("Waiting")
        say("Raju bulb on",0)
        power("ON")
        say("Raju bulb off",1)
        power("OFF")
        page.click("#mic")
        assert not errors, errors
        print("On-device default, 4-second adaptive wake, first command wins, one action, expiry, storage and restart: PASS")
        context.close()
        browser.close()
finally:
    server.shutdown()
    server.server_close()
