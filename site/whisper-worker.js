// Local inference only. All weights, tokenizer and WASM are same-origin.
import {pipeline,env} from './whisper/transformers.min.js'
import {whisperModel} from './whisper-options.js'
env.allowRemoteModels=false
env.allowLocalModels=true
env.useBrowserCache=false // the verified service worker owns the cache
env.localModelPath=new URL('./whisper/models/',import.meta.url).href
env.backends.onnx.wasm.wasmPaths=new URL('./whisper/',import.meta.url).href
env.backends.onnx.wasm.numThreads=1
env.backends.onnx.wasm.proxy=false
let model=null,loading=null,busy=false,language=null,selected=null
self.onmessage=async ({data})=>{
  try{
    if(data.type==='init'){
      const choice=whisperModel(data.model,data.language)
      if(selected && (selected!==choice.model||language!==choice.language))
        throw Error('Restart recognition to switch model or language')
      selected=choice.model
      language=choice.language
      loading??=pipeline('automatic-speech-recognition',selected,{
        quantized:true,progress_callback:p=>{
          if(p.status==='progress')self.postMessage({type:'progress',file:p.file,progress:p.progress})
        }
      })
      model=await loading
      self.postMessage({type:'ready'})
      return
    }
    if(data.type!=='audio'||busy||!model)return
    busy=true
    try{
      const result=await model(data.pcm,{chunk_length_s:20,stride_length_s:2,
        task:'transcribe',return_timestamps:false,
        ...(language?{language}:{}), max_new_tokens:128})
      self.postMessage({type:'result',id:data.id,text:result.text||''})
    }finally{busy=false}
  }catch(error){
    self.postMessage({type:'error',id:data.id,message:String(error?.message||error)})
  }
}
