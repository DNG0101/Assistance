// Aggregate rendering quanta into 100 ms mono packets. Keep pauses in
// the stream so decoder times stay aligned with the monotonic audio clock.
class Capture extends AudioWorkletProcessor {
  constructor() {
    super()
    this.frame = new Float32Array(Math.round(sampleRate / 10))
    this.offset = 0
  }
  process(inputs) {
    const channel = inputs[0][0]
    if (channel)
      for (const sample of channel) {
        this.frame[this.offset++] = sample
        if (this.offset === this.frame.length) {
          this.port.postMessage(this.frame, [this.frame.buffer])
          this.frame = new Float32Array(Math.round(sampleRate / 10))
          this.offset = 0
        }
      }
    return true
  }
}
registerProcessor('capture', Capture)
