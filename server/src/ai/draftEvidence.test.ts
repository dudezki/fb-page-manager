import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultPageSettings, identityBlock, PageSettingsSchema } from "../pageSettingsSchema.js";
import { draftEvidence } from "./draftEvidence.js";

const post = (firstLine: string, hashtags: string[]) => ({
  title: "t",
  format: "reel" as const,
  publishedAt: new Date("2026-12-01T10:00:00Z"),
  views: 1000,
  engagements: 10,
  lengthSec: 20,
  firstLine,
  hashtags,
});
const group = (g: string, posts: number, medianViews: number) => ({ group: g, posts, medianViews, medianEngagements: null, medianAvgWatchSec: null });
const facts = {
  postCount: 42,
  period: { from: new Date("2026-09-22T03:00:00Z"), to: new Date("2026-12-19T03:00:00Z") },
  medianViews: 2000,
  byFormat: [group("video", 11, 1300), group("reel", 31, 4100)],
  byLength: [group("under 30 s", 18, 5200), group("30–60 s", 12, 2100), group("over 90 s", 1, 9000)],
  bestSlots: [],
  weakestSlots: [],
  topPosts: [post("Would you wear this?", ["#OOTD", "#Skye"]), post("New look today", ["#Skye"]), post("Where next?", ["#Skye", "#Travel"])],
  bottomPosts: [],
  postsPerWeek: 3,
  timezone: "Asia/Manila",
} as unknown as Parameters<typeof draftEvidence>[1];

test("a Page with nothing set adds nothing to the caption instruction", () => {
  assert.equal(identityBlock("Any Page", defaultPageSettings()), "");
});

test("persona, role and language reach the caption AI", () => {
  const text = identityBlock("Skye", { ...defaultPageSettings(), persona: "A warm virtual creator", aiRole: "persona", language: "Tagalog" });
  assert.match(text, /About this Page \(Skye\)/);
  assert.match(text, /first person/);
  assert.match(text, /in Tagalog/);
});

test("a custom instruction must be written before it can be saved", () => {
  const custom = { ...defaultPageSettings(), instructionMode: "custom" as const };
  assert.equal(PageSettingsSchema.safeParse(custom).success, false);
  assert.equal(PageSettingsSchema.safeParse({ ...custom, systemInstruction: "You write captions for this Page in a warm voice." }).success, true);
  assert.equal(PageSettingsSchema.safeParse({ ...defaultPageSettings(), timezone: "Mars/Olympus" }).success, false);
});

test("evidence is computed from the facts", () => {
  const ev = Object.fromEntries(draftEvidence({ ...defaultPageSettings(), category: "AI persona and lifestyle", aiRole: "persona" }, facts).map((e) => [e.label, e.value]));
  assert.equal(ev["Category"], "AI persona and lifestyle");
  assert.equal(ev["Post history"], "42 posts with insights, 22 Sept to 19 Dec".replace("Sept", new Date("2026-09-22T03:00:00Z").toLocaleDateString("en-GB", { month: "short" })));
  assert.equal(ev["Format"], "Reels: median 4.1K views vs 1.3K for videos (31 vs 11 posts)");
  assert.equal(ev["Length"], "under 30 s leads: median 5.2K views (18 posts)");
  assert.equal(ev["Opening lines"], "2 of the 3 most-viewed posts open with a question");
  assert.equal(ev["Hashtags on top posts"], "#Skye #OOTD #Travel");
});

test("without insights the evidence says so and lists no numbers", () => {
  const ev = draftEvidence(defaultPageSettings(), null);
  assert.deepEqual(ev.map((e) => e.label), ["Persona and role", "Post history"]);
  assert.equal(ev[1]!.value, "Not used for this draft");
});
