const gatewayUrl = 'ws://localhost:3000/v1/voice'

export default function App() {
  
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
            <span className="status"><span /> Idle</span>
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
              <button className="primary" type="button" disabled>Simulate wake word</button>
              <button type="button" disabled>End conversation</button>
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
            <span className="status"><span /> Disconnected</span>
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
              <button type="button" disabled>Connect</button>
            </div>
          </div>
        </section>
      </div>
    </main>
  )
}
