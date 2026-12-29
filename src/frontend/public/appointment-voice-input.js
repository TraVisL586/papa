class AppointmentVoiceInput extends AudioWorkletProcessor {
  constructor() {
    super()
    this.buffer = new ArrayBuffer(2048)
    this.samples = new DataView(this.buffer)
    this.offset = 0
  }

  process(inputs) {
    for (const sample of inputs[0]?.[0] ?? []) {
      const bounded = Math.max(-1, Math.min(1, sample))
      this.samples.setInt16(this.offset, bounded * (bounded < 0 ? 32768 : 32767), true)
      this.offset += 2
      if (this.offset === this.buffer.byteLength) {
        this.port.postMessage(this.buffer, [this.buffer])
        this.buffer = new ArrayBuffer(2048)
        this.samples = new DataView(this.buffer)
        this.offset = 0
      }
    }
    return true
  }
}

registerProcessor('appointment-voice-input', AppointmentVoiceInput)
