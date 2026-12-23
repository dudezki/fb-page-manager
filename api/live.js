// Vercel Function: the live connection for comment and message counts (WebSocket at /api/live).
// Its own file so open connections never share an instance with ordinary requests. A file here wins over the /api rewrite.
import http from "node:http";
import { attachLive } from "../server/dist/live/socket.js";

const server = http.createServer((_req, res) => {
  res.writeHead(426, { "content-type": "application/json", "cache-control": "no-store" });
  res.end('{"error":"This address only accepts live connections."}');
});
attachLive(server);

export default server;
