# DGG DVR

Tests for a replacement of vyneer.me/vods: Destiny's streams with destiny.gg chat
replayed beside them. Test build at https://strawwaffle.dev/dgg-dvr/ (noindex,
not linked from strawwaffle.dev yet), built with Astro and TypeScript and published by `.github/workflows/pages.yml`.

## How it fits together

- Video: OmniBased's YouTube uploads (channel `UClt_id2lCH-wIFjiMWSMCWA`),
  full Kick VODs re-uploaded automatically, embedded with YouTube's privacy-enhanced
  player (youtube-nocookie.com). The build looks up the current `www-widgetapi.js` from
  `www.youtube.com/iframe_api` so visitors' browsers skip that request, which sets YouTube's
  cookies; the page falls back to it if the lookup failed.
- Chat: `vyneer.me/tools/logs?from=…&to=…` (CORS `*`), fetched by the page in
  30-minute pieces.
- Start times: `site/data/vods.json`, built ahead of time. No server needed;
  a daily GitHub Action would run the two scripts below.

## Lists other apps read

Glorp (the destiny.gg Android app) reads `site/data/vods.json` and
`site/data/kick-vods.json` straight from the site, every time its Stream
replays screen opens. `site/data/app.json` says which format they're in:
`{"format": 1}`. Installed copies of Glorp can't be changed, so:

- Adding a field, or a row, is always fine: Glorp skips fields it doesn't know.
- Renaming, removing or reshaping a field breaks installed copies. If that's
  ever needed, raise `format` in the same push. Glorp checks it before reading
  the lists, and a copy that knows only an older format says to update Glorp
  instead of reading them wrong.

## Scripts (`python -I scripts/<name>.py`)

- `match.py [videos.tsv]`: OmniBased uploads (a TSV index of earlier uploads plus
  the RSS feed) matched to Kick's VOD list by date and length (±3 s). Writes
  `data/vods.json`.
- `sync_check.py <id> [--around ISO]`: times a video from chat alone. Rare
  words in its captions are matched to chat messages using the same word; the
  gaps pile up at the start time plus chat's reaction lag. Also answers per hour
  of video, to catch cuts and drift. Captions are read from `$CAPTIONS_DIR`.
