const assert = require('node:assert/strict')
const { EventEmitter, once } = require('node:events')
const { createServer } = require('node:http')
const { test } = require('node:test')
const { WebSocket } = require('ws')

const { default: app } = require('../dist/app')
const { attachVoiceServer } = require('../dist/voice-server')
const { createVoiceSession } = require('../dist/voice-session')

class FakeRealtime extends EventEmitter {
  socket = new EventEmitter()
  sent = []
  closeCount = 0

  send(event) {
    this.sent.push(event)
  }

  close() {
    this.closeCount += 1
    this.socket.emit('close')
    this.emit('closed')
  }
}

function makeSession() {
  const realtime = new FakeRealtime()
  const events = []
  const audio = []
  const disconnects = []
  const session = createVoiceSession(realtime, {
    send: (event) => events.push(event),
    sendAudio: (pcm) => audio.push(pcm),
    disconnect: (code) => disconnects.push(code)
  })
  return { realtime, events, audio, disconnects, session }
}

const frame = Buffer.alloc(640)
const tooShort = { type: 'error', message: 'Recording too short. Try saying a sentence.' }

test('short recordings clear buffered audio and reset the resampler', () => {
  const { realtime, events, session } = makeSession()

  session.receiveAudio(frame)
  session.stopAudio()
  assert.deepEqual(realtime.sent, [])
  assert.deepEqual(events, [])

  realtime.emit('session.updated')
  session.stopAudio()
  assert.deepEqual(events, [{ type: 'audio.ready' }, tooShort])
  assert.deepEqual(realtime.sent, [])

  const discarded = Buffer.alloc(640, 0x7f)
  session.receiveAudio(discarded)
  session.stopAudio()
  assert.deepEqual(realtime.sent.map(({ type }) => type), [
    'input_audio_buffer.append',
    'input_audio_buffer.clear'
  ])
  assert.deepEqual(events.at(-1), tooShort)

  session.receiveAudio(frame)
  assert.deepEqual(Buffer.from(realtime.sent.at(-1).audio, 'base64'), Buffer.alloc(958))
})

test('a complete turn waits for commit before forwarding a reply', () => {
  const { realtime, events, audio, session } = makeSession()
  realtime.socket.emit('open')
  const [update] = realtime.sent.splice(0)
  assert.equal(update.type, 'session.update')
  assert.equal(update.session.audio.input.format.rate, 24_000)
  assert.equal(update.session.audio.input.turn_detection, null)
  assert.equal(update.session.audio.output.format.rate, 24_000)

  realtime.emit('session.updated')
  for (let index = 0; index < 6; index += 1) session.receiveAudio(frame)
  session.stopAudio()
  session.stopAudio()
  session.receiveAudio(frame)
  realtime.emit('response.output_audio.delta', { delta: 'AQI=' })
  assert.deepEqual(audio, [])

  const commit = { type: 'input_audio_buffer.commit' }
  assert.deepEqual(realtime.sent.slice(0, 7).map((event) => {
    assert.equal(event.type, 'input_audio_buffer.append')
    return Buffer.from(event.audio, 'base64').length
  }), [958, 960, 960, 960, 960, 960, 2])
  assert.deepEqual(realtime.sent.slice(7), [commit])

  realtime.emit('input_audio_buffer.committed')
  realtime.emit('input_audio_buffer.committed')
  session.receiveAudio(frame)
  assert.deepEqual(realtime.sent.slice(7), [commit, { type: 'response.create' }])

  realtime.emit('response.output_audio.delta', { delta: 'AQI=' })
  realtime.emit('response.output_audio_transcript.done', { transcript: 'Hello' })
  realtime.emit('response.done', { response: { status: 'completed' } })
  assert.deepEqual(audio, [Buffer.from([1, 2])])
  assert.deepEqual(events, [
    { type: 'audio.ready' },
    { type: 'assistant.transcript', text: 'Hello' },
    { type: 'response.done' }
  ])

  session.receiveAudio(frame)
  assert.equal(realtime.sent.at(-1).type, 'input_audio_buffer.append')
})

test('an upstream disconnect reports an error and closing the session is idempotent', () => {
  const { realtime, events, disconnects, session } = makeSession()
  realtime.socket.emit('close')
  session.close()
  session.close()
  realtime.emit('session.updated')
  realtime.socket.emit('open')

  assert.equal(realtime.closeCount, 1)
  assert.deepEqual(realtime.sent, [])
  assert.deepEqual(disconnects, [1011])
  assert.deepEqual(events, [
    { type: 'error', message: 'OpenAI disconnected. Reconnect to try again' }
  ])
})

