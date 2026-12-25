import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { SCOPES } from "../aiApps/catalog.js";
import { callerOf, exchangeCode, mcpUrl, OAuthProblem, refreshTokens, revokeToken } from "../aiApps/connections.js";
import { answerMcp } from "../aiApps/server.js";
import { allow } from "../auth.js";
import { config } from "../config.js";

/**
 * What AI apps talk to, without a session: the two public documents that tell an app how to sign in, the token
 * endpoint, and the MCP endpoint itself. The person's side (saying yes, changing, revoking) is in routes/aiConnections.ts.
 */

const RESOURCE = "/.well-known/oauth-protected-resource";
const SERVER = "/.well-known/oauth-authorization-server";
/** Addresses app.ts lets through without a session. */
export const MCP_PUBLIC = [RESOURCE, `${RESOURCE}/api/mcp`, SERVER, "/api/oauth/token", "/api/oauth/revoke", "/api/mcp"];

const Text = z.string().min(1).max(2000);
const TokenBody = z.discriminatedUnion("grant_type", [
  z.object({ grant_type: z.literal("authorization_code"), code: Text, client_id: Text, redirect_uri: Text, code_verifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/), resource: Text.optional() }),
  z.object({ grant_type: z.literal("refresh_token"), refresh_token: Text, client_id: Text, resource: Text.optional() }),
]);

export async function mcpRoutes(app: FastifyInstance) {
  // Only inside this plugin: OAuth sends forms, and the rest of the app must not start accepting them.
  app.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string", bodyLimit: 16 * 1024 }, (_req, body, done) => {
    const form = new URLSearchParams(body as string);
    // OAuth forbids sending a parameter twice.
    if (new Set(form.keys()).size !== [...form.keys()].length) return done(Object.assign(new Error("A parameter was sent twice."), { statusCode: 400 }));
    done(null, Object.fromEntries(form));
  });

  const resource = async () => ({
    resource: mcpUrl(),
    authorization_servers: [config.appUrl],
    scopes_supported: SCOPES,
    bearer_methods_supported: ["header"],
    resource_name: "Page Manager",
  });
  app.get(RESOURCE, resource);
  app.get(`${RESOURCE}/api/mcp`, resource);
  app.get(SERVER, async () => ({
    issuer: config.appUrl,
    authorization_endpoint: `${config.appUrl}/connect-ai`,
    token_endpoint: `${config.appUrl}/api/oauth/token`,
    revocation_endpoint: `${config.appUrl}/api/oauth/revoke`,
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    revocation_endpoint_auth_methods_supported: ["none"],
    scopes_supported: [...SCOPES, "offline_access"],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  }));

  const slowDown = async (req: FastifyRequest, reply: FastifyReply) => {
    if (await allow(`oauth:${req.ip}`, 60, 1)) return false;
    void reply.code(429).header("retry-after", "60").send({ error: "slow_down", error_description: "Too many requests." });
    return true;
  };

  app.post("/api/oauth/token", async (req, reply) => {
    if (await slowDown(req, reply)) return reply;
    const known = (req.body as { grant_type?: unknown } | null)?.grant_type;
    if (typeof known === "string" && known !== "authorization_code" && known !== "refresh_token")
      return reply.code(400).send({ error: "unsupported_grant_type", error_description: "Use authorization_code or refresh_token." });
    const parsed = TokenBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_request", error_description: `Check: ${parsed.error.issues.map((i) => i.path.join(".") || "body").join(", ")}.` });
    const b = parsed.data;
    try {
      reply.header("pragma", "no-cache");
      return b.grant_type === "authorization_code"
        ? await exchangeCode({ code: b.code, clientId: b.client_id, redirectUri: b.redirect_uri, verifier: b.code_verifier, resource: b.resource })
        : await refreshTokens({ token: b.refresh_token, clientId: b.client_id, resource: b.resource });
    } catch (e) {
      if (e instanceof OAuthProblem) return reply.code(400).send({ error: e.code, error_description: e.message });
      req.log.error(e);
      return reply.code(500).send({ error: "server_error" });
    }
  });

  app.post("/api/oauth/revoke", async (req, reply) => {
    if (await slowDown(req, reply)) return reply;
    const parsed = z.object({ token: Text }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_request" });
    await revokeToken(parsed.data.token);
    return {};
  });

  // ---- The endpoint ----
  const signIn = (reply: FastifyReply, error?: string) =>
    reply
      .code(401)
      .header("www-authenticate", `Bearer ${error ? `error="${error}", ` : ""}resource_metadata="${config.appUrl}${RESOURCE}/api/mcp", scope="${SCOPES.join(" ")}"`)
      .send({ error: "Connect Page Manager to continue." });

  app.post("/api/mcp", async (req, reply) => {
    const token = /^Bearer ([A-Za-z0-9_-]+)$/i.exec(req.headers.authorization ?? "")?.[1];
    if (!token) return signIn(reply);
    // Guesses are slowed by address; a working connection has its own limit per call.
    const caller = await callerOf(token);
    if (!caller) return (await slowDown(req, reply)) ? reply : signIn(reply, "invalid_token");
    // The protocol dropped batches; many calls in one request would also get past the limits.
    if (Array.isArray(req.body)) return reply.code(400).send({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Send one request at a time." } });
    // Which step an app reached, such as whether it ever fetched the card. Never what it said.
    const asked = z.object({ method: z.string().regex(/^[a-z/_]{1,60}$/i), params: z.object({ uri: z.string().max(200).startsWith("ui://").optional().catch(undefined), capabilities: z.object({ extensions: z.record(z.string(), z.unknown()) }).optional().catch(undefined), _meta: z.object({ "io.modelcontextprotocol/clientCapabilities": z.object({ elicitation: z.unknown() }) }).optional().catch(undefined) }).optional().catch(undefined) }).safeParse(req.body).data;
    if (asked) req.log.info({ mcp: asked.method, app: caller.connection.clientName, uri: asked.params?.uri, cards: asked.method === "initialize" ? "io.modelcontextprotocol/ui" in (asked.params?.capabilities?.extensions ?? {}) : undefined, asks: asked.method === "tools/call" ? !!asked.params?._meta?.["io.modelcontextprotocol/clientCapabilities"].elicitation : undefined }, "mcp");
    const headers = new Headers({ "content-type": "application/json" });
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string" && (k === "accept" || k.startsWith("mcp-"))) headers.set(k, v);
    const res = await answerMcp(new Request(mcpUrl(), { method: "POST", headers, body: JSON.stringify(req.body) }), req.body, caller);
    reply.code(res.status);
    const type = res.headers.get("content-type");
    if (type) reply.header("content-type", type);
    return reply.send(res.body ? Buffer.from(await res.arrayBuffer()) : null);
  });
  // No session and no stream to open or close: every call stands alone.
  const never = async (_req: FastifyRequest, reply: FastifyReply) => reply.code(405).header("allow", "POST").send({ error: "Use POST." });
  app.get("/api/mcp", { exposeHeadRoute: false }, never);
  app.delete("/api/mcp", never);
}
