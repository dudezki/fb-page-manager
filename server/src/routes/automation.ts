import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { zonedParts, zonedToUtc } from "../analytics/time.js";
import { canUsePage, requireOwner, requirePage, requireUser } from "../auth.js";
import { AgentConfig, deployProblems, Graph } from "../automation/graph.js";
import { giveBack, takeOver } from "../automation/handover.js";
import { INSTRUCTIONS_MAX, writeInstructions } from "../automation/instructions.js";
import { playground, PlaygroundRequest } from "../automation/playground.js";
import { agentPrompt, agentSystem } from "../automation/prompt.js";
import { AutomationSettings } from "../automation/settings.js";
import {
  activity,
  ACTIVITY_FILTERS,
  AutomationError,
  dayStart,
  deploy,
  discardDraft,
  getAutomation,
  getDraftGraph,
  getWorkflow,
  overview,
  pause,
  receivesMessages,
  resume,
  rollBack,
  saveAutomationSettings,
  saveDraftGraph,
  setMode,
  getRun,
  watch,
} from "../automation/store.js";
import { TEMPLATE_IDS, templateGraph, TEMPLATES } from "../automation/templates.js";
import { config } from "../config.js";
import { getPage, listPages } from "../facebook/pages.js";
import { listSavedReplies } from "../inbox/savedReplies.js";
import { getThread } from "../inbox/store.js";
import { getPageSettings, timezoneFor } from "../pageSettings.js";
import { getProvider } from "../ai/providers.js";
import { modelName } from "../automation/modelName.js";
import { getPostAutomation, pausePosts, postOverview, PostAutomationSettings, resumePosts, runNow, savePostAutomation } from "../plan/postAutomation.js";
import { errorReply, HttpError, parse, stopSignal } from "./api.js";

/**
 * Inbox automation and Post automation. Setting them up is the super admin's: the workflow, its switch, its limits, the Playground and the
 * log. Pausing a Page and taking a chat over belong to everyone who can answer on that Page, and are logged by name.
 */
const PageParam = z.object({ id: z.string().min(1).max(64) });
const Uuid = z.object({ id: z.uuid() });
/** `replace`: the person agreed to lose the draft they have. The deployed version stays as it is. */
const StartFrom = z.object({ template: z.enum(TEMPLATE_IDS).default("quotes"), replace: z.boolean().default(false) }).strict();

