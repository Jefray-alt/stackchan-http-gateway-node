export function createPcmResampler() {
  let previous: number | undefined

  return {
    // The gateway validates that each input frame is exactly 640 bytes.
    write(frame: Buffer): Buffer {
      const output = Buffer.alloc(960)
      let offset = 0

      for (let index = 0; index < frame.length; index += 4) {
        const first = frame.readInt16LE(index)
        const second = frame.readInt16LE(index + 2)

        if (previous !== undefined) {
          const betweenFrames = Math.round((2 * previous + first) / 3)
          offset = output.writeInt16LE(betweenFrames, offset)
        }

        offset = output.writeInt16LE(first, offset)
        const betweenSamples = Math.round((first + 2 * second) / 3)
        offset = output.writeInt16LE(betweenSamples, offset)
        previous = second
      }

      return output.subarray(0, offset)
    },

    flush(): Buffer {
      if (previous === undefined) return Buffer.alloc(0)

      const output = Buffer.alloc(2)
      output.writeInt16LE(previous)
      previous = undefined
      return output
    },
  }
}