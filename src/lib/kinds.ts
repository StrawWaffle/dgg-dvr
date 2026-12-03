// Kinds of LWOD segment, by the label before the colon ("Watching: ..."), with their colours.
export const KINDS: [name: string, color: string, test: RegExp][] = [
  ["Watching", "#5f9ea0", /^(watching|ipad|meme|media)/i],
  ["Links", "#c8794a", /^(clicking links|links|r\/lsf|reddit)/i],
  ["Talking", "#6fbf8e", /^(talking w|convo w|call-ins|call ins)/i],
  ["Event", "#d9b44a", /^(events?|debate)/i],
  ["Gaming", "#8fb34a", /^"?gaming/i],
  ["Reading", "#9a86c8", /^(research|reading)/i],
  ["Slop", "#c46a8c", /slop/i],
  ["Chatting", "#8a9098", /^(chatting|tangent|\?\?\?)/i],
  ["AFK", "#4a4e55", /^afk/i],
  ["Other", "#b0a57f", /./],
];

/** The label before a chapter's colon, or "". */
export const labelKind = (label: string) => (/^([^:]{1,30}):/.exec(label)?.[1] ?? "").trim();

/** The index in KINDS of a chapter label's kind, or -1 (a label with no kind before a colon). */
export const kindOf = (label: string) => {
  const p = labelKind(label);
  return KINDS.findIndex((k) => k[2].test(p));
};

/** A chapter label without its kind. */
export const chapterBody = (label: string) => label.replace(/^[^:]{1,30}:\s*/, "");

export const kindColor = (k: number) => (k >= 0 ? KINDS[k]![1] : "#2a3330");
