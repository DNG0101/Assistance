"""Fixed audio packets through the shipped browser decoders and DOM."""
from audio import synth


def replay(page):
    clips = [
        ("Bulb on", "OFF", ""),
        ("Alexa, bulb on", "ON", ""),
        ("Bulb off", "ON", ""),
        ("Alexa, do not turn off the light", "ON", ""),
        ("Alexa turn off the light", "OFF", ""),
        ("Alexa turn on the light", "ON", ""),
        ("Alexa turn off the light", "OFF", ""),
    ]
    page.add_init_script("""(()=>{
      const WorkerBase=window.Worker
      window.Worker=class extends WorkerBase{
        constructor(...args){
          super(...args)
          this.addEventListener('message',e=>{
            if(['partialresult','result'].includes(e.data?.event)) window.done++
          })
          window.sent=window.done=0
        }
        postMessage(msg,...args){
          if(msg.action==='audioChunk')window.sent++
          return super.postMessage(msg,...args)
        }
      }
      const Base = AudioWorkletNode
      window.AudioWorkletNode=class extends Base {
        constructor(...args){
          super(...args)
          const ctx=args[0]
          const port=this.port
          // Replace live input at the worklet boundary. Keep decoder time
          // independent of the runner's CPU speed and OS scheduling.
          Object.defineProperty(this,'port',{value:{close:()=>port.close()}})
          window.inject=async path=>{
            const wav=await ctx.decodeAudioData(await (await fetch(path)).arrayBuffer())
            const size=Math.ceil(wav.length/1600)*1600+48000
            const render=new OfflineAudioContext(1,size,16000)
            const src=render.createBufferSource()
            src.buffer=wav
            const hi=render.createBiquadFilter(),lo=render.createBiquadFilter()
            hi.type='highpass';hi.frequency.value=95
            lo.type='lowpass';lo.frequency.value=7400
            src.connect(hi).connect(lo).connect(render.destination)
            src.start(.4)
            const data=(await render.startRendering()).getChannelData(0)
            for(let i=0;i<size;i+=1600)this.port.onmessage({data:data.slice(i,i+1600)})
          }
        }
      }
    })()""")
    check_clips(page, "Alexa", clips)
    check_clips(page, "Raju", [
        ("Raju turn on the light", "ON", ""),
        ("Bulb off", "ON", ""),
        ("Raju bulb off", "OFF", ""),
        ("Raju what are you doing", "OFF", ""),
        ("Raju, bulb on", "ON", ""),
        ("Raju, bulb off", "OFF", ""),
    ])


def check_clips(page, name, clips):
    page.reload()
    if page.locator("#desk").is_visible():
        page.click("#rename")
    page.wait_for_selector("#setup")
    page.fill("#name", name)
    page.select_option("#setupEngine","offline")
    page.click(".primary")
    page.wait_for_selector("body[data-state=STANDBY]")
    page.click("#audio summary")
    failures=[]
    for i,(phrase,power,notes) in enumerate(clips):
        synth(phrase, f".cache/replay{i}.wav")
        page.evaluate("document.getElementById('result').textContent=''")
        page.evaluate(f"inject('../.cache/replay{i}.wav')")
        page.evaluate("""async()=>{
           for(let i=0;i<600 && done<sent;i++)await new Promise(r=>setTimeout(r,50))
        }""")
        assert page.evaluate("window.sent>0 && window.sent===window.done")
        page.wait_for_timeout(300)
        actual=page.inner_text("#power"),page.input_value("#text")
        detail=page.inner_text("#result")
        print("REPLAY",phrase,actual,detail,flush=True)
        if actual!=(power,notes):
            failures.append((phrase,actual,(power,notes)))
    page.click("#mic")
    assert not failures,failures
