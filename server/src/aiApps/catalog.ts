/**
 * What a connected AI app can do, in one place: the permission each tool needs, whether a person has to approve it, and
 * what Facebook doesn't allow. The MCP endpoint, the consent page and Settings all read this list.
 */

export const SCOPES = ["pages:read", "pages:publish", "pages:manage", "messages:read", "messages:send", "pages:delete"] as const;
export type Scope = (typeof SCOPES)[number];

export const SCOPE_WORDS: Record<Scope, { name: string; about: string }> = {
  "pages:read": { name: "Read", about: "See posts, comments, reactions and numbers." },
  "pages:publish": { name: "Publish", about: "Publish and schedule posts, photos, videos and Reels." },
  "pages:manage": { name: "Manage", about: "Edit posts, change thumbnails, reply to and hide comments." },
  "messages:read": { name: "Read messages", about: "Read private Messenger chats: names, text and times." },
  "messages:send": { name: "Reply to messages", about: "Prepare replies to messages. A person sends each one in Page Manager." },
  "pages:delete": { name: "Delete", about: "Delete posts from Facebook." },
};

export interface ToolInfo {
  title: string;
  group: "Pages" | "Content" | "Community" | "Messages" | "Analytics";
  scope: Scope;
  /** Waits for a person's yes before anything changes on Facebook. */
  approval: boolean;
  /** What Facebook limits or refuses, for Settings and for the AI app. */
  limit?: string;
  /** Facebook offers no way to do this. The tool says so instead of guessing. */
  unsupported?: boolean;
}

const read = (title: string, group: ToolInfo["group"], limit?: string): ToolInfo => ({ title, group, scope: "pages:read", approval: false, limit });
const publish = (title: string, limit?: string): ToolInfo => ({ title, group: "Content", scope: "pages:publish", approval: true, limit });

export const TOOLS = {
  list_pages: read("List Pages", "Pages"),
  get_page_info: read("Page details", "Pages"),
  check_page_permissions: read("Check Page permissions", "Pages"),
  check_token_status: read("Check Page token", "Pages"),

  create_text_post: publish("Publish a text post"),
  publish_photo: publish("Publish photos", "Up to 10 JPEG or PNG photos, 10 MB each."),
  publish_video: publish("Publish a video", "A file up to 100 MB, or any size already uploaded in Page Manager."),
  publish_reel: publish("Publish a Reel", "Vertical 9:16, 3 to 90 seconds, 30 a day per Page."),
  schedule_post: publish("Schedule a post", "Between 11 minutes and 29 days ahead."),
  list_uploads: read("List uploaded movies", "Content"),
  get_posts: read("List posts", "Content"),
  get_post_details: read("Post details", "Content"),
  update_post: { title: "Edit a post", group: "Content", scope: "pages:manage", approval: true, limit: "Facebook only lets this app edit posts it published itself." },
  delete_post: { title: "Delete a post", group: "Content", scope: "pages:delete", approval: true },
  update_video_thumbnail: { title: "Change a video thumbnail", group: "Content", scope: "pages:manage", approval: true },

  get_comments: read("Read comments", "Community", "Facebook hides some people's names."),
  reply_to_comment: { title: "Reply to a comment", group: "Community", scope: "pages:manage", approval: true },
  hide_comment: { title: "Hide or show a comment", group: "Community", scope: "pages:manage", approval: false },
  get_reactions: read("Count reactions", "Community", "Totals only: Facebook doesn't say who reacted."),
  get_star_senders: { ...read("Star senders", "Community", "Facebook has no way for apps to read who sent Stars."), unsupported: true },

  list_chats: { title: "List chats", group: "Messages", scope: "messages:read", approval: false, limit: "Who wrote, when, and who still waits." },
  read_chat: { title: "Read a chat", group: "Messages", scope: "messages:read", approval: false, limit: "The last 30 messages." },
  send_message: { title: "Reply to a message", group: "Messages", scope: "messages:send", approval: true, limit: "Text only, within 24 hours of the person's last message." },

  get_page_insights: read("Page insights", "Analytics"),
  get_post_insights: read("Post insights", "Analytics"),
  get_reel_insights: read("Reel insights", "Analytics"),
  get_top_performing_content: read("Top content", "Analytics"),
  get_engagement_summary: read("Engagement summary", "Analytics"),
} satisfies Record<string, ToolInfo>;

export type ToolName = keyof typeof TOOLS;
export const TOOL_NAMES = Object.keys(TOOLS) as ToolName[];
export const toolInfo = (name: ToolName): ToolInfo => TOOLS[name];
