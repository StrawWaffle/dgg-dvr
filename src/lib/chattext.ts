// What a chat message says about itself, read the way destiny.gg's chat (chat-gui) reads it.

/** chat-gui's regexes (assets/chat/js/regex.js): a message with one of these words marks every link
 * in it. NSFL wins over NSFW, NSFW over SPOILERS. "spoiler" (singular) counts here too. */
const TAGS: [tag: "nsfl" | "nsfw" | "spoilers", re: RegExp][] = [["nsfl", /\bNSFL\b/i], ["nsfw", /\bNSFW\b/i], ["spoilers", /\bSPOILERS?\b/i]];
export type LinkTag = "nsfl" | "nsfw" | "spoilers" | "";
export function linkTag(text: string): LinkTag {
  for (const [tag, re] of TAGS) if (re.test(text)) return tag;
  return "";
}

/** The message cut at ||spoiler|| marks: even places are plain text, odd places are hidden until clicked. */
export function spoilerParts(text: string): string[] {
  return text.split(/\|\|(.+?)\|\|/);
}

/** Words that could be chatters' names (lower case, as chat-gui's data-mentioned), for hiding
 * messages that mention someone hidden. */
export function mentionedWords(text: string, author: string): string[] {
  const own = author.toLowerCase();
  const out = new Set<string>();
  for (const m of text.matchAll(/\w{3,20}/g)) { const w = m[0].toLowerCase(); if (w !== own) out.add(w); }
  return [...out];
}

/** Names typed into the ignore box: split on spaces and commas, @ and stray punctuation dropped. */
export function typedNames(text: string): string[] {
  return [...new Set(text.split(/[\s,]+/).map((w) => w.replace(/^@/, "").replace(/[^\w]/g, "").toLowerCase()).filter((w) => w.length >= 3))];
}
