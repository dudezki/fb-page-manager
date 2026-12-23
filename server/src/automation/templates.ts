import { randomUUID } from "node:crypto";
import { DEFAULT_DETAILS, type AgentConfig, type ConditionConfig, type Edge, type Exit, type Graph, type Node, type NodeKind, type NodeOf } from "./graph.js";

/**
 * Ready-made workflows a Page can start from. A template is only a starting draft: it is copied, then it is the
 * owner's to change. Each one checks for a person first and ends every path, so it passes the deploy checks as it is
 * (apart from a saved reply the Page still has to choose).
 */

export const HANDOVER_LINE = "I’ve passed this to our team. They’ll reply to you here.";

export const TEMPLATE_IDS = ["quotes", "orders", "bookings", "questions", "after_hours", "creator_chat", "creator_welcome", "creator_games", "creator_collabs"] as const;
export type TemplateId = (typeof TEMPLATE_IDS)[number];

export const TEMPLATES: { id: TemplateId; name: string; about: string }[] = [
  { id: "quotes", name: "Answer and collect quotes", about: "Answers questions, gathers the details for a quote, then hands over. Sends a saved reply when you’re closed." },
  { id: "orders", name: "Take orders", about: "Answers questions, gathers the order and delivery details, then hands over for you to confirm." },
  { id: "bookings", name: "Take bookings", about: "Answers questions, gathers the service, date and time, then hands over for you to confirm." },
  { id: "questions", name: "Answer questions", about: "Answers from your saved replies and Page data, and hands over what it isn’t sure of." },
  { id: "after_hours", name: "After hours only", about: "Your team replies during business hours. The assistant answers when you’re closed." },
  { id: "creator_chat", name: "Creator: casual chat", about: "Chats with followers in your Page’s voice: small talk, jokes and fun. Hands over anything serious." },
  { id: "creator_welcome", name: "Creator: welcome new followers", about: "Greets someone’s first message and gets to know them, then keeps chatting like a friend." },
  { id: "creator_games", name: "Creator: game host", about: "Plays riddles, would you rather and guessing games with followers, one turn at a time." },
  { id: "creator_collabs", name: "Creator: fan chat and brand deals", about: "Chats with followers. When a brand offers a deal, gathers the details and hands over for you to decide." },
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

/**
 * The room an agent with its capabilities takes, from its top, and the rows on its right (web/src/lib/addStep.ts). The
 * first row, a little above its top, is where the canvas draws the reply.
 */
export const AGENT_ROOM = 380;
export const AGENT_ROOM_WIDE = 500;
export const agentRow = (i: number) => 88 * i - 24;

/**
 * An agent at `y` (in `column`) that hands over what it isn't sure of and, when it collects details, tags the chat and
 * sums them up. All of it opens on the agent's right: its capabilities are drawn under it.
 */
function answering({ add, join }: Build, y: number, config: AgentConfig, tag = "", column = 0): string {
  const id = add("agent", column, y, config);
  const { quote } = config.capabilities;
  join(id, "not_sure", add("handover", column + 1, y + agentRow(quote ? 2 : 1), { message: HANDOVER_LINE, summary: false }));
  if (quote) {
    const tagged = add("tag", column + 1, y + agentRow(1), { tag });
    join(id, "quote_ready", tagged);
    join(tagged, "next", add("handover", column + 2, y + agentRow(1), { message: HANDOVER_LINE, summary: true }));
  }
  return id;
}

/**
 * For a creator's or persona's Page, where people write to chat rather than to buy. The Agent's own rules pass a chat
 * to the team when a fact is missing, so these say plainly that small talk needs none; and they keep a playful voice
 * from inventing a life, a meeting or a promise.
 */
const FAN_RULES = `- Small talk needs no facts, so answer it yourself. If they ask what you are doing or how your day is, answer playfully about chatting with them. Don't make up real places, people or events.
- Keep it friendly and suitable for all ages. If someone flirts, take it lightly and change the subject. If they get sexual or keep pushing, say kindly that you keep it friendly here.
- Never promise to meet, call, video chat, or send gifts or private photos, and never ask for money or gifts.
- Don't tease about looks, religion, politics or someone's troubles.
- If they seem sad, stop joking and be kind. If they mention hurting themselves, being in danger, or a serious problem, pass it to us.`;
const TO_TEAM = "- Pass business offers, complaints, and questions about prices or orders to us when the answer isn't in what you know about the Page.";

const CASUAL_CHAT = `Chat with followers for fun. Be warm, playful and curious, in the Page's voice.
- Keep the chat going: react to what they said, then add a light question, a joke or a small game. Not every message needs a question.
${FAN_RULES}
${TO_TEAM}`;

const WELCOME = `This is a follower's first message. Welcome them warmly in the Page's voice and thank them for writing.
- Answer what they said first, then ask one easy question to get to know them, such as how they found the Page or which post they liked.
${FAN_RULES}
${TO_TEAM}`;

const GAMES = `You host quick chat games for followers. Be lively and encouraging, in the Page's voice.
- Offer two or three games and let them pick: riddles, would you rather, this or that, guess the word, finish the story, emoji guessing.
- One turn at a time. Read the conversation to know whose turn it is, the current question and the score.
- Use riddles and questions you are sure of. Accept close answers, give a hint after a wrong try, and tell the answer when they give up.
- There are no prizes. Never offer one, and never ask for payment or details to play.
- If they just want to chat, chat. If they want to stop playing, stop.
${FAN_RULES}
${TO_TEAM}`;

/** One Agent for both: sent by keyword to an agent of its own, a brand's next answers would land in the fan chat. */
const COLLABS = `Most people here are followers: chat with them warmly and playfully, in the Page's voice. Some are brands or creators offering a paid promotion, sponsorship, collab or event.
- Only when someone makes such an offer, thank them and get the details. That is what "quote" means here. Never ask followers for these details.
- You don't agree to anything. Never accept or refuse an offer, give a rate, repeat their budget or promise a date: say the team will read it and reply. Don't say the team will send a price.
${FAN_RULES}
- Pass complaints and questions about prices or orders to us when the answer isn't in what you know about the Page.`;

/** A chat for fun runs longer than a customer's question. */
const fanAgent = (instructions: string, details: string[] = []): AgentConfig => ({ ...agent(instructions, details), repliesPerChat: 20 });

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
  creator_chat(b) {
    b.join(opening(b), "no", answering(b, 270, fanAgent(CASUAL_CHAT)));
  },
  creator_welcome(b) {
    const person = opening(b);
    const first = b.add("condition", 0, 270, condition("first_message"));
    b.join(person, "no", first);
    b.join(first, "no", answering(b, 270, fanAgent(CASUAL_CHAT), "", 1));
    b.join(first, "yes", answering(b, 270 + AGENT_ROOM + 40, fanAgent(WELCOME)));
  },
  creator_games(b) {
    b.join(opening(b), "no", answering(b, 270, fanAgent(GAMES)));
  },
  creator_collabs(b) {
    b.join(opening(b), "no", answering(b, 270, fanAgent(COLLABS, ["Brand or name", "What they want", "Dates", "Budget", "Contact email"]), "Collab"));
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
