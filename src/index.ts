import app from './app';

const port = Number(process.env.PORT || 3000);

const server = Bun.serve({
  port,
  fetch: app.fetch,
});

console.log(`ShipDrop listening on http://localhost:${server.port}`);
