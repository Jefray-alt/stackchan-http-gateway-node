import { useEffect, useMemo, useRef, useState } from "react"
import pcmCaptureUrl from './AudioWorklet/pcm-capture.ts?worker&url'

const gatewayUrl = 'ws://localhost:3000/v1/voice'

export default function App() {
  const socketRef = useRef<WebSocket | null>(null)
  const socketCleanupRef = useRef<(() => void) | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const contextRef = useRef<AudioContext | null>(null)
  const captureRef = useRef<AudioWorkletNode | null>(null)

  const [socketStatus, setSocketStatus] = useState<0 | 1 | 2 | 3>(WebSocket.CLOSED)
  const [recordingStatus, setRecordingStatus] =
    useState<'idle' | 'starting' | 'recording' | 'transcribing' | 'playing'>('idle')
  const [audioReady, setAudioReady] = useState(false)
  const [assistantTranscript, setAssistantTranscript] = useState('')

  useEffect(() => {
    return () => socketCleanupRef.current?.()
  }, [])

  const initializeSocketConnection = (url: string) => {
    socketCleanupRef.current?.()

    const socket = new WebSocket(url)
    socket.binaryType = 'arraybuffer'

    const playback = new AudioContext()
    playback.resume().catch(console.error)

    const sources = new Set<AudioBufferSourceNode>()
    let nextStartAt = 0
    let responseDone = false

    function finishWhenDrained() {
      if (!responseDone || sources.size > 0) return

      responseDone = false
      nextStartAt = 0
      setRecordingStatus('idle')
    }

    function playChunk(bytes: ArrayBuffer) {
      if (bytes.byteLength === 0 || bytes.byteLength % 2 !== 0) return

      const pcm = new DataView(bytes)
      const buffer = playback.createBuffer(1, bytes.byteLength / 2, 24_000)
      const samples = buffer.getChannelData(0)

      for (let i = 0; i < samples.length; i++) {
        samples[i] = pcm.getInt16(i * 2, true) / 32768
      }

      const source = playback.createBufferSource()
      source.buffer = buffer
      source.connect(playback.destination)
      sources.add(source)

      source.onended = () => {
        sources.delete(source)
        source.disconnect()
        finishWhenDrained()
      }

      // Give the first chunk after a gap 60 ms of scheduling headroom.
      const startAt = nextStartAt > playback.currentTime
        ? nextStartAt
        : playback.currentTime + 0.06

      source.start(startAt)
      nextStartAt = startAt + buffer.duration
      setRecordingStatus('playing')
    }

    function stopPlayback() {
      for (const source of sources) {
        source.onended = null
        source.stop()
        source.disconnect()
      }

      sources.clear()
      nextStartAt = 0
      responseDone = false
    }

    socketRef.current = socket
    setSocketStatus(WebSocket.CONNECTING)

    function handleOpen() {
      setSocketStatus(WebSocket.OPEN)
      socket.send(JSON.stringify({ type: 'ping' }))
    }

    function handleMessage({ data }: MessageEvent) {
      if (data instanceof ArrayBuffer) {
        playChunk(data)
        return
      }

      const event = JSON.parse(data) as {
        type: string
        text?: string
        message?: string
      }

      switch (event.type) {
        case 'audio.ready':
          setAudioReady(true)
          break
        case 'assistant.transcript':
          setAssistantTranscript(event.text ?? '')
          break
        case 'response.done':
          responseDone = true
          finishWhenDrained()
          break
        case 'error':
          stopPlayback()
          setRecordingStatus('idle')
          console.error(event.message)
          break
      }
    }

    function handleClose() {
      cleanupSocket()
      setSocketStatus(WebSocket.CLOSED)
      setAudioReady(false)
      console.log('Disconnected')
    }

    function cleanupSocket() {
      socket.removeEventListener('open', handleOpen)
      socket.removeEventListener('message', handleMessage)
      socket.removeEventListener('close', handleClose)
      socketRef.current = null
      socketCleanupRef.current = null
      releaseMicrophone()
      playback.close().catch(console.error)
      stopPlayback()
      setRecordingStatus('idle')
      setAudioReady(false)
      socket.close()
    }

    socket.addEventListener('open', handleOpen)
    socket.addEventListener('message', handleMessage)
    socket.addEventListener('close', handleClose)
    socketCleanupRef.current = cleanupSocket
  }

  const handleClientConnect = () => {
    if (socketRef.current) {
      socketCleanupRef.current?.()
      setSocketStatus(WebSocket.CLOSED)
    } else {
      initializeSocketConnection(gatewayUrl)
    }
  }

  const isSocketConnected = useMemo(() => socketStatus === WebSocket.OPEN, [socketStatus])

  const handleStartRecording = async () => {
    const socket = socketRef.current
    if (socket?.readyState !== WebSocket.OPEN || contextRef.current) return

    let context: AudioContext | undefined

    try {
      // Initializes the browser audio engine. We set 16_000 here to match stackchan device
      const recordingContext = new AudioContext({ sampleRate: 16_000 })
      context = recordingContext
      contextRef.current = recordingContext

      const isCurrentRecoding = () =>
        socketRef.current === socket &&
        socket.readyState === WebSocket.OPEN &&
        contextRef.current === recordingContext

      // Starts the audio engine
      await contextRef.current.resume()
      if (!isCurrentRecoding()) return

      // Ask browser to ask the user for mic permission
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      if (!isCurrentRecoding()) {
        stream.getTracks().forEach((track) => track.stop())
        return
      }

      streamRef.current = stream
      // Loads our custom audio processor
      await recordingContext.audioWorklet.addModule(pcmCaptureUrl)
      if (!isCurrentRecoding()) return

      // Loads the mic stream into our audio engine - We need this since we have a specific configuration on how our gateway accepts the data
      const source = recordingContext.createMediaStreamSource(stream)
      // Create an AudioWorklet m,
      const capture = new AudioWorkletNode(recordingContext, 'pcm-capture', {
        channelCount: 1,
        channelCountMode: 'explicit'
      })
      captureRef.current = capture

      let heardSpeech = false
      let quietFrames = 0

      capture.port.onmessage = ({ data }: MessageEvent<ArrayBuffer>) => {
        // Context: data is processed here for every 20ms of microphone audio from AudioWorklet
        if (!isCurrentRecoding()) return

        const frame = new DataView(data)
        let sumSquares = 0

        for (let offset = 0; offset < frame.byteLength; offset += 2) {
          const sample = frame.getInt16(offset, true) / 32768
          sumSquares += sample + sample
        }

        const rms = Math.sqrt(sumSquares / (frame.byteLength / 2))

        socket.send(data)

        if (rms >= 0.02) {
          heardSpeech = true
          quietFrames = 0
        } else if (heardSpeech) {
          quietFrames += 1

          if (quietFrames >= 50) {
            handleStopRecording()
          }
        }
      }

      // Adds mic audio into our audio processor
      source.connect(capture)

      setRecordingStatus('recording')
    } catch (error) {
      if (socketRef.current === socket && (!contextRef.current)) {
        releaseMicrophone()
        setRecordingStatus('idle')
        console.error('Could not start recording', error)
      }
    }

  }

  function releaseMicrophone() {
    const capture = captureRef.current
    const stream = streamRef.current
    const context = contextRef.current

    captureRef.current = null
    streamRef.current = null
    contextRef.current = null

    if (capture) capture.port.onmessage = null
    stream?.getTracks().forEach((track) => track.stop())

    if (context && context.state !== 'closed') {
      void context.close().catch(console.error)
    }
  }

  const handleStopRecording = async () => {
    releaseMicrophone()

    const socket = socketRef.current
    if (socket?.readyState !== WebSocket.OPEN) {
      setRecordingStatus('idle')
      return
    }

    setRecordingStatus('transcribing')
    socket.send(JSON.stringify({
      type: 'audio.stop'
    }))
  }

  return (
    <main className="workspace">
      <header className="page-header">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true"><span /></span>
          StackChan
        </div>
        <p className="preview">UI preview</p>
      </header>

      <div className="introduction">
        <h1>Voice Lab</h1>
        <p>A browser test bench for StackChan conversations.</p>
      </div>

      <div className="panels">
        <section className="panel conversation" aria-labelledby="conversation-title">
          <header className="panel-header">
            <h2 id="conversation-title">Conversation</h2>
            <span className="status"><span /> {recordingStatus}</span>
          </header>

          <div className="stage" aria-hidden="true">
            <div className="robot">
              <div className="robot-face">
                <span className="robot-eye" />
                <span className="robot-eye" />
                <span className="robot-mouth" />
              </div>
            </div>
          </div>

          <div className="controls">
            <div className="actions">
              <button onClick={handleStartRecording} className="primary" type="button" disabled={!isSocketConnected || !audioReady || recordingStatus !== 'idle'}>Start recording</button>
              <button onClick={handleStopRecording} disabled={recordingStatus !== 'recording'} type="button">Stop recording</button>
            </div>
            <p>Connect the voice logic to enable these controls.</p>
          </div>
        </section>

        <section className="panel transcript" aria-labelledby="transcript-title">
          <header className="panel-header">
            <h2 id="transcript-title">Transcript</h2>
          </header>
          <div className="empty-state">
            <span className="message-icon" aria-hidden="true"><span /></span>
            <p>No conversation yet</p>
            <p>Speech and StackChan’s replies will appear here.</p>
          </div>
        </section>

        <section className="panel connection" aria-labelledby="connection-title">
          <header className="panel-header">
            <h2 id="connection-title">Gateway connection</h2>
            <span className="status"><span /> {isSocketConnected ? 'Connected' : 'Disconnected'}</span>
          </header>
          <div className="connection-body">
            <label htmlFor="gateway-url">WebSocket URL</label>
            <div className="connection-controls">
              <input
                id="gateway-url"
                type="url"
                defaultValue={gatewayUrl}
                autoCapitalize="none"
                spellCheck={false}
              />
              <button onClick={handleClientConnect} disabled={socketStatus === WebSocket.CONNECTING} type="button">{isSocketConnected ? 'Disconnect' : 'Connect'}</button>
            </div>
          </div>
        </section>
      </div>
    </main>
  )
}
