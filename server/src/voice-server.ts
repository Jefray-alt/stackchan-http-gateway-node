import type { Server } from 'node:http'
import { OpenAIRealtimeWS } from 'openai/realtime/ws'
import WebSocket, { WebSocketServer } from 'ws'

import { createVoiceSession, type RealtimeConnection } from './voice-session'

function connectOpenAI(): RealtimeConnection | undefined {
  if (!process.env.OPENAI_API_KEY) return undefined

  return new OpenAIRealtimeWS({ model: 'gpt-realtime-2.1' })
}

export function attachVoiceServer(server: Server, connectRealtime = connectOpenAI) {
  const voiceServer = new WebSocketServer({ server, path: '/v1/voice' })
  const sessions = new Map<WebSocket, ReturnType<typeof createVoiceSession>>()
  let closing: Promise<void> | undefined

  voiceServer.on('connection', (socket) => {
    function send(message: object): void {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify(message))
      }
    }

    socket.on('error', (error) => {
      console.error('Voice socket error', error)
    })

    const realtime = connectRealtime()
    if (!realtime) {
      send({ type: 'error', message: 'Set OPENAI_API_KEY on the gateway' })
      socket.close(1011)
      return
    }

    const session = createVoiceSession(realtime, {
      send,
      sendAudio(pcm) {
        if (socket.readyState === WebSocket.OPEN) {
          socket.send(pcm, { binary: true })
        }
      },
      disconnect: (code) => socket.close(code)
    })
    sessions.set(socket, session)

    socket.on('close', () => {
      sessions.delete(socket)
      session.close()
    })

    socket.on('message', (data, isBinary) => {
      if (isBinary) {
        session.receiveAudio(data)
        return
      }

      let message: { type?: unknown } | null
      try {
        message = JSON.parse(data.toString())
      } catch {
        send({ type: 'error', message: 'invalid json' })
        return
      }

      if (message?.type === 'ping') {
        send({ type: 'pong' })
      }

      if (message?.type === 'audio.stop') {
        session.stopAudio()
      }
    })
  })

  return {
    close(): Promise<void> {
      closing ??= new Promise<void>((resolve, reject) => {
        voiceServer.close((error) => {
          if (error) reject(error)
          else resolve()
        })

        for (const socket of voiceServer.clients) {
          socket.close(1001, 'Server shutting down')
          sessions.get(socket)?.close()
        }
      })

      return closing
    }
  }
}
