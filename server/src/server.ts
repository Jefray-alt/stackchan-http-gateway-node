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

  const realtime = new OpenAIRealtimeWS({ intent: 'transcription' })
  const resampler = createPcmResampler()

  let ready = false
  let waitingForTranscript = false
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
        type: 'transcription',
        audio: {
          input: {
            format: { type: 'audio/pcm', rate: 24_000 },
            transcription: { model: 'gpt-live-transcribe' },
            turn_detection: null
          }
        }
      }
    })
  })

  realtime.on('session.updated', () => {
    ready = true
    send({ type: 'audio.ready' })
  })

  realtime.on('conversation.item.input_audio_transcription.completed', ({ transcript }) => {
    waitingForTranscript = false
    console.log('Transcript', transcript)
    send({ type: 'transcript', text: transcript })
  })

  realtime.on('conversation.item.input_audio_transcription.failed', ({ error }) => {
    waitingForTranscript = false;
    console.error('Transcript failed:', error.message)
    send({ type: 'error', message: 'This recording could not be transcribed' })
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
      if (!ready || waitingForTranscript) return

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

    if (message?.type === 'audio.stop' && ready && !waitingForTranscript) {
      if (frameReceived === 0) {
        send({ type: 'error', message: 'No audio received. Try recording a sentence.' })
        return
      }

      waitingForTranscript = true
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
