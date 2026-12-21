// Only supported language selections can choose model IDs or decoder prompts.
export function whisperOptions(locale='en-IN'){
  if(locale==='te-IN')return {model:'Xenova/whisper-tiny',language:'telugu',label:'Telugu'}
  if(locale==='hi-IN')return {model:'Xenova/whisper-tiny',language:'hindi',label:'Hindi'}
  return {model:'Xenova/whisper-tiny.en',language:null,label:'English'}
}
export function whisperModel(model,language){
  if(model==='Xenova/whisper-tiny'&&['telugu','hindi','english'].includes(language))
    return {model,language}
  return {model:'Xenova/whisper-tiny.en',language:null}
}