export async function automationRoutes(app: FastifyInstance) {
  const route =
    <T>(fn: (req: FastifyRequest, reply: FastifyReply) => Promise<T>) =>
    async (req: FastifyRequest, reply: FastifyReply) => {
      try {
        return await fn(req, reply);
      } catch (error) {
        if (error instanceof AutomationError) return reply.code(error.status).send({ error: error.message });
        return errorReply(reply, error);
      }
    };
  const pageOf = async (req: FastifyRequest) => {
    const page = await getPage(parse(PageParam, req.params).id);
    if (!page) throw new HttpError(404, "Page not found.");
    return page;
  };
  const ownerPage = async (req: FastifyRequest) => {
    const user = requireOwner(req);
    return { user, page: await pageOf(req) };
  };
  /** A Page the person may answer on. */
  const teamPage = async (req: FastifyRequest) => {
    const user = requireUser(req);
    requirePage(user, parse(PageParam, req.params).id);
    return { user, page: await pageOf(req) };
  };
  const problemsOf = async (pageId: string, graph: Graph) => deployProblems(graph, new Set((await listSavedReplies(pageId)).map((r) => r.id)));

  /** Everything the builder shows for one Page. */
  const detail = async (pageId: string) => {
    const settings = await getPageSettings(pageId);
    const [page, automation, workflow, receives, savedReplies, timezone, ai] = await Promise.all([
      getPage(pageId),
      getAutomation(pageId),
      getWorkflow(pageId),
      receivesMessages(pageId),
      listSavedReplies(pageId),
      timezoneFor(pageId),
      getProvider("", settings, pageId),
    ]);
    return {
      page: { id: pageId, name: page!.name, pictureUrl: page!.pictureUrl },
      ...automation,
      ...workflow,
      problems: workflow.draft ? deployProblems(workflow.draft, new Set(savedReplies.map((r) => r.id))) : [],
      receives,
      savedReplies: savedReplies.map((r) => ({ id: r.id, name: r.name })),
      timezone,
      /** The AI an Agent uses until it is given its own model. */
      ai: { provider: ai.id, model: /\(([^()]+)\)\s*$/.exec(ai.label)?.[1] ?? "", name: modelName(ai.label) },
      /** False while automatic sending is locked: the server refuses On. */
      canSend: config.automaticSending,
    };
  };

  // ---- Every Page (owner) --------------------------------------------------------------------
  const listAll = async () => {
    const now = new Date();
    const pages = await listPages();
    const days = Object.fromEntries(await Promise.all(pages.map(async (p) => [p.id, dayStart(now, await timezoneFor(p.id))] as const)));
    const tz = await timezoneFor(null);
    const p = zonedParts(now, tz);
    const month = zonedToUtc(p.year, p.month, 1, 0, tz);
    const [inbox, posts] = await Promise.all([overview(days, month), postOverview(Object.keys(days), month)]);
    return { pages: inbox.map((x) => ({ ...x, posts: posts[x.id]! })) };
  };
  app.get(
    "/api/automation",
    route(async (req) => {
      requireOwner(req);
      return listAll();
    }),
  );
  app.post(
    "/api/automation/pause-all",
    route(async (req) => {
      const user = requireOwner(req);
      await Promise.all([pause(user.pageIds, user.id), pausePosts(user.pageIds, user.id)]);
      return listAll();
    }),
  );

  // ---- One Page: Post automation (owner) -----------------------------------------------------
  app.get("/api/pages/:id/post-automation", route(async (req) => getPostAutomation((await ownerPage(req)).page.id)));
  app.put(
    "/api/pages/:id/post-automation",
    route(async (req) => {
      const { user, page } = await ownerPage(req);
      await savePostAutomation(page.id, parse(PostAutomationSettings, req.body), user.id);
      return getPostAutomation(page.id);
    }),
  );
  app.post(
    "/api/pages/:id/post-automation/run",
    route(async (req, reply) => {
      const { user, page } = await ownerPage(req);
      const body = parse(PostAutomationSettings.pick({ posts: true, characterId: true, steer: true }), req.body);
      return { planId: await runNow(page.id, body, user.id, stopSignal(req, reply)) };
    }),
  );
  app.post(
    "/api/pages/:id/post-automation/pause",
    route(async (req) => {
      const { user, page } = await ownerPage(req);
      await pausePosts([page.id], user.id);
      return getPostAutomation(page.id);
    }),
  );
  app.post(
    "/api/pages/:id/post-automation/resume",
    route(async (req) => {
      const { page } = await ownerPage(req);
      await resumePosts(page.id);
      return getPostAutomation(page.id);
    }),
  );

  // ---- One Page: the workflow (owner) --------------------------------------------------------
  app.get("/api/pages/:id/automation", route(async (req) => detail((await ownerPage(req)).page.id)));

  /** With each one's steps as this Page would get them, to look at before choosing. */
  app.get(
    "/api/pages/:id/automation/templates",
    route(async (req) => {
      const savedReplies = await listSavedReplies((await ownerPage(req)).page.id);
      return { templates: TEMPLATES.map((t) => ({ ...t, graph: templateGraph(t.id, savedReplies) })) };
    }),
  );
  app.post(
    "/api/pages/:id/automation/starter",
    route(async (req) => {
      const { page } = await ownerPage(req);
      const { template, replace } = parse(StartFrom, req.body ?? {});
      if (!replace && (await getWorkflow(page.id)).draft) throw new HttpError(409, "This Page already has a workflow.");
      await saveDraftGraph(page.id, templateGraph(template, await listSavedReplies(page.id)));
      return detail(page.id);
    }),
  );

  app.put(
    "/api/pages/:id/automation/draft",
    route(async (req) => {
      const { page } = await ownerPage(req);
      const { graph } = parse(z.object({ graph: Graph }).strict(), req.body);
      await saveDraftGraph(page.id, graph);
      return { changes: (await getWorkflow(page.id)).changes, problems: await problemsOf(page.id, graph) };
    }),
  );

  app.delete(
    "/api/pages/:id/automation/draft",
    route(async (req) => {
      const { page } = await ownerPage(req);
      await discardDraft(page.id);
      return detail(page.id);
    }),
  );

  app.post(
    "/api/pages/:id/automation/deploy",
    route(async (req) => {
      const { user, page } = await ownerPage(req);
      const graph = await getDraftGraph(page.id);
      const problems = await problemsOf(page.id, graph);
      if (problems.length) throw new HttpError(409, `Can’t deploy: ${problems[0]!.message}`);
      await deploy(page.id, graph, user.id);
      return detail(page.id);
    }),
  );

  app.post(
    "/api/pages/:id/automation/rollback",
    route(async (req) => {
      const { user, page } = await ownerPage(req);
      const { versionId } = parse(z.object({ versionId: z.uuid() }).strict(), req.body);
      const ids = new Set((await listSavedReplies(page.id)).map((r) => r.id));
      await rollBack(page.id, versionId, user.id, (g) => {
        const problems = deployProblems(g, ids);
        if (problems.length) throw new AutomationError(`Can’t go back to that version: ${problems[0]!.message}`);
      });
      return detail(page.id);
    }),
  );

  app.put(
    "/api/pages/:id/automation/mode",
    route(async (req) => {
      const { user, page } = await ownerPage(req);
      const { mode } = parse(z.object({ mode: z.enum(["off", "test", "on"]) }).strict(), req.body);
      if (mode !== "off" && !(await receivesMessages(page.id))) throw new HttpError(409, "This Page isn’t receiving messages yet. Set up its Inbox webhook first.");
      await setMode(page.id, mode, user.id);
      return detail(page.id);
    }),
  );

  app.put(
    "/api/pages/:id/automation/settings",
    route(async (req) => {
      const { user, page } = await ownerPage(req);
      await saveAutomationSettings(page.id, parse(AutomationSettings, req.body), user.id);
      return detail(page.id);
    }),
  );

  // ---- One Page: trying it and writing it (owner) ----------------------------------------------
  app.post(
    "/api/pages/:id/automation/playground",
    route(async (req, reply) => {
      const { page } = await ownerPage(req);
      const body = parse(PlaygroundRequest, req.body);
      return playground(page.id, await getDraftGraph(page.id), body, stopSignal(req, reply));
    }),
  );

  app.post(
    "/api/pages/:id/automation/instructions",
    route(async (req, reply) => {
      const { page } = await ownerPage(req);
      const body = parse(z.object({ current: z.string().max(INSTRUCTIONS_MAX), config: AgentConfig.pick({ capabilities: true, details: true }) }).strict(), req.body);
      return writeInstructions(page.id, body, stopSignal(req, reply));
    }),
  );

  // "Show the full prompt": free, no AI call.
  app.post(
    "/api/pages/:id/automation/prompt",
    route(async (req) => {
      const { page } = await ownerPage(req);
      const { config } = parse(z.object({ config: AgentConfig }).strict(), req.body);
      const [settings, tz] = await Promise.all([getPageSettings(page.id), timezoneFor(page.id)]);
      return {
        system: agentSystem({ pageName: page.name, settings, config }),
        prompt: agentPrompt({
          personName: "",
          items: [{ fromPage: false, text: "(the customer's messages go here)" }],
          notes: "",
          tags: [],
          quote: {},
          details: config.details,
          collects: config.capabilities.quote,
          now: new Intl.DateTimeFormat("en-US", { timeZone: tz, dateStyle: "full", timeStyle: "short" }).format(new Date()),
        }),
      };
    }),
  );

  // ---- One Page: the log (owner) ---------------------------------------------------------------
  app.get(
    "/api/pages/:id/automation/activity",
    route(async (req) => {
      const { page } = await ownerPage(req);
      const o = parse(
        z.object({
          filter: z.enum(ACTIVITY_FILTERS).default("all"),
          range: z.enum(["today", "7d", "30d"]).default("today"),
          q: z.string().trim().max(100).default(""),
          page: z.coerce.number().int().min(0).max(1000).default(0),
        }),
        req.query,
      );
      const now = new Date();
      const today = dayStart(now, await timezoneFor(page.id));
      const from = o.range === "today" ? today : new Date(today.getTime() - (o.range === "7d" ? 6 : 29) * 86_400_000);
      return activity(page.id, { filter: o.filter, from, search: o.q, page: o.page });
    }),
  );

  /** Watch live asks this every second while it is open. */
  app.get(
    "/api/pages/:id/automation/watch",
    route(async (req) => {
      const { page } = await ownerPage(req);
      return watch(page.id, parse(z.object({ run: z.uuid().optional(), workflow: z.uuid().optional() }), req.query));
    }),
  );
  /** One message's run, with the workflow as it was. */
  app.get(
    "/api/pages/:id/automation/runs/:runId",
    route(async (req) => {
      const { page } = await ownerPage(req);
      return getRun(page.id, parse(z.object({ runId: z.uuid() }), req.params).runId);
    }),
  );

  // ---- What everyone who answers on the Page can do ----------------------------------------------
  /** For the Inbox's list header: whether the assistant is working here. No workflow, no settings, no costs. */
  app.get(
    "/api/pages/:id/automation/state",
    route(async (req) => {
      const { page } = await teamPage(req);
      const { mode, paused } = await getAutomation(page.id);
      return { mode, paused };
    }),
  );
  app.post(
    "/api/pages/:id/automation/pause",
    route(async (req) => {
      const { user, page } = await teamPage(req);
      await pause([page.id], user.id);
      const { mode, paused } = await getAutomation(page.id);
      return { mode, paused };
    }),
  );
  app.post(
    "/api/pages/:id/automation/resume",
    route(async (req) => {
      const { user, page } = await teamPage(req);
      await resume(page.id, user.id);
      const { mode, paused } = await getAutomation(page.id);
      return { mode, paused };
    }),
  );

  const chat = async (req: FastifyRequest) => {
    const user = requireUser(req);
    const thread = await getThread(parse(Uuid, req.params).id);
    if (!thread || !canUsePage(user, thread.pageId)) throw new HttpError(404, "Conversation not found.");
    return { user, thread };
  };
  app.post(
    "/api/inbox/threads/:id/take-over",
    route(async (req) => {
      const { user, thread } = await chat(req);
      await takeOver(thread.id, user.id);
      return { thread: await getThread(thread.id) };
    }),
  );
  app.post(
    "/api/inbox/threads/:id/give-back",
    route(async (req) => {
      const { user, thread } = await chat(req);
      if ((await getAutomation(thread.pageId)).mode !== "on") throw new HttpError(409, "The assistant isn’t on for this Page.");
      await giveBack(thread.id, user.id);
      return { thread: await getThread(thread.id) };
    }),
  );
}
