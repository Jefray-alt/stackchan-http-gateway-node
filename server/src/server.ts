import app from './app';
import { attachVoiceServer } from './voice-server';

const port = Number.parseInt(process.env.PORT || '3000', 10);

const server = app.listen(port, () => {
  console.log(`HTTP gateway listening on port ${port}`);
});

const voiceServer = attachVoiceServer(server);
let shuttingDown = false;

function shutdown(signal: string): void {
  if (shuttingDown) return;

  shuttingDown = true;
  console.log(`${signal} received; closing HTTP and voice servers`);

  void voiceServer.close().catch((error) => {
    console.error('Error while closing voice server:', error);
    process.exitCode = 1;
  });

  server.close((error) => {
    if (error) {
      console.error('Error while closing HTTP server:', error);
      process.exitCode = 1;
    }
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
