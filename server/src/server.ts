import app from './app';

const port = Number.parseInt(process.env.PORT || '3000', 10);

const server = app.listen(port, () => {
  console.log(`HTTP gateway listening on port ${port}`);
});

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
