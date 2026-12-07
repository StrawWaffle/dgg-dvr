// Online handles as they sound. Speech-to-text writes what it hears ("forethought", "bad empanada"),
// so a search for the handle as written also looks for how it's said. Keys are handles as tokens()
// makes them (lower case, no spaces); values are what speech gives, each matched as a phrase. A
// handle Whisper may write as is (its prompt lists the wiki's names) still matches itself too.
// Seeded from the Destiny wiki's people (pages.json members, redirects.json nicknames, Dec 2026) plus
// hand entries; left out where the spoken form is an everyday phrase ("Jstlk" as "just like").
export const SPOKEN: Record<string, string[]> = {
  "4thot": ["forethought", "for thought", "four thought", "4 thought"],
  awooga: ["a wooga", "ah wooga"],
  ahrelevant: ["a relevant", "ah relevant", "rele"],
  rele: ["ahrelevant", "a relevant"],
  badempanada: ["bad empanada"],
  booksmarts: ["book smarts"],
  brainrotpolitics: ["brain rot politics"],
  contrapoints: ["contra points"],
  dariusirl: ["darius irl", "darius"],
  demonmama: ["demon mama"],
  devinnash: ["devin nash"],
  dougofca: ["doug of ca", "doug of california", "doug"],
  econoboi: ["econoboy", "econo boy", "econo boi"],
  hasanpiker: ["hasan piker", "hasan"],
  imreallyimportant: ["im really important", "i am really important"],
  iri: ["im really important"],
  jadeisaboss: ["jade is a boss", "jade"],
  lilypichu: ["lily pichu"],
  lonerbox: ["loner box"],
  mercoffdaperc: ["merc off the perc", "merc off da perc", "merk off the perc"],
  mikefrompa: ["mike from pa", "mike from pennsylvania"],
  mindwaves: ["mind waves"],
  mrmouton: ["mr mouton", "mister mouton", "mouton", "moot"],
  notsoerudite: ["not so erudite"],
  nse: ["not so erudite"],
  paulsego: ["pauls ego"],
  peachachoo: ["peach a choo", "peachy choo"],
  pfjung: ["pf jung", "p f jung"],
  prsek: ["persek", "pursek", "per sek"],
  pxie: ["pixie"],
  qorantos: ["corantos", "quorantos", "quiznos"],
  ragepope: ["rage pope"],
  remthebathboi: ["rem the bath boy", "rem"],
  rum1n8: ["ruminate"],
  sillyserious: ["silly serious"],
  thesillyserious: ["the silly serious", "silly serious"],
  soypill: ["soy pill"],
  thesoypill: ["the soy pill", "soy pill"],
  straighterade: ["straighter aid", "straight a raid"],
  tayborsnapping: ["taybor snapping", "tabor snapping"],
  trainwreckstv: ["trainwrecks tv", "train wrecks", "trainwrecks", "train wreck"],
  trainwrecks: ["train wrecks", "train wreck"],
  turkeytom: ["turkey tom"],
  ukrainianana: ["ukrainian ana"],
  vegangains: ["vegan gains"],
  wesbtw: ["wes by the way", "wes btw", "wes"],
  wickedsupreme: ["wicked supreme"],
  xenathewitcher: ["xena the witcher", "xena"],
  adammockler: ["adam mockler"],
  alexandrabotez: ["alexandra botez"],
  briannawu: ["brianna wu"],
  farhakhalidi: ["farha khalidi"],
  kellyjean: ["kelly jean"],
  laurendelaguna: ["lauren delaguna", "lauren de la guna"],
  michaelbeyer: ["michael beyer"],
};

/** The handle a spoken form belongs to ("bad empanada" -> "badempanada"), for a quoted phrase typed
 * the spoken way. Only spoken forms of two words or more: a single word is searched as itself. */
export const HANDLE_OF: Record<string, string> = (() => {
  const out: Record<string, string> = {};
  for (const [h, forms] of Object.entries(SPOKEN)) for (const f of forms) if (f.includes(" ") && !(f in out)) out[f] = h;
  return out;
})();
