import type { OpenAIRealtimeWS } from 'openai/realtime/ws'
import { readFileSync } from "node:fs";
import { join } from 'node:path';

import { createPcmResampler } from './pcm-resampler'

const frameBytes = 640
const minimumTurnFrames = 6 // Six 20 ms frames make a 120 ms recording.

const personality = readFileSync(
  join(__dirname, 'prompts', 'stack-chan.md'),
  "utf-8"
);


export type RealtimeConnection = Pick<OpenAIRealtimeWS, 'on' | 'send' | 'close' | 'socket'>

type VoiceSessionEvent =
  | { type: 'audio.ready' }
  | { type: 'assistant.transcript'; text: string }
  | { type: 'response.done' }
  | { type: 'error'; message: string }

type VoiceSessionOutput = {
  send(event: VoiceSessionEvent): void
  sendAudio(pcm: Buffer): void
  disconnect(code: 1003 | 1011): void
}

export function createVoiceSession(realtime: RealtimeConnection, output: VoiceSessionOutput) {
  const resampler = createPcmResampler()
  let state: 'connecting' | 'idle' | 'committing' | 'responding' | 'closed' = 'connecting'
  let framesReceived = 0

  function append(pcm: Buffer): void {
    if (pcm.length === 0) return

    realtime.send({
      type: 'input_audio_buffer.append',
      audio: pcm.toString('base64')
    })
  }

  function fail(message: string, code: 1003 | 1011): void {
    output.send({ type: 'error', message })
    output.disconnect(code)
  }

  realtime.on('error', (error) => {
    if (state === 'closed') return

    console.error('OpenAI Realtime error', error.message)
    fail('OpenAI transcription failed', 1011)
  })

  realtime.socket.on('open', () => {
    if (state === 'closed') return

    realtime.send({
      type: 'session.update',
      session: {
        type: 'realtime',
        instructions: personality,
        output_modalities: ['audio'],
        audio: {
          input: {
            format: { type: 'audio/pcm', rate: 24_000 },
            transcription: { model: 'gpt-live-transcribe' },
            turn_detection: null
          },
          output: {
            format: { type: 'audio/pcm', rate: 24_000 },
            voice: 'ballad',
          },
        }
      }
    })
  })

  realtime.on('session.updated', () => {
    if (state === 'closed') return

    if (state === 'connecting') state = 'idle'
    output.send({ type: 'audio.ready' })
  })

  realtime.on('input_audio_buffer.committed', () => {
    if (state !== 'committing') return

    state = 'responding'
    realtime.send({ type: 'response.create' })
  })

  realtime.on('response.done', ({ response }) => {
    if (state !== 'responding') return

    state = 'idle'
    if (response.status === 'completed') {
      output.send({ type: 'response.done' })
      return
    }

    console.error('Realtime response ended', response.status, response.status_details)
    output.send({ type: 'error', message: 'The assistant could not finish its reply.' })
  })

  realtime.on('response.output_audio.delta', ({ delta }) => {
    if (state !== 'responding') return

    console.log(delta)
    output.sendAudio(Buffer.from(delta, 'base64'))
  })

  realtime.on('response.output_audio_transcript.done', ({ transcript }) => {
    if (state !== 'responding') return

    console.log('output')
    output.send({ type: 'assistant.transcript', text: transcript })
  })

  realtime.socket.on('close', () => {
    if (state === 'closed') return

    fail('OpenAI disconnected. Reconnect to try again', 1011)
  })

  return {
    receiveAudio(pcm: unknown): void {
      if (state !== 'idle') return

      if (!Buffer.isBuffer(pcm) || pcm.length !== frameBytes) {
        fail('Expected a 640-byte PCM frame.', 1003)
        return
      }

      append(resampler.write(pcm))
      framesReceived += 1
    },

    stopAudio(): void {
      if (state !== 'idle') return

      if (framesReceived < minimumTurnFrames) {
        if (framesReceived > 0) {
          realtime.send({ type: 'input_audio_buffer.clear' })
        }

        resampler.flush()
        framesReceived = 0
        output.send({ type: 'error', message: 'Recording too short. Try saying a sentence.' })
        return
      }

      state = 'committing'
      framesReceived = 0
      append(resampler.flush())
      realtime.send({ type: 'input_audio_buffer.commit' })
    },

    close(): void {
      if (state === 'closed') return

      state = 'closed'
      realtime.close()
    }
  }
}
