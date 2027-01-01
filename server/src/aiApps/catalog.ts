/**
 * What a connected AI app can do, in one place: the permission each tool needs, whether a person has to approve it, and
 * what Facebook, YouTube and Instagram don't allow. The MCP endpoint, the consent page and Settings all read this list.
 */

export const SCOPES = ["pages:read", "pages:publish", "pages:manage", "messages:read", "messages:send", "pages:delete", "youtube:read", "youtube:publish", "youtube:manage", "youtube:delete", "instagram:read", "instagram:publish", "instagram:manage", "instagram:delete"] as const;
export type Scope = (typeof SCOPES)[number];

export const SCOPE_WORDS: Record<Scope, { name: string; about: string }> = {
  "pages:read": { name: "Read", about: "See posts, comments, reactions and numbers." },
  "pages:publish": { name: "Publish", about: "Publish and schedule posts, photos, videos and Reels." },
  "pages:manage": { name: "Manage", about: "Edit posts, change thumbnails, reply to and hide comments, change the Page's picture, cover and details." },
  "messages:read": { name: "Read messages", about: "Read private Messenger chats: names, text and times." },
  "messages:send": { name: "Reply to messages", about: "Prepare replies to messages. A person presses send for each one." },
  "pages:delete": { name: "Delete", about: "Delete posts from Facebook." },
  // Apart from the Pages' own permissions, so an app connected for Facebook never gets the channel along with it.
  "youtube:read": { name: "Read YouTube", about: "See the Page's YouTube channel: its videos, comments and numbers." },
  "youtube:publish": { name: "Publish to YouTube", about: "Send videos to YouTube, now or at a set time." },
  "youtube:manage": { name: "Manage YouTube", about: "Change videos and thumbnails, reply to comments, change the channel's banner and details." },
  "youtube:delete": { name: "Delete from YouTube", about: "Delete videos from the channel." },
  "instagram:read": { name: "Read Instagram", about: "See the Page's Instagram account: its posts, comments and numbers." },
  "instagram:publish": { name: "Publish to Instagram", about: "Post Reels and photos to Instagram, Reels also at a set time, and draft captions with AI." },
  "instagram:manage": { name: "Manage Instagram", about: "Reply to and hide comments, turn them on or off, change the defaults for new posts." },
  "instagram:delete": { name: "Delete from Instagram", about: "Delete posts from the account." },
};

export interface ToolInfo {
  title: string;
  group: "Pages" | "Content" | "Community" | "Messages" | "Analytics" | "YouTube" | "Instagram";
  scope: Scope;
  /** Having one of these is enough too. */
  or?: Scope[];
  /** Waits for a person's yes before anything changes on Facebook, YouTube or Instagram. */
  approval: boolean;
  /** What Facebook limits or refuses, for Settings and for the AI app. */
  limit?: string;
  /** The same, for an app that may go past our own daily cap. */
  uncapped?: string;
  /** Facebook offers no way to do this. The tool says so instead of guessing. */
  unsupported?: boolean;
}

const read = (title: string, group: ToolInfo["group"], limit?: string): ToolInfo => ({ title, group, scope: "pages:read", approval: false, limit });
const youtube = (title: string, scope: Scope, limit?: string): ToolInfo => ({ title, group: "YouTube", scope, approval: scope !== "youtube:read", limit });
const instagram = (title: string, scope: Scope, limit?: string): ToolInfo => ({ title, group: "Instagram", scope, approval: scope !== "instagram:read", limit });
const publish = (title: string, limit?: string): ToolInfo => ({ title, group: "Content", scope: "pages:publish", approval: true, limit });

/** Who may send files besides those who publish: thumbnails belong to managing, a Reel's cover to publishing it. */
const UPLOADERS: Scope[] = ["youtube:publish", "pages:manage", "youtube:manage", "instagram:publish"];

