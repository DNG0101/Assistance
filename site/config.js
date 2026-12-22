const minimumConfidence = 0.5
export const config = Object.freeze({
  silenceSeconds: 10, // legacy parser tests
  commandWindowSeconds: 4,
  commandTailSeconds: 1.2,
  commandMaxSeconds: 8,
  wakeConfidence: minimumConfidence,
  wakeSimilarity: 0.5,
  commandConfidence: minimumConfidence,
  dictationConfidence: minimumConfidence,
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
  transitionMs: 300,
})
