import express, { type ErrorRequestHandler } from 'express';

const app = express();

app.disable('x-powered-by');
app.use(express.json());

app.get('/health', (_req, res) => {
  res.status(200).json({ status: 'ok' });
});

app.use((_req, res) => {
  res.status(404).json({ error: 'Not Found' });
});

const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  console.error(err);
  const status = typeof err.status === 'number' ? err.status : 500;

  res.status(status).json({
    error: status < 500 && err instanceof Error ? err.message : 'Internal Server Error',
  });
};

app.use(errorHandler);

export default app;
