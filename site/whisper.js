import {UtteranceBuffer} from './utterance.js'
import {SpeechLevel} from './acoustic.js'
import {captureInput,pcm16k} from './engine.js'
// One in-flight inference and at most two queued utterances; no stale results
// after stopping, changing engine or clearing a speech session.
export async function connectWhisper(run,{onReady,onFrame,onText,onStatus,onError}){
  const worker=run.whisperWorker=new Worker(new URL('./whisper-worker.js',import.meta.url),{type:'module'})
  const detector=new UtteranceBuffer(), level=new SpeechLevel()
  let frames=0,seq=0,active=null,queue=[],timer=null,closed=false,generation=0,ready=false
  const dispose=()=>{
    if(closed)return
    closed=true
    clearTimeout(timer)
    worker.terminate()
    queue=[]
    active=null
  }
  run.whisperStop=dispose
  run.abort.signal.addEventListener('abort',dispose,{once:true})
  run.resetDetector=()=>{generation++;queue=[];detector.reset()}
  const fail=msg=>{if(!closed){dispose();onError(msg)}}
  const drain=()=>{
    if(closed||!ready||active||!queue.length)return
    active=queue.shift()
    timer=setTimeout(()=>fail('Whisper inference timed out'),45000)
    const {pcm,id}=active
    // English uses the already-tested scored greedy decoder. Multilingual
    // retains the language-conditioned pipeline and reports no fake score.
    try {
      worker.postMessage({type:'audio',id,pcm,review:!run.whisperOptions?.language},[pcm.buffer])
    } catch(e) {fail(e.message||'Whisper audio transfer failed')}
  }
  worker.onerror=e=>fail(e.message||'Whisper worker failed')
  worker.onmessageerror=()=>fail('Whisper message could not be decoded')
  worker.onmessage=({data})=>{
    if(closed)return
    if(data.type==='progress'){onStatus('Loading AI model · '+Math.round(data.progress||0)+'%');return}
    if(data.type==='error'){fail(data.message);return}
    if(data.type==='ready'){
      clearTimeout(timer);ready=true;onReady();return
    }
    if(data.type==='result'&&active?.id===data.id){
      clearTimeout(timer)
      const item=active;active=null
      // Ignore common non-speech annotations; never route a model-generated
      // music/silence marker as a command or transcript.
      const text=String(data.text||'').trim()
      if(item.generation===generation&&!run.muted&&!run.reading&&item.start>=run.cutoff&&
         text&&!/^(?:\[[^\]]+\]|\([^()]+\)|[♪♫\s]+)$/.test(text))
        onText(text,item.start,item.end,Number.isFinite(data.confidence)?data.confidence:undefined)
      drain()
    }
  }
  const capture=captureInput(run)
  capture.onprocessorerror=()=>fail('Audio capture failed')
  capture.port.onmessage=({data})=>{
    if(closed)return
    const pcm=pcm16k(data),info=level.process(pcm),now=++frames/10
    onFrame(now,Math.min(1,Math.sqrt(info.rms)*2.8),info)
    if(!ready||run.muted||run.reading){detector.reset();return}
    const segment=detector.add(pcm,now,info.above,info.speech)
    if(!segment||segment.start<run.cutoff)return
    if(queue.length>=2){onStatus('AI busy. Pause briefly and repeat the command.');return}
    queue.push({...segment,id:++seq,generation})
    onStatus('Recognizing speech locally…')
    drain()
  }
  timer=setTimeout(()=>fail('Whisper model load timed out'),150000)
  worker.postMessage({type:'init',model:run.whisperOptions?.model,language:run.whisperOptions?.language})
}
