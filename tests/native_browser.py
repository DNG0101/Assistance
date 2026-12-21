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
            constructor(){window.mockSpeech=this;this.starts=0}
            start(){this.starts++;queueMicrotask(()=>this.onstart?.())}
            abort(){this.aborted=true}
            emit(text,final=true,confidence=.9,index=0){
              const result=[{transcript:text,confidence}]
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
        page.select_option("#setupEngine", "browser")
        page.click(".primary")
        expect(page.locator("#status")).to_have_text("Listening")
        assert page.evaluate("mockSpeech.starts===1")
        assert page.evaluate("mockSpeech.lang==='en-IN'")
        page.evaluate("mockSpeech.emit('please turn on the light', false)")
        expect(page.locator("#power")).to_have_text("OFF")
        page.evaluate("mockSpeech.emit('please turn on the light',true,.9,0)")
        expect(page.locator("#power")).to_have_text("ON")
        page.evaluate("mockSpeech.emit('do not turn off the light',true,.9,1)")
        expect(page.locator("#power")).to_have_text("ON")
        page.evaluate("mockSpeech.emit('could you switch off the bulb please',true,.9,2)")
        expect(page.locator("#power")).to_have_text("OFF")
        page.evaluate("mockSpeech.emit('Raju bulb on',true,.9,3)")
        expect(page.locator("#power")).to_have_text("ON")
        page.evaluate("mockSpeech.emit('bulb off',true,.2,4)")
        expect(page.locator("#power")).to_have_text("ON")
        page.evaluate("mockSpeech.emit('Raju what are you doing',true,.9,5)")
        assert "what are you doing" in page.input_value("#text").lower()
        page.evaluate("mockSpeech.emit('type bulb off',true,.9,6)")
        assert "bulb off" in page.input_value("#text").lower()
        expect(page.locator("#power")).to_have_text("ON")
        page.evaluate("mockSpeech.emit('Raju నాకు తెలుగు తెలుసు',true,.9,7)")
        assert "నాకు తెలుగు తెలుసు" in page.input_value("#text")
        page.evaluate("mockSpeech.emit('Raju मुझे हिंदी आती है',true,.9,8)")
        assert "मुझे हिंदी आती है" in page.input_value("#text")
        page.evaluate("mockSpeech.emit('Raju bulb off చేయవద్దు',true,.9,9)")
        expect(page.locator("#power")).to_have_text("ON")
        page.evaluate("mockSpeech.onend()")
        # Poll via the supported evaluate API, not wait_for_function's
        # string evaluator (blocked by the production CSP).
        for _ in range(100):
            if page.evaluate("mockSpeech.starts===2"):
                break
            page.wait_for_timeout(50)
        assert page.evaluate("mockSpeech.starts===2"), "Native speech did not restart"
        page.evaluate("mockSpeech.emit('bulb off')")
        expect(page.locator("#power")).to_have_text("OFF")
        page.click("#mic")
        assert page.evaluate("mockSpeech.aborted===true")
        page.evaluate("mockSpeech.emit('bulb on')")
        expect(page.locator("#power")).to_have_text("OFF")
        assert not errors, errors
        print("Browser Web Speech mock, final-only NLP, negation, confidence, restart and stop: PASS")
        context.close()
        browser.close()
finally:
    server.shutdown()
    server.server_close()
