# Stream segments: what kind of content each minute is (experiment)

Can a small, classic model tell from what's said and what chat does whether Destiny is watching
something, talking with a guest, gaming, AFK and so on, the way the LWOD sheet labels it? An offline
experiment, started 19 Dec 2026 (owner); nothing here runs on the site or the server yet.

    ARCHIVE_URL=http://<archive>:8791 python -I ml/segments/build_dataset.py            # ~45 min
    ARCHIVE_URL=http://<archive>:8791 python -I ml/segments/build_dataset.py --events   # ~10 min
    python ml/segments/train.py --mode live --merge Slop=Watching --drop Other         # ~4 min

(`train.py` needs scikit-learn, numpy and scipy; run it without `-I` if they're in the user site.)

## Data

- Labels: the LWOD sheet's chapters (`site/data/vods.json`), grouped into kinds as
  `src/lib/kinds.ts` does. Only rows from 13 Sep 2023 on: the sheet's "Kind: topic" style starts
  with its current maintainer; earlier rows ("Watching (…)", "Playing X", "Just Chatting: …") mostly
  don't parse into kinds (`wiki/data-sources.md` in the workspace).
- Per minute of each upload (`data/cache/segments/<id>.json`, not committed): the kind, the
  transcript's words, chat's messages (up to 120 as text) and counts (messages, people, links,
  messages tagging Destiny, questions, all caps, `!` commands), and from January 2026 (all the
  archive has) chat's events: mutes, bans, deaths and their reasons, donations, subs, polls, pins,
  broadcasts, sub-only switches, and Destiny's own messages.
- 704 streams built, 587 from Sep 2023 on (198,979 minutes). Split by date: train to May 2026,
  tune to July 2026, test on the 89 newest streams (Aug–Dec 2026).

## Model

Word counts per minute summed over a window (live: the 5 minutes up to it; after: 2 either side),
TF-IDF, transcript words and pairs plus chat words (case kept, for emotes), plus the counts; logistic
regression (SGD, classes balanced); then a Viterbi pass with a cost per switch, tuned on the tuning
streams, to make segments.

## Results (19 Dec 2026, test streams Aug–Dec 2026)

| | accuracy | macro F1 | changes found ±2 min |
|---|---|---|---|
| Always "Watching" (10 kinds) | 0.455 | | |
| Live, all 10 kinds | 0.615 | 0.351 | 19% (smoothed) / 62% (raw) |
| Always "Watching" (Slop counted as Watching, Other left out) | 0.622 | | |
| Live, Slop = Watching, no Other | 0.735 | 0.451 | 66% |
| After the fact, same | 0.740 | 0.471 | 74% |

Per kind (after the fact, F1): Watching 0.84, Talking 0.73, Gaming 0.68, AFK 0.61, Links 0.33,
Reading 0.29, Event 0.16, Chatting 0.12. Most mixed up: Watching and Talking both ways, Watching
taken for Reading or Links.

Chat events (2026 streams only, 236; live): accuracy 0.733 → 0.736, macro F1 0.380 → 0.388; Gaming
0.36 → 0.42, the rest about the same. Worth keeping, not much on their own.

"Slop" (watching a certain kind of content) and "Other" (a catch-all) can't be told apart from
Watching with these features; Chatting vs Talking vs Links vs Reading is where the model is weak.

## Ideas not tried yet

- What chat itself is watching (`watching` in the archive's messages from June 2026) and the embeds
  list; links Destiny opens are often posted in chat first.
- Who's speaking: transcripts have no speaker labels, and "Talking w/ a guest" vs "Watching a video"
  is the biggest confusion. Speaker turns from Whisper's timing or a diarizer would help.
- Sentence embeddings instead of word counts; the older sheet rows translated into kinds (2022–2023).
- TTS: a rule from destiny.gg's TTS player state (live socket topic `tts`; a list of played messages
  from Jul 2026 exists), rather than a feature.
- A one-line summary per segment by a small LLM, with the sheet's topics as examples.
