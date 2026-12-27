import assert from "node:assert/strict";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

// graph.ts reads the settings; no database is used here.
Object.assign(process.env, { VERCEL: "", DATABASE_URL: "postgres://nobody@127.0.0.1:1/none", TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64") });
const { GraphError, rawPost } = await import("./graph.js");

/** A real server, because the point is what goes over the wire. */
async function sendTo(refuse: boolean, onSent?: (n: number) => void) {
  const got = { headers: {} as IncomingHttpHeaders, sum: 0, bytes: 0 };
  const server = createServer((req, res) => {
    got.headers = req.headers;
    req.on("data", (d: Buffer) => {
      got.bytes += d.length;
      for (const x of d) got.sum = (got.sum * 31 + x) % 1_000_003;
    });
    req.on("end", () => res.writeHead(refuse ? 400 : 200).end(JSON.stringify(refuse ? { debug_info: { retriable: false, type: "ProcessingFailedError", message: "No." } } : { success: true })));
  }).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const file = Buffer.from(Array.from({ length: 700_001 }, (_, i) => i % 251));
  try {
    const answer = await rawPost(`http://127.0.0.1:${(server.address() as AddressInfo).port}/x`, "tok", { offset: "0" }, new Blob([file]), 10_000, onSent).catch((e: unknown) => e);
    delete got.headers.host;
    return { answer, got };
  } finally {
    server.close();
  }
}

test("counting what was sent changes nothing in the request", async () => {
  const counts: number[] = [];
  const [plain, counted] = [await sendTo(false), await sendTo(false, (n) => counts.push(n))];
  assert.deepEqual(counted, plain);
  assert.equal(counted.got.headers["content-length"], "700001");
  assert.deepEqual(counts, [0, 262144, 524288, 700001]);
});

test("a refusal is read with its reason while counting", async () => {
  const { answer } = await sendTo(true, () => {});
  assert.ok(answer instanceof GraphError);
  assert.partialDeepStrictEqual({ message: answer.message, status: answer.httpStatus, upload: answer.upload }, { message: "No.", status: 400, upload: { retriable: false } });
});