async function listen(t, connectRealtime) {
  const http = createServer(app)
  const voice = attachVoiceServer(http, connectRealtime)
  const clients = []

  t.after(async () => {
    for (const socket of clients) socket.terminate()
    await voice.close()
    await new Promise((resolve, reject) => {
      http.close((error) => error ? reject(error) : resolve())
    })
  })

  http.listen(0, '127.0.0.1')
  await once(http, 'listening')
  const address = '127.0.0.1:' + http.address().port
  return {
    voice,
    address,
    connect() {
      const socket = new WebSocket('ws://' + address + '/v1/voice')
      clients.push(socket)
      return socket
    }
  }
}

async function expectJson(socket, expected, action) {
  const message = once(socket, 'message')
  action?.()
  const [data, isBinary] = await message
  assert.equal(isBinary, false)
  assert.deepEqual(JSON.parse(data.toString()), expected)
}

test('the browser route handles ping, malformed JSON and invalid PCM', { timeout: 5000 }, async (t) => {
  const realtime = new FakeRealtime()
  const { connect } = await listen(t, () => realtime)
  const socket = connect()
  await once(socket, 'open')

  await expectJson(socket, { type: 'pong' }, () => socket.send('{"type":"ping"}'))
  await expectJson(socket, { type: 'error', message: 'invalid json' }, () => socket.send('{'))
  await expectJson(socket, { type: 'audio.ready' }, () => realtime.emit('session.updated'))

  const browserClosed = once(socket, 'close')
  const upstreamClosed = once(realtime, 'closed')
  await expectJson(socket, { type: 'error', message: 'Expected a 640-byte PCM frame.' }, () => {
    socket.send(Buffer.alloc(2))
  })
  assert.equal((await browserClosed)[0], 1003)
  await upstreamClosed
  assert.equal(realtime.closeCount, 1)
})

test('a missing API key rejects the browser connection', { timeout: 5000 }, async (t) => {
  const { connect } = await listen(t, () => undefined)
  const socket = connect()
  const closed = once(socket, 'close')

  await expectJson(socket, { type: 'error', message: 'Set OPENAI_API_KEY on the gateway' })
  assert.equal((await closed)[0], 1011)
})

test('the browser can stop a recording and receive audio and transcript events', { timeout: 5000 }, async (t) => {
  const realtime = new FakeRealtime()
  const { connect } = await listen(t, () => realtime)
  const socket = connect()
  await once(socket, 'open')
  await expectJson(socket, { type: 'audio.ready' }, () => realtime.emit('session.updated'))

  for (let index = 0; index < 6; index += 1) socket.send(frame)
  socket.send('{"type":"audio.stop"}')
  await expectJson(socket, { type: 'pong' }, () => socket.send('{"type":"ping"}'))
  assert.equal(realtime.sent.at(-1).type, 'input_audio_buffer.commit')

  realtime.emit('input_audio_buffer.committed')
  const audio = once(socket, 'message')
  realtime.emit('response.output_audio.delta', { delta: 'AQI=' })
  assert.deepEqual(await audio, [Buffer.from([1, 2]), true])
  await expectJson(socket, { type: 'assistant.transcript', text: 'Hello' }, () => {
    realtime.emit('response.output_audio_transcript.done', { transcript: 'Hello' })
  })
  await expectJson(socket, { type: 'response.done' }, () => {
    realtime.emit('response.done', { response: { status: 'completed' } })
  })
})

test('voice shutdown closes every active browser and upstream and stops new upgrades', { timeout: 5000 }, async (t) => {
  const sessions = []
  const { voice, address, connect } = await listen(t, () => {
    const realtime = new FakeRealtime()
    sessions.push(realtime)
    return realtime
  })

  const sockets = [connect(), connect()]
  await Promise.all(sockets.map((socket) => once(socket, 'open')))
  const browserCloses = sockets.map((socket) => once(socket, 'close'))

  const shutdown = voice.close()
  assert.equal(voice.close(), shutdown)
  assert.deepEqual(sessions.map((session) => session.closeCount), [1, 1])
  await shutdown
  const closes = await Promise.all(browserCloses)
  assert.deepEqual(closes.map(([code, reason]) => [code, reason.toString()]), [
    [1001, 'Server shutting down'],
    [1001, 'Server shutting down']
  ])
  assert.deepEqual(sessions.map((session) => session.closeCount), [1, 1])

  await assert.rejects(once(connect(), 'open'))
  assert.equal(sessions.length, 2)
  const health = await fetch('http://' + address + '/health')
  assert.equal(health.status, 200)
  assert.deepEqual(await health.json(), { status: 'ok' })
})
