/**
 * The built-in emoji set for captions (Figma 33): common emoji in groups, each with search words. No library.
 * Entries are "emoji words…", split on the first space.
 */
export interface EmojiGroup {
  id: string;
  label: string;
  icon: string;
  items: { char: string; words: string }[];
}

const RAW: [string, string, string, string[]][] = [
  ["smileys", "Smileys", "😀", [
    "😀 grin happy smile", "😃 smile happy", "😄 smile laugh", "😁 grin teeth", "😆 laugh squint", "😅 sweat laugh nervous", "🤣 rofl rolling laugh", "😂 tears joy laugh lol",
    "🙂 slight smile", "🙃 upside down", "😉 wink", "😊 blush smile", "😇 angel innocent", "🥰 love hearts smile", "😍 heart eyes love", "🤩 star struck wow",
    "😘 kiss blow", "😗 kiss", "😚 kiss closed eyes", "😋 yum tasty", "😛 tongue", "😜 wink tongue crazy", "🤪 zany crazy", "😝 tongue squint",
    "🤗 hug", "🤭 giggle oops", "🤫 shh quiet secret", "🤔 thinking hmm", "😐 neutral", "😑 expressionless", "😶 no mouth", "😏 smirk",
    "😒 unamused", "🙄 eye roll", "😬 grimace awkward", "😌 relieved calm", "😔 pensive sad", "😪 sleepy", "😴 sleep zzz", "😷 mask sick",
    "🥵 hot", "🥶 cold freezing", "🥴 woozy dizzy", "🤯 mind blown", "🤠 cowboy", "🥳 party celebrate", "😎 cool sunglasses", "🤓 nerd",
    "😕 confused", "😟 worried", "🙁 frown sad", "😮 wow open mouth", "😲 astonished shock", "😳 flushed embarrassed", "🥺 pleading puppy eyes", "😢 cry sad tear",
    "😭 sob crying", "😱 scream scared", "😤 huff proud", "😡 angry mad", "🤬 swearing angry", "😈 devil smirk", "💀 skull dead lol", "🤡 clown",
    "👻 ghost boo", "👽 alien", "🤖 robot", "💩 poop", "😺 cat smile", "😻 cat heart eyes", "🙈 see no evil monkey", "🙊 speak no evil monkey",
  ]],
  ["hearts", "Hearts", "❤️", [
    "❤️ red heart love", "🧡 orange heart", "💛 yellow heart", "💚 green heart", "💙 blue heart", "💜 purple heart", "🖤 black heart", "🤍 white heart",
    "🤎 brown heart", "🩷 pink heart", "🩵 light blue heart", "💕 two hearts", "💞 revolving hearts", "💓 beating heart", "💗 growing heart", "💖 sparkling heart",
    "💘 cupid arrow heart", "💝 heart ribbon gift", "💟 heart decoration", "❣️ heart exclamation", "💔 broken heart", "❤️‍🔥 heart on fire", "❤️‍🩹 mending heart", "💌 love letter",
    "💋 kiss lips", "🫶 heart hands", "😘 kiss", "🥰 in love", "😍 heart eyes", "💑 couple love", "💏 kiss couple", "🌹 rose",
  ]],
  ["hands", "People", "👋", [
    "👋 wave hello hi bye", "🤚 raised hand", "✋ hand stop high five", "🖐️ hand fingers", "👌 ok perfect", "🤌 pinched italian", "✌️ peace victory", "🤞 fingers crossed luck",
    "🤟 love you", "🤘 rock on", "🤙 call me shaka", "👈 left point", "👉 right point", "👆 up point", "👇 down point", "☝️ index up",
    "👍 thumbs up like yes", "👎 thumbs down no", "✊ fist", "👊 punch fist bump", "👏 clap applause", "🙌 raise hands celebrate", "👐 open hands", "🤲 palms up",
    "🤝 handshake deal", "🙏 pray thanks please", "✍️ writing", "💅 nails", "💪 strong muscle flex", "🦵 leg", "👀 eyes look", "👄 lips mouth",
    "💁‍♀️ hair flip sassy", "🙋‍♀️ raise hand", "🤷‍♀️ shrug", "🤦‍♀️ facepalm", "💃 dance dancer", "🕺 dance man", "👯‍♀️ besties dancing", "🧘‍♀️ yoga calm",
    "👸 princess queen", "👰 bride wedding", "🤰 pregnant", "👶 baby", "👩‍❤️‍👨 couple", "👨‍👩‍👧 family", "🧚‍♀️ fairy", "🧜‍♀️ mermaid",
  ]],
  ["nature", "Nature", "🌸", [
    "🌸 cherry blossom flower", "🌺 hibiscus flower", "🌻 sunflower", "🌷 tulip", "🌹 rose", "💐 bouquet flowers", "🌼 blossom", "🪷 lotus",
    "🌿 herb leaves", "🍀 clover luck", "🍁 maple leaf autumn", "🍂 fallen leaves fall", "🌴 palm tree beach", "🌵 cactus", "🌲 tree pine", "🌊 wave ocean sea",
    "☀️ sun sunny", "🌤️ sun cloud", "🌈 rainbow", "☁️ cloud", "🌧️ rain", "⛈️ storm", "❄️ snow snowflake", "⛄ snowman",
    "🌙 moon night", "⭐ star", "🌟 glowing star", "✨ sparkles shine", "💫 dizzy star", "🔥 fire hot lit", "⚡ lightning", "💧 drop water",
    "🐶 dog puppy", "🐱 cat kitten", "🐰 bunny rabbit", "🦊 fox", "🐻 bear", "🐼 panda", "🐨 koala", "🦋 butterfly",
    "🐝 bee", "🐞 ladybug", "🐢 turtle", "🐬 dolphin", "🦄 unicorn", "🐥 chick", "🦢 swan", "🕊️ dove peace",
  ]],
  ["food", "Food", "🍓", [
    "🍓 strawberry", "🍒 cherries", "🍑 peach", "🍉 watermelon", "🍋 lemon", "🍍 pineapple", "🥭 mango", "🍌 banana",
    "🍇 grapes", "🥑 avocado", "🥥 coconut", "🍎 apple", "🍕 pizza", "🍔 burger", "🍟 fries", "🌮 taco",
    "🍣 sushi", "🍜 ramen noodles", "🍝 pasta", "🍚 rice", "🥗 salad", "🍳 egg breakfast", "🥞 pancakes", "🧇 waffle",
    "🍰 cake slice", "🎂 birthday cake", "🧁 cupcake", "🍩 donut", "🍪 cookie", "🍫 chocolate", "🍦 ice cream", "🍿 popcorn",
    "☕ coffee", "🍵 tea", "🧋 bubble tea boba", "🥤 drink soda", "🍹 cocktail", "🍷 wine", "🥂 cheers toast", "🍾 champagne",
  ]],
  ["travel", "Travel", "✈️", [
    "✈️ plane travel flight", "🚗 car", "🚕 taxi", "🚌 bus", "🚆 train", "🚲 bike", "🛵 scooter", "⛵ sailboat",
    "🚀 rocket launch", "🗺️ map", "🧳 luggage suitcase", "🏖️ beach", "🏝️ island", "⛰️ mountain", "🏔️ snowy mountain", "🏕️ camping",
    "🌅 sunrise", "🌇 sunset city", "🌃 night city", "🏙️ cityscape", "🗼 tower", "🗽 statue liberty", "🎡 ferris wheel", "🎢 roller coaster",
    "🏠 home house", "🏨 hotel", "⛪ church", "🕌 mosque", "🏰 castle", "🌋 volcano", "🗻 fuji", "📍 pin location",
  ]],
  ["fun", "Activities", "🎉", [
    "🎉 party tada celebrate", "🎊 confetti", "🎈 balloon", "🎁 gift present", "🎀 ribbon bow", "🎄 christmas tree", "🎃 halloween pumpkin", "🎆 fireworks",
    "🎇 sparkler", "🧨 firecracker", "🎂 birthday", "🏆 trophy win", "🥇 gold medal first", "⚽ soccer football", "🏀 basketball", "🏐 volleyball",
    "🎾 tennis", "🏋️‍♀️ gym workout", "🧘 yoga", "🏊‍♀️ swim", "🎮 game", "🎲 dice", "🎯 target goal", "🎨 art paint",
    "🎬 movie film action", "🎤 mic sing", "🎧 headphones music", "🎵 music note", "🎶 music notes song", "🎸 guitar", "🎹 piano", "📸 camera photo",
  ]],
  ["symbols", "Objects & symbols", "💡", [
    "💡 idea bulb", "📱 phone", "💻 laptop", "📷 camera", "🎥 video camera", "📺 tv", "⏰ alarm clock", "⌛ hourglass time",
    "💰 money bag", "💸 money flying", "💎 gem diamond", "👑 crown queen king", "👗 dress", "👠 heels shoes", "👜 handbag", "🕶️ sunglasses",
    "💄 lipstick makeup", "💍 ring engaged", "📚 books", "✏️ pencil", "📌 pin", "🔗 link", "🔒 lock", "🔑 key",
    "✅ check done yes", "❌ cross no", "⚠️ warning", "❗ exclamation", "❓ question", "💯 hundred perfect", "🆕 new", "🆓 free",
    "➡️ right arrow", "⬅️ left arrow", "⬆️ up arrow", "⬇️ down arrow", "🔝 top", "🔜 soon", "♻️ recycle", "✔️ check mark",
    "🔴 red circle", "🟠 orange circle", "🟡 yellow circle", "🟢 green circle", "🔵 blue circle", "🟣 purple circle", "⚫ black circle", "⚪ white circle",
  ]],
];

export const EMOJI_GROUPS: EmojiGroup[] = RAW.map(([id, label, icon, items]) => ({
  id,
  label,
  icon,
  items: items.map((e) => {
    const i = e.indexOf(" ");
    return { char: e.slice(0, i), words: e.slice(i + 1) };
  }),
}));

const RECENT_KEY = "caption-emoji-recent";
export function recentEmoji(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string").slice(0, 24) : [];
  } catch {
    return [];
  }
}
export function rememberEmoji(char: string) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([char, ...recentEmoji().filter((c) => c !== char)].slice(0, 24)));
  } catch {
    /* storage full or blocked: Recent just stays as it was */
  }
}
