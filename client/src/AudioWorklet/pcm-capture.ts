declare class AudioWorkletProcessor {
  readonly port: MessagePort
}

declare function registerProcessor(
  name: string,
  processor: new () => AudioWorkletProcessor,
): void
class PcmCapture extends AudioWorkletProcessor {
  frame = new DataView(new ArrayBuffer(640))
  offset = 0

  process(inputs: Float32Array[][]): boolean {
    const mono = inputs[0]?.[0]
    if (!mono) return true

    for (const sample of mono) {
      const clamped = Math.max(-1, Math.min(1, sample))
      const pcm = Math.round(clamped * (clamped < 0 ? 32768 : 32767))

      this.frame.setInt16(this.offset, pcm, true)
      this.offset += 2

      if (this.offset === this.frame.byteLength) {
        const buffer = this.frame.buffer
        this.port.postMessage(buffer, [buffer])
        this.frame = new DataView(new ArrayBuffer(640))
        this.offset = 0
      }
    }

    return true
  }
}

registerProcessor('pcm-capture', PcmCapture)