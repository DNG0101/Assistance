// Explicit engine ordering: a failed engine is not retried in a loop.
// Browser service mode is the only mode allowed to use remote speech.
export function nextEngine(engine, reason) {
  if (['not-allowed','NotAllowedError','audio-capture','NotFoundError','NotReadableError','permission-denied'].includes(reason)) return null
  if (engine === 'browser' || engine === 'device') return 'whisper'
  if (engine === 'whisper') return 'offline'
  return null
}
export function resolveEngine(mode, recovery=false, personal=false) {
  if (personal) return 'personal'
  if (recovery === 'whisper') return 'whisper'
  if (recovery === true || recovery === 'offline') return 'offline'
  return mode === 'auto' ? 'whisper' : mode
}