export const TOOLS = {
  list_pages: read("List Pages", "Pages"),
  get_page_info: read("Page details", "Pages"),
  check_page_permissions: read("Check Page permissions", "Pages"),
  check_token_status: read("Check Page token", "Pages"),
  get_page_branding: read("Page picture, cover and details", "Pages", "The Page's name and username can only be changed on Facebook."),
  update_page_picture: { title: "Change the Page picture", group: "Pages", scope: "pages:manage", approval: true, limit: "JPEG or PNG, up to 10 MB." },
  update_page_cover: { title: "Change the Page cover", group: "Pages", scope: "pages:manage", approval: true, limit: "JPEG or PNG, up to 10 MB. The Page's token needs pages_manage_metadata and business_management." },
  update_page_details: { title: "Change the Page details", group: "Pages", scope: "pages:manage", approval: true, limit: "About, description and website. The Page's token needs pages_manage_metadata." },

  create_text_post: publish("Publish a text post"),
  publish_photo: publish("Publish photos", "Up to 10 JPEG or PNG photos, 10 MB each."),
  publish_video: publish("Publish a video", "A file up to 100 MB, or up to 10 GB already uploaded in Page Manager or with start_upload."),
  publish_reel: publish("Publish a Reel", "Vertical 9:16, 3 to 90 seconds, 30 a day per Page."),
  schedule_post: publish("Schedule a post", "Between 11 minutes and 29 days ahead."),
  list_uploads: read("List uploaded movies", "Content"),
  start_upload: { title: "Upload files", group: "Content", scope: "pages:publish", or: UPLOADERS, approval: false, limit: "MP4 up to 4.9 GB, JPEG or PNG up to 10 MB. Up to 20 files a call and 60 an hour; a video with its thumbnail counts once. The app has to be able to send files itself." },
  finish_upload: { title: "Finish an upload", group: "Content", scope: "pages:publish", or: UPLOADERS, approval: false },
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

  youtube_get_channel: youtube("YouTube channel", "youtube:read"),
  youtube_get_channel_settings: youtube("YouTube channel settings", "youtube:read", "The channel's name, handle and picture can only be changed in YouTube Studio."),
  youtube_update_channel: youtube("Change the YouTube channel", "youtube:manage", "Description, keywords, country and language."),
  youtube_set_banner: youtube("Change the YouTube banner", "youtube:manage", "JPEG or PNG, 16:9, at least 2048 x 1152 pixels, up to 6 MB."),
  youtube_list_videos: youtube("List YouTube videos", "youtube:read"),
  youtube_get_video: youtube("YouTube video details", "youtube:read"),
  youtube_get_analytics: youtube("YouTube numbers", "youtube:read", "Totals and the last 28 days of the whole channel."),
  youtube_get_comments: youtube("Read YouTube comments", "youtube:read", "The newest comments on the channel's videos."),
  youtube_get_upload_status: youtube("Check YouTube uploads", "youtube:read"),
  youtube_publish_video: { ...youtube("Publish to YouTube", "youtube:publish", "10 a day. A set time is 11 minutes to 29 days ahead."), uncapped: "As many a day as YouTube takes. A set time is 11 minutes to 29 days ahead." },
  youtube_retry_upload: youtube("Try a YouTube upload again", "youtube:publish"),
  youtube_cancel_upload: youtube("Stop a YouTube upload", "youtube:publish"),
  youtube_update_video: youtube("Edit a YouTube video", "youtube:manage"),
  youtube_set_thumbnail: youtube("Change a YouTube thumbnail", "youtube:manage", "JPEG or PNG, up to 2 MB."),
  youtube_reply_to_comment: youtube("Reply to a YouTube comment", "youtube:manage"),
  youtube_delete_video: youtube("Delete a YouTube video", "youtube:delete"),

  instagram_get_account: instagram("Instagram account", "instagram:read", "The account's picture, name, username, bio and website can only be changed on Instagram."),
  instagram_check_account: instagram("Check the Instagram account", "instagram:read"),
  instagram_list_posts: instagram("List Instagram posts", "instagram:read"),
  instagram_get_post: instagram("Instagram post details", "instagram:read", "A caption can't be changed after posting."),
  instagram_get_comments: instagram("Read Instagram comments", "instagram:read", "The last 30 days, on the 50 newest posts."),
  instagram_get_upload_status: instagram("Check Instagram uploads", "instagram:read"),
  instagram_list_scheduled: instagram("List scheduled Reels", "instagram:read"),
  instagram_publish_reel: instagram("Post a Reel", "instagram:publish", "A video that is on the Page: 3 seconds to 15 minutes, up to 300 MB. A set time is 11 minutes to 29 days ahead."),
  instagram_publish_upload: instagram("Post a Reel only on Instagram", "instagram:publish", "A movie from Uploads: 3 seconds to 15 minutes, up to 300 MB. A set time is 11 minutes to 29 days ahead."),
  instagram_publish_photo: instagram("Post photos only on Instagram", "instagram:publish", "1 to 10 JPEG photos, up to 8 MB each, between 4:5 (tall) and 1.91:1 (wide). Right away only."),
  instagram_change_scheduled: instagram("Change a scheduled Reel", "instagram:publish"),
  instagram_retry_post: instagram("Try an Instagram post again", "instagram:publish"),
  instagram_cancel_post: instagram("Stop an Instagram post", "instagram:publish"),
  // It posts nothing and gives back a draft, so there is nothing to approve yet.
  instagram_write_caption: { ...instagram("Draft a caption with AI", "instagram:publish", "Uses the AI budget."), approval: false },
  instagram_reply_to_comment: instagram("Reply to an Instagram comment", "instagram:manage"),
  instagram_hide_comment: instagram("Hide or show an Instagram comment", "instagram:manage"),
  instagram_set_comments: instagram("Turn comments on or off", "instagram:manage"),
  instagram_update_settings: instagram("Change the Instagram settings", "instagram:manage", "Automatic sync and the default AI answer."),
  instagram_delete_post: instagram("Delete an Instagram post", "instagram:delete"),
} satisfies Record<string, ToolInfo>;

export type ToolName = keyof typeof TOOLS;
export const TOOL_NAMES = Object.keys(TOOLS) as ToolName[];
export const toolInfo = (name: ToolName): ToolInfo => TOOLS[name];
export const onYouTube = (name: ToolName) => toolInfo(name).group === "YouTube";
export const onInstagram = (name: ToolName) => toolInfo(name).group === "Instagram";
/** Where a tool's change happens, for the words around it. */
export const platformOf = (name: ToolName) => (onYouTube(name) ? "YouTube" : onInstagram(name) ? "Instagram" : "Facebook");
/** What a person calls the place there. */
export const placeOf = (name: ToolName) => (onYouTube(name) ? "channel" : onInstagram(name) ? "account" : "Page");
/** Swaps a picture that is there now: the person sees both. */
export const comparesPictures = (name: ToolName) => ["update_page_picture", "update_page_cover", "youtube_set_banner"].includes(name);
/** Deleting: approved in Page Manager only, and never offered on a card. */
export const deletes = (name: ToolName) => ["pages:delete", "youtube:delete", "instagram:delete"].includes(toolInfo(name).scope);
