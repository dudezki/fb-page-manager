// Vercel Function: every /api/* request is rewritten here (see vercel.json) and handled by Fastify.
import { buildApp } from "../server/dist/app.js";

const appPromise = buildApp().then(async (app) => {
  await app.ready();
  return app;
});

export default async function handler(req, res) {
  const app = await appPromise;
  app.server.emit("request", req, res);
}
