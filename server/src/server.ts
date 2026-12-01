import WebSocket, { WebSocketServer } from 'ws';
import { OpenAIRealtimeWS } from 'openai/realtime/ws'

import app from './app';
import { createPcmResampler } from './pcm-resampler';

const port = Number.parseInt(process.env.PORT || '3000', 10);

const server = app.listen(port, () => {
  console.log(`HTTP gateway listening on port ${port}`);
});

const voiceServer = new WebSocketServer({
  server,
  path: '/v1/voice'
})

voiceServer.on('connection', (socket) => {
  function send(message: object) {
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(message))
    }
  }

  socket.on('error', (error) => {
    console.error('Voice socket error', error)
  })

  if (!process.env.OPENAI_API_KEY) {
    send({ type: 'error', message: 'Set OPENAI_API_KEY on the gateway' })
    socket.close(1011)

    return
  }

  const realtime = new OpenAIRealtimeWS({ model: 'gpt-realtime-2.1' })
  const resampler = createPcmResampler()

  let ready = false
  let turnState: 'idle' | 'committing' | 'responding' = 'idle'
  const minimumTurnFrames = 6 // Local cutoff: six 20 ms frames = 120 ms.
  let frameReceived = 0

  function append(pcm: Buffer) {
    if (pcm.length === 0) return

    realtime.send({
      type: 'input_audio_buffer.append',
      audio: pcm.toString('base64')
    })
  }

  realtime.on('error', (error) => {
    console.error('OpenAI Realtime error', error.message)
    send({ type: 'error', message: 'OpenAI transcription failed' })
    //Websocket protocol similar to http 500
    socket.close(1011)
  })

  realtime.socket.on('open', () => {
    realtime.send({
      type: 'session.update',
      session: {
        type: 'realtime',
        output_modalities: ['audio'],
        audio: {
          input: {
            format: { type: 'audio/pcm', rate: 24_000 },
            transcription: { model: 'gpt-live-transcribe' },
            turn_detection: null
          },
          output: {
            format: { type: 'audio/pcm', rate: 24_000 },
            voice: 'marin',
          },
        }
      }
    })
  })

  realtime.on('session.updated', () => {
    ready = true
    send({ type: 'audio.ready' })
  })

  realtime.on('input_audio_buffer.committed', () => {
    if (turnState !== 'committing') return

    turnState = 'responding'
    realtime.send({ type: 'response.create' })
  })

  realtime.on('response.done', ({ response }) => {
    if (turnState !== 'responding') return

    turnState = 'idle'

    if (response.status === 'completed') {
      send({ type: 'response.done' })
      return
    }

    console.error('Realtime response ended', response.status, response.status_details)
    send({ type: 'error', message: 'The assistant could not finish its reply.' })
  })

  realtime.on('response.output_audio.delta', ({ delta }) => {
    if (turnState !== 'responding' || socket.readyState !== WebSocket.OPEN) return

    socket.send(Buffer.from(delta, 'base64'), { binary: true })
  })

  realtime.on('response.output_audio_transcript.done', ({ transcript }) => {
    if (turnState !== 'responding') return

    send({ type: 'assistant.transcript', text: transcript })
  })

  realtime.socket.on('close', () => {
    if (socket.readyState === WebSocket.OPEN) {
      send({ type: 'error', message: 'OpenAI disconnected. Reconnect to try again' })
      socket.close(1011)
    }
  })

  socket.on('close', () => realtime.close())

  socket.on('message', (data, isBinary) => {
    if (isBinary) {
      if (!ready || turnState !== 'idle') return

      if (!Buffer.isBuffer(data) || data.length !== 640) {
        send({ type: 'error', message: 'Expected a 640-byte PCM frame.' })
        socket.close(1003)
        return
      }

      append(resampler.write(data))
      frameReceived += 1
      return
    }

    let message: { type: string } | null

    try {
      message = JSON.parse(data.toString())
    } catch {
      socket.send(JSON.stringify({ type: 'error', message: 'invalid json' }))
      return
    }

    if (message?.type === 'ping') {
      socket.send(JSON.stringify({ type: 'pong' }))
    }

    if (message?.type === 'audio.stop') {
      if (!ready || turnState !== 'idle') return

      if (frameReceived < minimumTurnFrames) {
        if (frameReceived > 0) {
          realtime.send({ type: 'input_audio_buffer.clear' })
        }

        resampler.flush()
        frameReceived = 0
        send({ type: 'error', message: 'Recording too short. Try saying a sentence.' })
        return
      }

      turnState = 'committing'
      frameReceived = 0
      append(resampler.flush())
      realtime.send({ type: 'input_audio_buffer.commit' })
    }
  })
})

function shutdown(signal: string): void {
  console.log(`${signal} received; closing HTTP server`);
  server.close((error) => {
    if (error) {
      console.error('Error while closing HTTP server:', error);
      process.exitCode = 1;
    }
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
