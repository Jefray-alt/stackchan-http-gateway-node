import app from './app';
import { WebSocketServer } from 'ws';

const port = Number.parseInt(process.env.PORT || '3000', 10);

const server = app.listen(port, () => {
  console.log(`HTTP gateway listening on port ${port}`);
});

const voiceServer = new WebSocketServer({
  server,
  path: '/v1/voice'
})

voiceServer.on('connection', (socket) => {
  socket.on('error', (error) => {
    console.error('Voice socket error', error)
  })

  socket.on('message', (data, isBinary) => {
    if (isBinary) {
      console.log('Received binary:', data)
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