- `ocr_time.py [ids… | --missing]`: for videos with no captions. Grabs three
  1080p frames per video (`frames.py`: the MP4's index, then only the bytes of
  the fragment holding each time, ~10 s a frame), reads them with Windows'
  built-in OCR (`ocr.ps1`) and finds the on-screen destiny.gg chat lines in
  vyneer.me's logs (`ocr_match.py`); the newest line on screen dates the frame.
  On five Kick-timed streams it lands 3-8 s early (the overlay's delay), so the
  index adds 6 s (`OCR_LAG`). Frames where chat isn't on screen (games, AFK)
  give nothing. Results in `data/ocr_timing.json`.
- `build_index.py [ids…]`: `site/data/vods.json`. Where Kick saved a stream in pieces (it stopped
  recording and started again) and the upload joins them end to end (their lengths add up to the
  upload's), the stream starts at the first piece and gets `joins`: `[video time, seconds missing]`
  at each join, so chat, chapters and the clock skip the gap and the player goes from one piece
  to the next. Kept in `data/kick-parts.json` for after Kick deletes the pieces.
- `transcripts.py [--force] [ids…]`: what was said, for transcript search:
  `data/transcripts/<id>.txt` (committed; one line per 10 s, `<second>	<words>`)
  for every stream with captions and no transcript yet. Captions are read from
  `$CAPTIONS_DIRS` (separated like PATH), `$CAPTIONS_DIR`, then `data/captions`;
  a VTT (yt-dlp's, per-word times) beats Filmot's word list. Missing captions
  are fetched with the Workshop's transcript tool (`search.py fetch`), not here.
- `kick_captions.py [--budget MIN] [--channel NAME…] [--list]`: Kick's own captions (English,
  written while the stream is live) for every recording in `site/data/kick-vods.json`: Destiny's,
  anythingelse's and the channels chat embedded. Read from the recording's subtitle playlist, one
  ~12 s piece every 2 s (resumable, cached in `data/cache/kick-subs/`), into
  `data/transcripts/kick-<recording>.txt` plus its entry in `data/transcripts/tapes.json` (category,
  channel, title, times, playlist, expiry). Destiny's first, then anythingelse's, then the rest, newest
  first. Kept after Kick deletes a recording; the search marks those unplayable. Many small channels
  have no captions (noted and skipped). `embeds.py` also notes the YouTube videos among chat's top
  embeds (`data/youtube-embeds.json`, from the archive, which has their ids; the older history has
  titles only), and the updater fetches their captions like an upload's.
- `movies.py`: `site/data/movies.json`, chat's movie nights for the overview's DINKDONK channel, from
  dinkdonk.mov's watch log (by Mitch) through Glorp's API (`/movies`). Lengths and years are Wikidata's
  (CC0, by IMDb id, 400 ids a query; IMDb's own files may not be republished), kept in
  `data/movie-lengths.json`; a rated film it doesn't know takes the time from its start to its rating's
  close, `MOVIE_RATINGS` (10) a run. The log's time is when somebody entered it: usually within ten
  minutes of the film starting, now and then 20 to 45 off, and for about 100 entries only the date is
  known (midnight in New York to the second), which open that whole day.
- `polls.py [--all]`: `site/data/polls/<month>.json`, destiny.gg's chat polls since 2022 for the replay
  (vyneer's logs don't have them), from the archive's `/polls`, with who started each. Before 9 Nov 2026
  they're mitchdev.net's, with Mitch's permission. A run rewrites this month and the one before.
- `events.py [--all]`: `site/data/events/<day>.json`, what chat showed between its messages since 9 Nov 2026
  and vyneer's logs leave out: deaths, donations (with the name of their TTS recording on
  r2cdn.destiny.gg), subs and gifts, pins, mutes and bans, from the archive's `/events?frame=true`. The archive has a
  day after its nightly job, so they come a day late. Before that, from 6 Jan 2026,
  they're Linkers' (`linkers_events.py`, run once; pizza's OK): no deaths or pins, and TTS from 27 Jul on. `src/lib/events.ts` puts them among the chat's lines.
- `tts.py`: `site/data/tts/<month>.json`, when each donation was read out on stream (often long after chat showed it), for the
  TTS card over chat, which links to its page on destiny.gg. From the archive's `/tts`, its live recorder's log of destiny.gg's TTS player since 1 Jan 2027, pauses
  included; before that, from 27 Jul 2026, from destiny.gg's TTS pages (`tts.py <corpus.jsonl>`, run once), which don't know pauses. The times are the player's; the voice is in the recording 3 to 6.5 s
  later (the stream's delay), so the card waits `TTS_LAG` (5 s).
- `edits.py`: `site/data/edits.json`, which moments of his streams the videos on Destiny's YouTube channel were cut from. Runs of
  five words in a video's captions are looked up in the transcripts of the streams of the 45 days before it (YouTube's, Kick's or our
  own); where the offset between them changes, the video was cut. No AI, about a second a video; the captions are asked for one
  every 30 s, 8 a run, back to January 2026 (`data/edits.json`: what was tried). A video whose stream has no transcript yet is tried
  again for three weeks. `--again [ID ...]` places them anew from the captions kept in `data/captions`.
  What a placed video says goes to `data/transcripts/edits/<id>.txt` for the player's SAID (the search over streams leaves these out). Chat and SAID
  have a line at each cut saying how much was left out; in chat, a click on it shows what chat said there (cuts up to 10 minutes).
- `emote_history.py`: mirrors dgg-archive's history of destiny.gg's emotes and
  flairs (every version of `emotes.css`, `flairs.css`, `flairs.json` with when
  it held, when each word was an emote, and every image) into
  `site/data/emote-history/`, fetching only what's new (all but the two index
  files are named by content). The replay shows each moment with the emotes
  and flairs chat had then, switching when the replay crosses a change; a
  removed emote typed later is plain text, as chat showed it. `ARCHIVE_URL` is
  the archive's address; keep it out of the repo.

The pages are Astro 7 and TypeScript, no UI framework:

- One page holds both views (`src/components/Shell.astro`); `index.astro` and
  `watch.astro` are that page with the overview's or the player's code loaded
  first. `src/app.ts` routes between them without a page load (old `/?v=`
  links still open the player). On the overview a playing tape carries on in
  a corner, the miniplayer (`src/player/mini.ts`, moved by CSS only; `i`
  toggles it).
- `src/lib/`: what both use and the tests cover: times, time zones, the
  chat-to-video time mapping (`sync.ts`, the same numbers as Glorp's DvrTest),
  the emote history, links, the player's list (`tapes.ts`).
- A film's replay (`src/lib/films.ts`) is the chat replay without video (`player/clock.ts`,
  `watch.html?chat=<unix>&len=<s>&title=`) with `&run=<s>`: the film starts 30 minutes in unless `&film=<s>`
  says otherwise, and it opens 5 minutes before. FILM STARTS HERE sets that start for this browser
  (`dvr:film-starts`) and for links copied from it. Before, during and after the film are its chapters.
- `src/lib/moments.ts` and `src/player/moments.ts`: the marks over the activity strip and the card over
  chat. Nukes are read from the chat loaded (a moderator's `!nuke`/`!meganuke`, Bot's "Dropping the NUKE
  on N victims", each later catch, `!aegis`), emote moments from how many people used an emote in 15 s
  against how often this stream uses it, polls from `data/polls`, donations read out from `data/tts`. EMOTES on the deck makes the strip
  count the people using the emotes picked.
- `src/player/kick.ts` also has AUDIO ONLY (in the quality menu) and picture in picture (`p`). Kick has no sound-only version, so the
  smallest one is fetched and `soundOnly` keeps the picture from the browser, which then treats it as audio. `qol.ts` keeps the
  screen on while a Kick recording or chat without video plays; not with only the sound.
- `src/player/edits.ts` (`src/lib/cuts.ts`): a video from `data/edits.json` plays with the chat of the moments it shows. Its tape has a
  clock of its own; chat, polls and read-outs are moved onto it as they load, so nothing else knows about the cuts. The bar
  under it goes on in the whole stream, and a stream's CHAPTERS end with the videos cut from it.
- `src/player/room.ts` (`src/lib/rooms.ts`): watching together, the ROOM tab. A room is a link (`&room=<id>`): play, pause, seeks,
  speed and the stream itself are shared, and people talk in a chat drawn by `chat.ts`'s `feed`. The server is the sign-in
  service's `auth/src/rooms.ts` over a WebSocket (`/dgg-dvr/auth/room`), in memory only, so a deploy of `auth/` drops
  the rooms for a moment: browsers reconnect, and the host's (which holds the room's key) opens the room again. The
  server's clock is the one everybody keeps to. The host gives and takes the remote, hands the room over, removes people.
  An empty room goes after 10 minutes; one with only guests left closes after an hour without a host.
  Names are typed (shown with the guest icon) or a destiny.gg account's, with the flairs it had at its last sign-in
  (`users.flairs`).
- The room's chat looks and behaves like destiny.gg's: `feed` in `chat.ts` draws it (own lines, lines with your name,
  somebody talking on, focus on a name, `/me`), `src/player/roominput.ts` is the box under it, `src/lib/chatwords.ts` the
  rules for suggestions (Tab, `@`, Shift), the arrow keys and who said your name. chat-gui's stylesheets and images may
  not be changed and republished (CC BY-NC-ND), so the styles are our own, made to match; its behaviour was read
  (`autocomplete.js`, `history.js`) and written anew. No whispers, polls, moderation or favourite emotes.
- In a room small gaps are made up by playing a little faster or slower (`keepUp`), bigger ones by a jump. CATCH UP
  (`catchUp` in `room.ts`) plays at 1.25 to 2x from here, or from where the room began (`from`, kept by the server), until
  it's level; the bar under the video has it for who comes late or went off on their own.
- Players move by themselves (starting, loading, a live stream finding its place, ads), so a guest only leaves the room's
  time when they pressed or clicked something (`theirDoing`), YouTube's frame included. The player that last played, paused
  or moved it leads: it isn't corrected, it says where it is. Live streams: judge by what's loaded (`ahead`), not by
  YouTube's isAtLiveHead, which says yes up to ten seconds behind. Behind live, GO LIVE and CATCH UP, for the room too.
- A Kick channel's own link plays the recording Kick makes as it streams: the ones in `/now.json` at once, others through
  `/api/kick-video/<channel>/live` (signed in, counted like VOD lookups, kept two minutes on the home server).
- Trying this with real YouTube: a visible Chrome window (not headless) on the site's own address, the local build routed
  in. YouTube stops feeding such a browser after about 50 s (error 5, also in a bare embed): that isn't the page.
- A YouTube stream that's live (`onAir` in `state.ts`): its seconds count from when it went live, the same for everybody,
  so links and rooms work as for any tape; YouTube lets viewers back about 12 hours. Its start comes from YouTube's player
  (`mediaReferenceTime`). One running for over two days opens without chat. `&nochat=1`, NO CHAT in the dialog: just the
  video, for the whole room when who has the remote picks it.
- Short links (`shortLink`, `expandAt` in `src/lib/links.ts`), what every COPY gives: `strawwaffle.dev/v/<video>/<where>` and
  `/k/<Kick recording>/<where>`, where being a time, a part or a message. Caddy (the workspace's `infra/`) sends them on to
  `watch.html?v=…&at=<where>`; nothing is stored. A listed Kick recording's address is `?kick=<its id>`, the rest comes from
  `data/kick-vods.json`; others keep the whole playlist address. dgg-archive's `clip_backup.py` reads them too.
- `src/player/cliplink.ts`: links to a part (`&clip=1h2m3s-1h2m33s`), for any tape: it opens at IN and
  stops at OUT. Everything is in the link.
- `src/guide/`: the overview. `src/player/`: the player, one module per part
  (chat, the deck, chapters, Kick recordings, clips, search, chatters, `readalong.ts`
  for the SAID tab, which shows the transcript following playback). Chat marks links the way
  destiny.gg does (NSFW/NSFL/SPOILERS in a message: `nsfw-link` etc., `src/lib/chattext.ts`),
  covers `||spoilers||`, colours Destiny's lines, and the ⚙ menu takes typed names to hide plus
  HARSH (also hide messages mentioning them, via `data-mentioned`) and NSFW/NSFL switches. The
  player's side tabs are `ptab-*`: the overview's search view already has `tab-chapters` and `tab-said`.
- `src/ui/`: the dot-matrix display, DOM helpers, the paste box, `go()`.
- `site/` is served as it is (Astro's `publicDir`): the lists the updater
  writes (`site/data`), the favicon, the old Kick userscript (`kick.user.js`, no longer offered
  since pasted kick.com links open: `src/ui/paste.ts`; still served for who has it), the about page's pictures (`site/about`, WebP, for
  `src/pages/about.astro` = about.html, which describes every feature) and the service worker (`sw.js`: keeps the hashed code, the emote history's files and chat
  for hours long past).
- The build adds the player's copy of the list (`scripts/site-data.mjs`):
  `data/tapes.json` (every stream without chapters, 65 KB gzipped against
  vods.json's 734 KB) and `data/chapters/<0-63>.json`. A chapter there can carry a third
  element, its row in the LWOD sheet (`"<sheet id>/<tab gid>/<row>"`, from `data/lwod-rows.json` and
  `data/lwod-archive-rows.json`, matched by video and second), which the chapter list links as SHEET.
  `data/boards/<0-63>.json` holds YouTube's preview sprites per upload (`scripts/storyboards.py`
  collects the specs into `data/storyboards-backfill.json`, by hand, 15 s a page, and the updater
  into `data/storyboards.json` from the watch page it reads for each new upload; a spec's `sigh`
  signatures were still good after 5 days). The activity strip shows those frames when there's no
  Kick copy to take them from. `vods.json` itself is
  unchanged; Glorp reads it, and so does the overview, after drawing itself
  from `tapes.json` and once the first pictures are in (then the strips, the
  24 h view and chapter search fill in).
- Transcript search (`scripts/said.mjs`, read by `src/lib/said.ts`): from
  `data/transcripts` the build makes `data/said/index.json` (streams, where each
  index shard starts, the words too common to look up), `data/said/i/<n>.txt`
  (word -> the minutes of each stream it's said in, ~48 KB a shard) and
  `data/said/t/<id>/<hour>.txt` (the lines, fetched only for results shown). A
  search fetches the index file and one shard per word; words must fall within
  a minute of each other. Since 19 Dec 2026 there are two indexes: `data/said/` has Destiny's own
  streams only (YouTube and Kick), for the people with search access; `data/said/all/` has every
  stream (the embedded channels too), for admins only. The sign-in marks an admin's browser
  `dvr:said=all` so `src/lib/said.ts` reads `all/`; the auth service checks the files either way.
  Both read the same `t/`. Since 8 Dec 2026 the search across streams is off for visitors
  (`src/lib/access.ts`, `saidSearch()`; the parts of the page only it uses are marked `data-said` in
  `Shell.astro`): the box searches chapters and titles, and SAID ON STREAM stays hidden. A sign-in for the
  people the owner lets in comes next (TASKS.md). The player's SAID tab is unchanged. With it on, the overview's one search box ("Search what was said", with a help card
  while focused and empty: what it searches, three example searches, how many streams have
  captions) opens the search page (`src/guide/search-view.ts`, loaded only when searching): the
  overview's controls give way to BACK and SEARCH TIPS, one filter row (KIND from the breakdown,
  WHEN, ORDER) and two tabs, SAID ON STREAM (`src/guide/said-panel.ts`) and CHAPTERS & TITLES
  (each matching chapter a link to its start). The overview stays underneath as it was: BACK, Esc,
  emptying the box or the browser's Back return to it at the same place. The address carries the
  search (`?q=`, `&tab=chapters`, `&kind=talking`, `&when=2025|month|year`). A line opens
  the player with `&said=<words>`, whose search tab has a CHAT / SAID switch and
  marks the hits in amber on the activity strip. Results carry where they're from (Destiny on
  YouTube or on Kick, anythingelse, other embeds) and buttons pick which to show, newest, oldest
  or most times first. The box takes Filmot's syntax (`src/lib/query.ts`, listed in the help card):
  `"exact phrase"`, `"the * war"`, `a | b`, `( )`, `-word` or `-"phrase"` (leaves out recordings
  that say it), `carpet*`, `a NEAR/10 b`, `a NOTNEAR/50 b`, `"a b"~3`, `from:2025 to:2025-06`.
  A handle typed as written also finds it said aloud, since captions and Whisper spell what they
  hear: `4thot` finds "forethought" too, `badempanada` "bad empanada", and a quoted spoken form
  finds the handle (`src/lib/handles.ts`, from the Destiny wiki's people plus hand entries).
  Words alone are answered from the index; a phrase or NEAR finds candidate minutes in the index,
  then checks each recording's transcript hours a few at a time in the order shown (about 48 hours
  of transcript before it waits for MORE RECORDINGS, so counts read "23+"). Chapters, titles and the
  player's search use the same syntax. A breakdown kind picked (TALKING, WATCHING…) keeps only
  what Destiny said during chapters of that kind (Kick's copies matched to the upload by time of
  day); recordings without a breakdown drop out then. Times are the YouTube upload's;
  a Kick copy with cuts (`fixes`) may be off by the cut.
- It also adds `data/thumbs.json` (`scripts/thumbs.mjs`): a ThumbHash, about 25
  bytes, of each thumbnail, so a tile starts as a blurred likeness of its picture
  and the picture fades in over it. Kick's thumbnails are served from the site
  as small copies (`data/kick-thumbs/<video>.webp`, 480x270, ~18 KB against
  Kick's 50-150 KB). Each thumbnail is fetched once; the hashes and the copies
  are kept beside `THUMBS_CACHE` (the workflow keeps them with actions/cache).

`npm ci`, then `npm run dev` (http://localhost:4321/dgg-dvr/), `npm test`
(vitest), `npm run build` (`astro check`, then `dist/`). The YouTube Data API
key for pasted videos comes from `PUBLIC_YT_KEY` at build time (the workflow
sets it from the `YT_API_KEY` Actions variable); without it the viewer types
the start time.

Look: a tape deck after the DGG Radio card in Glorp's userscript: flat 1px lines,
VT323 and Share Tech Mono, a dot-matrix display (`src/ui/display.ts`, the radio card's 5x7
font) with the counter and the current chapter, the activity strip as dot columns
(amber: playhead and chapter starts), pixel icons on a 12x12 grid.

## Who may search the transcripts (`auth/`)

Since 9 Dec 2026 the transcript search is for people the owner gives search access (the admin page's list, `whitelist` in the code): Destiny's own streams since 19 Dec. That doesn't make them admins; admins (`ADMIN_DGG_USER_IDS` on the server: destiny.gg user ids, which a rename doesn't change) search every stream and see the live transcripts.
`auth/` is a small Hono service (Node 24 runs its TypeScript as it is; SQLite through
`node:sqlite`) on oracle-vps, stack `dvr-auth`, behind the same Caddy as the site:

- `/dgg-dvr/auth/`: the sign-in page, linked from nowhere. Sign-in is destiny.gg OAuth with its
  own app (the workspace's OAUTH-APPS.md); without `DGG_CLIENT_ID`/`DGG_CLIENT_SECRET` in the
  stack's `.env` sign-in is off and everything else still works. Signing in as someone on the list
  marks the browser (`localStorage dvr:said`); the overview then shows the search
  (`src/lib/access.ts`) and checks `/dgg-dvr/auth/me`.
- Admins: `ADMIN_DGG_USER_IDS`, comma-separated destiny.gg user ids (`userId` from `/api/userinfo`; the
  admin page shows each account's). The old `ADMIN_USERNAMES` still counts while no ids are set, with a
  warning in the log at start and at each such admin's sign-in (naming their id); once ids are set it's
  ignored. API tokens belong to their maker's account id. The sign-in's state is also kept in a cookie
  (`dvr_oauth_state`, HttpOnly, Secure, SameSite=Lax, path `/dgg-dvr/auth/callback`, 5 minutes), so a
  sign-in completes only in the browser that started it.
- `/dgg-dvr/auth/admin`: the list, for admins. People are added by destiny.gg username;
  their first sign-in ties the entry to their account id, which counts from then on (renaming
  keeps them in, someone later taking the name doesn't get in). Removing someone counts at once.
  An entry's role is search access, or LWOD editor: that plus the tagging page below.
- The files: the build's `data/said/` is split off the site (`.forgejo/workflows/site.yml`) and
  deployed to `/srv/strawwaffle-said` (`deploy dgg-dvr-said`). Caddy asks `/dgg-dvr/auth/check`
  before serving each one: `index.json` and `i/` (the search) only for people let in; `t/<id>/`
  (one stream's lines, the player's SAID tab) for anyone, 20 different streams an hour per IP
  (`STREAMS_PER_HOUR`, counted in memory). `streams.json` (which streams have a transcript, no
  words) stays public with the site.
- Deploys: a push touching `auth/` runs `.forgejo/workflows/auth.yml` (tests, then `deploy
  dgg-dvr-auth`, which builds the image on the VPS and restarts the stack). Server-side files are
  in the workspace's `infra/oracle-vps/strawwaffle-pages/`.

- The transcripts themselves (`data/transcripts/`) are a private repo of their own since 9 Dec
  2026, `strawwaffle/dgg-dvr-transcripts` on Forgejo, git-ignored here (this repo's history was
  rewritten without them). Clone it into that folder on any machine that writes or builds
  transcripts: clone it from the same Forgejo as `origin` (`.../strawwaffle/dgg-dvr-transcripts.git`)
  into `data/transcripts`. The updater's entrypoint clones it next to `REPO_URL` and `update.py`
  commits and pushes there (`publish_transcripts`); the Forgejo build checks it out with the
  `TRANSCRIPTS_TOKEN` secret. Anything that writes transcripts by hand (Filmot captions,
  `kick_remote.py pull`) commits in `data/transcripts`, not here. A push there doesn't rebuild
  the site: new transcripts go live with the next push here (the updater's data commits, several
  a day).

`cd auth && npm ci && npm test`.

## Live transcripts, for the owner and the LWOD editors (`scripts/live_captions.py`, `auth/src/live.ts`)

Since 19 Dec 2026: what's said on the streams the watcher follows (Destiny's Kick stream, chat's top
Kick embeds and the community shows' channels), read from Kick's own live captions about 20 s behind
live, kept on the auth service for admins. LWOD editors see Destiny's own on the tagging page (below). Not in the search; nobody else sees them.

- The worker runs in the updater's service on the home server when `LIVE_INGEST_TOKEN` is set. It
  takes what to follow from `site/data/live-now.json` (the watcher's, so it asks Kick nothing but
  caption pieces), reads each recording's English caption track piece by piece (live edges first,
  Destiny first, then the stream's earlier pieces from its start), and sends one line per piece to
  `POST /dgg-dvr/auth/api/live/ingest`. Its state is under `live_captions` in `/health`.
  `python -I scripts/live_captions.py --dry <channel> [seconds]` follows one live Kick channel and
  prints its lines without sending. Channels without English captions are skipped.
- The auth service keeps streams and lines in its SQLite (`live_streams`, `live_lines`) for good;
  about 25 KB of text an hour a stream.
- Reading: `/dgg-dvr/auth/live` (the page, admins signed in), and the API with a session or a
  personal token made on the admin page (`Authorization: Bearer dvr_…`): `GET api/live/streams`,
  `GET api/live/lines?since=<next>` (every stream's new lines; carry on with the reply's `next`),
  `GET api/live/lines?stream=<id>&tail=200`, `GET api/live/text?stream=<id>`. A line is one caption
  piece, `{id, stream, piece, t, at, text, w}`, `w` being each word's time in tenths of a second from
  `t` (null before 25 Dec 2026); a piece can come again corrected (when it was read
  before the piece ahead of it), so replace by `(stream, piece)`.
- The token is the same on both sides: `LIVE_INGEST_TOKEN` in the `dvr-auth` stack's `.env` on
  oracle-vps and in the `dgg-dvr` stack's environment on the home server.
- Other platforms later: `PLATFORMS` in the worker maps a name to a reader (live list, caption
  track, pieces, lines); the server already keys streams as `<platform>-<recording>`.

## Tagging page, for the LWOD editors (`auth/src/tag.ts`)

Since 25 Dec 2026, `/dgg-dvr/auth/tag`, for the role "LWOD editor" and admins: the transcript of
Destiny's stream as it comes (and of the streams since 19 Dec), where a click on a line makes a row
with its time, a subject and a topic, to paste into the Last Week on Destiny sheet.

- It never writes to the sheet. Rows are kept in the browser (`localStorage dvr:tags`). Copying is
  one paste from column C: time, Length, subject, topic. Length is the sheet's own formula (the next
  row's time less this one's), written so it's right in any row.
- Glorp's userscript has the same as a window beside the stream (its "Transcript", with this sign-in and
  `api/tag/*`), which also follows the player. Its rows are its own, apart from this page's.
- `tag-lib.js` (cutting the words into lines at pauses, clocks, what's pasted, the warnings; tested in
  `auth/test/tag.test.ts`) and `tag-client.js` (the page) are inlined into it.
- Word times: Kick's captions time each word to about half a second. Compared with Whisper's
  transcripts of three December streams, they're within about a second of the speech.
- Times are shown for the live YouTube video while he's live, for the re-upload and Kick after. The page
  can't measure YouTube's clock, so while he's live they're Kick's, a few seconds off at most (`startGap`:
  the sites' own start times were 7 s wrong on 27 Dec 2026). Glorp's window measures it from the player.
- The sheet's own rows show between the lines, and a warning when the stream's block has no live link
  or can't be found, from `/now.json`'s `chapters_sheet` (`{id, gid, row, link, next, state}`; state is
  `live`, `kick` (a Kick link, as good as his live one), `placeholder` or `other`; null when no block matches).
- Which block is his (`lwod_sheet.live_block`): the one with his live link; else by date and start time
  (Miami, 20 minutes either way), since the editors sometimes leave `youtu.be/TBD3` in until after the
  stream (24 Dec 2026: no live chapters at all); else a placeholder being filled in.

### The stream's video

Since 2 Jan 2027, above the transcript (`auth/src/tag-video.js`): Kick's recording, played by hls.js (`/tag/hls.js`, from the
service's own `node_modules`), or its YouTube upload once Kick has deleted it, after about 30 days.

- The recording is found by the id in the stream's own id: `/now.json` for the newest, else the site's `data/kick-vods.json`. The
  upload is the one in `data/vods.json` whose time covers the stream's start, joins counted (`kickOf` and `uploadOf` in `tag-lib.js`).
- A click on a line or a suggestion plays it from 3 seconds before. While he's live that only happens once the video has been
  started: the editor is likely watching him elsewhere. Nothing of the video is loaded before it's asked for.
- PLAY FROM HERE under a row, ROW HERE (R) makes one at the time playing, J and L go 10 seconds, K pauses. The line being said is lit.
- It plays at the best quality unless another is picked. HIDE VIDEO gives the transcript the room back; these and the volume are kept in the browser (`localStorage dvr:tagvideo`).

### Suggested rows, and Whisper's lines

Since 2 Jan 2027 the tagging page also shows suggested rows, for the same people: a private service on the home server
(stack `dvr-suggest`, its code isn't here) watches his stream while it's on and sends them.

- `POST api/live/suggest` with `LIVE_INGEST_TOKEN`: `{stream, upto, rows}`, a stream's whole set every few minutes, replacing
  the last. `GET api/tag/suggestions?stream=` for editors and admins. A row: `{id, t, subject, topic, sure, why, options, voice}`;
  its id stays when a later round moves or changes it. Checked in `auth/src/suggest.ts`, drawn by `auth/src/tag-suggest.js`.
- A suggestion becomes an ordinary row when it's added; removing that row makes it a suggestion again. What's left out is
  remembered in the browser (`localStorage dvr:suggest`), with a button to bring it all back.
- The same service sends Whisper's words for his stream, two minutes at a time, as lines with `via: "whisper"`. They take the place
  of Kick's captions for those pieces, which then don't replace them. It leaves finished half hours in
  `data/cache/whisper/<recording>/`, where `whisper_kick.py` finds them, so it doesn't fetch that stream again.

## Stremio / Nuvio addon

One addon, `https://dgg-dvr-stremio.strawwaffle.dev/manifest.json` (the same tunnel also answers as `kick-live.strawwaffle.dev`, the first address, which a tester has installed; both stay; links in answers use the address asked), answered by the home server
(`scripts/live_addon.py`) on `KICK_LIVE_PORT` (8081), behind the stack's `dvr-tunnel`; `stremio.html`
(`src/pages/stremio.astro`, linked from the credits) explains and installs it. It's public since 1.0.0 (6 Dec 2026): every change to what it answers raises `VERSION` in `live_addon.py` (patch for fixes and wording, minor for new rows, platforms or sources, major only if item ids change, which would drop people's library and progress); the static files' manifest in `scripts/stremio.mjs` keeps its own number the same way.

- **DGG Live**, answered there: Destiny while he's live, then what chat has up now (the archive's `/embeds`,
  asked at most every 30 s), most watched first. Twitch, Rumble, AngelThump and Linkers are looked up on play the
  way Glorp does it (`/twitch|rumble|angelthump|linkers/<id>.m3u8`, 302, kept 2 minutes; `.jpg` for pictures),
  YouTube plays by id, Kick by `scripts/kick_live.py`. AngelThump's picture is its fixed thumbnail address;
  platforms without one get a dot-matrix name card (`site/icons/live/<platform>.png`). Only what chat has up is
  answered. Every item has destiny.gg's bigscreen link; Linkers also its own page (its playlists allow only
  linkers.ooo, so Stremio Web can't play them).
- **DGG Streams** and **DGG on Kick**, the archive: static files the build writes (`scripts/stremio.mjs`, served
  the same way by `astro dev`) to `strawwaffle.dev/dgg-dvr/stremio/`, handed on as they are by the home server
  (kept 5 minutes). Every upload, newest first, 100 a page, a year filter; Destiny's Kick recordings. YouTube
  plays by `ytId`, Kick by its open HLS playlist; each stream also links to the DVR page for chat. Titles lose the
  upload's date prefix (the date is `releaseInfo`), genres are a stream's three biggest LWOD chapter kinds, and
  every item carries the dot-matrix logo `site/icons/stremio-logo.png` (without one Stremio draws the title huge
  and cut off). Those files also work as an addon on their own (`stremio/manifest.json`), without live.

**`/now.json`**, for the site: `live-now.json` as the watcher keeps it, plus `top`, chat's embeds on every platform
(rank, platform, id, name, title, count in chat, picture, bigscreen link, and `kick` {src, start, title} or `youtube`
where it plays in the player). Answered from what the addon keeps, so a request never adds one to the archive or a
platform. The overview reads it every minute while the page is visible (falling back to `data/live-now.json`) for the
LIVE block and badge, the community shows' green buttons (`src/lib/shows.json`: the watcher follows their Kick channels
whether or not chat has them up; The Blue Wave only while imreallyimportant's title names it, and not while Destiny's own
title does), the 24 h view's community shows (any rank, in blue),
the 24 h view's current embed (clickable up to the now-line) and boring mode's EMBEDS (its LIVE NOW shelf). Every 5 minutes it
also reads `data/version.json` (written by the build: a hash of the lists it reads and one of its code): new lists are
fetched and drawn in place, new code offers a reload. The service worker never caches either file.

Kick live (`scripts/kick_live.py`): Kick's growing recording says `#EXT-X-ENDLIST` (players stop where they caught
up), and the live playlist needs a token that lasts about 10 minutes. So `GET /kick/<channel>.m3u8` redirects to
Kick's live playlist, asking Kick at most once per channel per 2 minutes, `/kick/<channel>.jpg` to the stream's
current thumbnail, and `/kick/<channel>/rewind.m3u8` serves the growing recording as a live playlist
(`#EXT-X-ENDLIST` dropped, renditions through here, pieces straight from Kick, Kick asked at most every 4 s per
playlist), so players that seek in live HLS rewind to the start. Destiny, the embeds in `live-now.json` and the
Kick channels chat has up only. The tunnel (cloudflared; on with `COMPOSE_PROFILES=kick-live` and
`CLOUDFLARE_TUNNEL_TOKEN` in `.env`) puts that port, and only that, on `kick-live.strawwaffle.dev`
(service `http://dvr:8081`).

## Keeping it up to date (`docker/`)

A container on the home server, as its own stack beside dgg-archive (on the
`dgg-archive_default` network, reaching its API at `http://api:8000`). It runs a full
`scripts/update.py` every 6 hours, and quick checks once a minute (`scripts/watch.py`):

- **Destiny live or offline**, from destiny.gg's `/api/info/stream`. A change writes
  `site/data/live-now.json` (live since when, the YouTube stream's id, and once Kick's
  video list shows it, the recording Kick writes as he streams) and publishes just that
  (`update.py --live`). The overview reads it every minute: a LIVE block on the timeline up to
  now (click anywhere to play from that moment) and a LIVE badge in the header (plays from the
  start), both straight into the player (`watch.html?kick=…&live=1` keeps reloading Kick's
  growing playlist; YouTube's live stream until Kick's recording is found). Reaching the live
  edge shows a toast with a link to destiny.gg's bigscreen with that stream up.
- **Live chapters**: while he's live (every 5 minutes) and for 6 hours after (every 15), one
  fresh download of the month's LWOD sheet gives the rows its editors have written so far for
  his YouTube stream (`lwod_sheet.live_rows`; rows still at `?t=0` past the first are left out as
  unfinished). They go to `data/cache/live-chapters.json`, not the repo, and `/now.json` adds
  them as `chapters` (seconds on YouTube's clock), so a stream doesn't commit or rebuild the
  site. The player asks every minute while it plays his live tape or Kick's copy of it, moves
  them by the gap between the YouTube and Kick go-live times, and swaps the list in whenever it
  changes, with a note that they're a draft. `LWOD_EVERY_MIN`, `LWOD_AFTER_HOURS`,
  `LWOD_AFTER_EVERY_MIN` change the timing.
- **When his stream ends** (destiny.gg, or dgg-archive's `stream.offline` webhook to
  `http://dvr:8080/event`, whichever is first): `update.py --kick destiny` every 2 minutes
  until Kick's recording is in `site/data/kick-vods.json` (up to an hour), and OmniBased's
  feed every 3 minutes for 12 hours; a full update runs once a new upload has its length.
  Until the upload is in, the guide shows Kick's copy (first under LATEST in boring mode, a
  block in the 24 h view).
- **Top embeds**: the archive's `/embeds` gives chat's top three; a Kick channel among them
  is followed (Kick's livestream API every 3 minutes) and when it goes offline,
  `update.py --kick <channel>` runs every 2 minutes until its recording is listed.

Each full update:

- adds new OmniBased uploads from the channel feed;
- takes start times from the archive's `/streams` (exact sessions come from Kick's VOD
  list and destiny.gg's live feed; sessions known only from chat's "Destiny is live"
  broadcast narrow chat timing, which reads the archive's `/messages`);
- reads chapters from the LWOD sheet itself (`scripts/lwod_sheet.py`, the public
  .xlsx export of each month, no account), the newest two months every time, and where each
  chapter's row is (`data/lwod-rows.json`; tab gids from each sheet's htmlview page);
- reads embeds from the archive's `/embeds` (mitchdev's history to 2 Dec is kept);
- reads chat's movie nights (`scripts/movies.py`);
- writes transcripts for streams whose captions have come (`scripts/transcripts.py`);
- after publishing, reads Kick's captions for up to `KICK_CAPTIONS_MIN` minutes (`scripts/kick_captions.py`)
  and publishes the new transcripts. Off by default (0): the owner's PC reads them instead
  (`scripts/kick_backfill.ps1`, run hourly by Task Scheduler as "DGG DVR Kick captions", keeps
  `kick_captions.py --from-site --watch` going); set 90 if that stops;
- rebuilds `site/data/vods.json` and, when anything changed, commits and pushes as
  StrawWaffle; Pages then publishes it (about a minute).

### Whisper (new Kick recordings)

With `WHISPER_URL` set, the service also runs `scripts/whisper_kick.py` in a thread of its own,
outside the update lock (so quick checks never wait on it). It transcribes every Kick recording in
`site/data/kick-vods.json` that ended from 7 Dec 2026 00:00 UTC on (`WHISPER_FROM`; earlier ones
are the caption backfill's), soonest deletion first:

- It reads the 160p30 rendition (Kick has no audio-only one), one piece a second, about
  30 minutes at a time. The MPEG-TS pieces are joined as they are and sent to speaches
  (`/v1/audio/transcriptions`, model `deepdml/faster-whisper-large-v3-turbo-ct2`, `language=en`,
  `vad_filter`, word times). Nothing of the video is kept, and a chunk's words are saved, so a
  restart carries on.
- The hint is "Destiny stream with Destiny, " followed by the names in the wiki's
  Category:On-stream_personalities (cached a week, cut to fit Whisper's ~224-token hint).
  Segments Whisper seems to have made up (repeating itself, or no speech) are dropped.
- It writes `data/transcripts/kick-<id>.txt` and the tapes.json entry with `"via": "whisper"`.
  `update.py --transcripts` publishes them under the lock, at most every 30 minutes.
- A recording within 48 h of deletion that isn't done gets Kick's captions instead.
- `WHISPER_REDO=1` then redoes older recordings whose transcript is Kick's captions, while Kick
  keeps them.
- Measured: a 40-minute recording in 5.3 minutes, the fetching being the slow part; new
  recordings come to about 50–65 h a day.
- `/health` has its state under `whisper`. Run `python -I scripts/whisper_kick.py --list` for
  what's left, and `--test <id> [minutes]` to try one.

The container must reach speaches. On the home server, speaches is a container started with plain
`docker run` on the default `bridge` network, published on the host only (127.0.0.1:8990, and the
tailnet through `tailscale serve`). Neither of those, nor `host.docker.internal`, reaches it from
here. Run `docker network connect dgg-archive_default speaches` and set
`WHISPER_URL=http://speaches:8000`. The connection lasts until speaches is re-created, so it has to
be connected again then.

Transcripts are written as transcribed: the repo's pre-commit hook skips `data/transcripts` (the
owner's call, 6 Dec 2026), so nothing is blanked and no word list is needed here.

Deploying on the home server: the dgg-dvr stack is run by Komodo (stack `dgg-dvr`, files in
/media/BigStorageDisk/stacks/dgg-dvr). Its environment lives in Komodo, which writes `docker/.env`,
so set `WHISPER_URL` there, not in the file. A compose.yaml change needs a Komodo DeployStack, not
a restart. Don't read DeployStack's logs: its "Compose Config" stage prints the GitHub token.

Setup: `cd docker`, copy `.env.example` to `.env` and put in a fine-grained
StrawWaffle token (dgg-dvr only, Contents read/write), then `docker compose up -d`.
`GET /health` reports the last run and what the watcher follows; `POST /run` runs a full update now. `DVR_PUSH=0` is a dry run.
The site's own chat replay still reads vyneer.me.

## Results (2 Dec 2026)

- Kick's list covers only the last 23 VODs (back to 3 Nov); `?page=` is ignored.
  13 of 17 OmniBased uploads in that window match a Kick VOD to the second.
- Chat timing, checked against Kick: chat's echoes start 4–6 s after Kick's
  start time and stay within ±5 s through all 9 hours. Searched blind across
  two days, it lands on the same second.
- Chat timing on 9 older videos (Jan–Oct): all found, 250–650x the noise.
- Titles sometimes carry the upload date, not the stream date (17 Oct's
  "catching up" video started 01:51 UTC on the 17th, the evening of the 16th
  in the US). The search starts at noon UTC the day before.
- OmniBased doesn't always upload the whole VOD: 17 Nov is cut by 861 s at the
  start (chat found +864 s); 28 Nov loses pieces along the way (+6 s at the
  start, +14 s by hour 4). Per-hour corrections (`fixes`) handle both.
- No English captions yet for the newest uploads (1 Dec) and none for 19 Nov
  "Blue Wave"; those need Kick or must wait for captions.
- Page: chat follows the video, emotes through destiny.gg's own `emotes.css`
  (sprite animations included), message links (`?v=…&m=<unix>-<nick>`) open
  at the message and highlight it, activity strip with chapters, shortcuts.

## Open

- Time the rest of 2026 (about 260 videos, one chat fetch per 6 h of the
  window, 2 s apart) and older years if OmniBased has them.
- Ask vyneer about relying on `/tools/logs`.
- Videos without captions and without a Kick match.
- Later: links inside the replayed chat open in the player.
