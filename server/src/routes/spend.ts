import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { requireOwner, requirePage } from "../auth.js";
import { MONTH } from "../spend/month.js";
import { budgetState, spendReport, spendRequests } from "../spend/spend.js";
import { errorReply, parse } from "./api.js";

/** AI spend page and its budget warning. Super admin only (role table in DEPLOY.md). */
const Filter = z.object({
  month: z.string().regex(MONTH, "Use YYYY-MM").optional(),
  pageId: z.string().min(1).max(64).optional(),
  by: z.enum(["feature", "page", "person", "model"]).default("feature"),
});

export async function spendRoutes(app: FastifyInstance) {
  const owner =
    <T>(fn: (req: FastifyRequest) => Promise<T>) =>
    async (req: FastifyRequest, reply: FastifyReply) => {
      try {
        const user = requireOwner(req);
        const pageId = (req.query as { pageId?: unknown }).pageId;
        if (typeof pageId === "string") requirePage(user, pageId); // the report also asks for the credit left on this Page's key
        return await fn(req);
      } catch (error) {
        return errorReply(reply, error);
      }
    };

  app.get("/api/spend", owner(async (req) => {
    const f = parse(Filter, req.query);
    return await spendReport({ month: f.month, pageId: f.pageId ?? null, by: f.by });
  }));

  app.get("/api/spend/requests", owner(async (req) => {
    const f = parse(Filter.extend({ month: z.string().regex(MONTH, "Use YYYY-MM"), key: z.string().max(200) }), req.query);
    return await spendRequests({ month: f.month, pageId: f.pageId ?? null, by: f.by, key: f.key });
  }));

  app.get("/api/spend/budget", owner(async () => await budgetState()));
}
