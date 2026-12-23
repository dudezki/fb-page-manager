import { randomUUID } from "node:crypto";
import { DEFAULT_DETAILS, type AgentConfig, type ConditionConfig, type Edge, type Exit, type Graph, type Node, type NodeKind, type NodeOf } from "./graph.js";

/**
 * Ready-made workflows a Page can start from. A template is only a starting draft: it is copied, then it is the
 * owner's to change. Each one checks for a person first and ends every path, so it passes the deploy checks as it is
 * (apart from a saved reply the Page still has to choose).
 */

export const HANDOVER_LINE = "I’ve passed this to our team. They’ll reply to you here.";

export const TEMPLATE_IDS = ["quotes", "orders", "bookings", "questions", "after_hours"] as const;
export type TemplateId = (typeof TEMPLATE_IDS)[number];

export const TEMPLATES: { id: TemplateId; name: string; about: string }[] = [
  { id: "quotes", name: "Answer and collect quotes", about: "Answers questions, gathers the details for a quote, then hands over. Sends a saved reply when you’re closed." },
  { id: "orders", name: "Take orders", about: "Answers questions, gathers the order and delivery details, then hands over for you to confirm." },
  { id: "bookings", name: "Take bookings", about: "Answers questions, gathers the service, date and time, then hands over for you to confirm." },
  { id: "questions", name: "Answer questions", about: "Answers from your saved replies and Page data, and hands over what it isn’t sure of." },
  { id: "after_hours", name: "After hours only", about: "Your team replies during business hours. The assistant answers when you’re closed." },
];

type SavedReply = { id: string; name: string };
type Build = {
  add: <K extends NodeKind>(kind: K, column: number, y: number, config: NodeOf<K>["config"]) => string;
  join: (from: string, exit: Exit, to: string) => void;
};

const COLUMN = 300;

function condition(test: ConditionConfig["test"]): ConditionConfig {
  return { test, hours: { days: [1, 2, 3, 4, 5, 6], from: "08:00", to: "21:00" }, keywords: [], tag: "" };
}

/** `details` empty: the agent only answers. */
function agent(instructions: string, details: string[]): AgentConfig {
  return {
    instructions,
    capabilities: { savedReplies: true, pageData: true, quote: details.length > 0, photo: false, note: true, tag: true, handover: true },
    model: "",
    repliesPerChat: 6,
    details: details.length ? details : [...DEFAULT_DETAILS],
  };
}

/** The trigger and the check for a person, which every workflow starts with. Returns the check. */
function opening({ add, join }: Build): string {
  const trigger = add("trigger", 0, 0, {});
  const person = add("condition", 0, 140, condition("asks_person"));
  const team = add("handover", 1, 140, { message: HANDOVER_LINE, summary: false });
  join(trigger, "next", person);
  join(person, "yes", team);
  return person;
}

/** An agent at `y` (in `column`) that hands over what it isn't sure of and, when it collects details, tags the chat and sums them up. */
function answering({ add, join }: Build, y: number, config: AgentConfig, tag = "", column = 0): string {
  const id = add("agent", column, y, config);
  join(id, "not_sure", add("handover", column + 1, y, { message: HANDOVER_LINE, summary: false }));
  if (config.capabilities.quote) {
    const tagged = add("tag", column, y + 150, { tag });
    join(id, "quote_ready", tagged);
    join(tagged, "next", add("handover", column, y + 260, { message: HANDOVER_LINE, summary: true }));
  }
  return id;
}

const BUILD: Record<TemplateId, (b: Build, savedReplies: SavedReply[]) => void> = {
  quotes(b, savedReplies) {
    const closed = savedReplies.find((r) => /clos|outside|after hours/i.test(r.name));
    const person = opening(b);
    const hours = b.add("condition", 0, 270, condition("business_hours"));
    b.join(person, "no", hours);
    b.join(hours, "no", b.add("saved_reply", 1, 270, { replyId: closed?.id ?? null, name: closed?.name ?? "", thenWait: true }));
    b.join(hours, "yes", answering(b, 400, agent("Answer customers’ questions. When someone wants a quote, get the details, then pass it to us.", [...DEFAULT_DETAILS]), "Quote"));
  },
  orders(b) {
    const instructions = "Answer customers’ questions. When someone wants to order, get the details, then pass it to us. Don’t say the order is confirmed: our team confirms it with the total.";
    b.join(opening(b), "no", answering(b, 270, agent(instructions, ["Item", "Quantity", "Delivery address", "Date needed", "Mobile number"]), "Order"));
  },
  bookings(b) {
    const instructions = "Answer customers’ questions. When someone wants to book, get the details, then pass it to us. Don’t say the time is free or the booking is confirmed: our team checks and confirms it.";
    b.join(opening(b), "no", answering(b, 270, agent(instructions, ["Service", "Date", "Time", "Number of people", "Name", "Mobile number"]), "Booking"));
  },
  questions(b) {
    b.join(opening(b), "no", answering(b, 270, agent("Answer customers’ questions. If the answer isn’t in what you know about the Page, pass it to us.", [])));
  },
  after_hours(b) {
    const person = opening(b);
    const hours = b.add("condition", 0, 270, condition("business_hours"));
    b.join(person, "no", hours);
    // The team is there, so the customer hears from a person and not from a hand-over line.
    b.join(hours, "yes", b.add("handover", 0, 400, { message: "", summary: false }));
    b.join(hours, "no", answering(b, 270, agent("We’re closed right now. Answer customers’ questions, and tell them our team will reply when we open if they need more.", []), "", 1));
  },
};

/** A fresh copy of a template, with its own step ids. */
export function templateGraph(id: TemplateId, savedReplies: SavedReply[] = []): Graph {
  const nodes: Node[] = [];
  const edges: Edge[] = [];
  BUILD[id](
    {
      add: (kind, column, y, config) => {
        const step = randomUUID().slice(0, 8);
        nodes.push({ id: step, kind, x: column * COLUMN, y, config } as Node);
        return step;
      },
      join: (from, exit, to) => void edges.push({ from, exit, to }),
    },
    savedReplies,
  );
  return { nodes, edges };
}
