# Stackchan HTTP Gateway

A minimal Express 5 application written in TypeScript.

## Getting started

```sh
npm install
npm run dev
```

The server listens on port `3000` by default. Set `PORT` to change it.

## Routes

- `GET /health` — returns `{ "status": "ok" }` when the server is running.

Build with `npm run build`, then start the compiled app with `npm start`.
