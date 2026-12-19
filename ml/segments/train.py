"""Trains and tests the minute classifier on data/cache/segments/ (build_dataset.py), then smooths
its guesses into segments. An offline experiment: prints a report, saves nothing to the site.

    python ml/segments/train.py [--mode live|after] [--features said,chat,counts,events] [--since YYYY-MM]

--merge Slop=Watching,... counts one kind as another; --drop Other,... leaves kinds out (not scored,
not learnt; their minutes still get a guess).
--since keeps only streams from that date on (default 2023-09-13: the LWOD sheet's labels use the
"Kind: topic" style from Valdebich's first sheet on; the earlier maintainers wrote "Watching (...)",
"Playing X", "Just Chatting: Talking about (...)", which mostly parse as Other). Chat events exist only
from January 2026.

- mode live: each minute is judged on the 5 minutes up to it (what a live page would know);
  after: on the 2 minutes either side (labelling a finished stream).
- Streams are split by date: the newest 15% test, the 10% before them for tuning, the rest train.
- Words: counts per minute, summed over the window, then TF-IDF (fit on train). Transcript words and
  pairs; chat words case kept (emotes). Counts: chat speed, people, and the share of messages with
  links, tagging Destiny, questions, all caps, commands; how much is said. Events (build_dataset.py
  --events): mutes, bans, deaths, donations, subs, polls, pins, broadcasts, sub-only switches, Destiny's
  own messages, and the words of deaths, pins, polls and broadcasts.
- Classifier: logistic regression (SGD), classes balanced. Smoothing: Viterbi over the minute
  probabilities with a cost per switch, tuned on the tuning streams.
"""
import glob
import json
import sys
import time
from collections import Counter
from pathlib import Path

import numpy as np
import scipy.sparse as sp
from sklearn.feature_extraction.text import CountVectorizer, TfidfTransformer
from sklearn.linear_model import SGDClassifier
from sklearn.metrics import accuracy_score, confusion_matrix, f1_score
from sklearn.preprocessing import StandardScaler

ROOT = Path(__file__).resolve().parent.parent.parent
DATA = ROOT / "data" / "cache" / "segments"
WINDOWS = {"live": range(-4, 1), "after": range(-2, 3)}


def arg(name, default):
    return sys.argv[sys.argv.index(name) + 1] if name in sys.argv else default


def load():
    streams = []
    for f in glob.glob(str(DATA / "*.json")):
        d = json.loads(Path(f).read_text(encoding="utf8"))
        if d["rows"]:
            streams.append(d)
    streams.sort(key=lambda d: d["start"])
    since = arg("--since", "2023-09-13")
    return [d for d in streams if (d.get("date") or "") >= since]


def band(lengths, offsets):
    """Sparse matrix summing each minute's window within its own stream."""
    rows, cols, at = [], [], 0
    for n in lengths:
        for m in range(n):
            for o in offsets:
                if 0 <= m + o < n:
                    rows.append(at + m)
                    cols.append(at + m + o)
        at += n
    total = sum(lengths)
    return sp.csr_matrix((np.ones(len(rows), np.float32), (rows, cols)), shape=(total, total))


def viterbi(logp, switch):
    """Best kind per minute given per-minute log probabilities and a cost per change."""
    n, k = logp.shape
    score = logp[0].copy()
    back = np.zeros((n, k), np.int32)
    for t in range(1, n):
        best = score.argmax()
        stay = score
        move = score[best] - switch
        back[t] = np.where(stay >= move, np.arange(k), best)
        score = np.maximum(stay, move) + logp[t]
    path = np.zeros(n, np.int32)
    path[-1] = score.argmax()
    for t in range(n - 1, 0, -1):
        path[t - 1] = back[t, path[t]]
    return path


def boundaries(seq):
    return [i for i in range(1, len(seq)) if seq[i] != seq[i - 1]]


def boundary_scores(true_seqs, pred_seqs, tol=2):
    """Recall: true changes with a predicted change within tol minutes; precision the other way."""
    hit_t = tot_t = hit_p = tot_p = 0
    for t, p in zip(true_seqs, pred_seqs):
        bt, bp = boundaries(t), boundaries(p)
        tot_t += len(bt)
        tot_p += len(bp)
        hit_t += sum(any(abs(a - b) <= tol for b in bp) for a in bt)
        hit_p += sum(any(abs(a - b) <= tol for b in bt) for a in bp)
    r = hit_t / tot_t if tot_t else 0
    p = hit_p / tot_p if tot_p else 0
    return p, r, len(bp) if pred_seqs else 0


def main():
    mode = arg("--mode", "live")
    use = set(arg("--features", "said,chat,counts,events").split(","))
    t0 = time.time()
    streams = load()
    n = len(streams)
    test_from, val_from = int(n * 0.85), int(n * 0.75)
    split = ["train"] * val_from + ["val"] * (test_from - val_from) + ["test"] * (n - test_from)
    lengths = [len(d["rows"]) for d in streams]
    rows = [r for d in streams for r in d["rows"]]
    part = np.array([s for s, d in zip(split, streams) for _ in d["rows"]])
    print(f"{n} streams, {len(rows)} minutes; train to {streams[val_from - 1]['date']}, "
          f"tune to {streams[test_from - 1]['date']}, test to {streams[-1]['date']} ({mode}, {sorted(use)})", flush=True)

    merge = dict(p.split("=") for p in arg("--merge", "").split(",") if "=" in p)
    drop = set(arg("--drop", "").split(","))
    k_of = lambda r: None if not r["k"] or merge.get(r["k"], r["k"]) in drop else merge.get(r["k"], r["k"])
    kinds = sorted({k_of(r) for r in rows if k_of(r)})
    y = np.array([kinds.index(k_of(r)) if k_of(r) else -1 for r in rows])
    W = band(lengths, WINDOWS[mode])
    train = part == "train"
    blocks = []
    if "said" in use:
        cv = CountVectorizer(min_df=5, max_df=0.5, ngram_range=(1, 2), max_features=200_000, dtype=np.float32)
        cv.fit([r["said"] for r, t in zip(rows, train) if t])
        X = W @ cv.transform([r["said"] for r in rows])
        blocks.append(TfidfTransformer(sublinear_tf=True).fit(X[train]).transform(X))
    if "chat" in use:
        cv = CountVectorizer(min_df=10, max_df=0.5, lowercase=False, token_pattern=r"(?u)\b\w\w+\b",
                             max_features=150_000, dtype=np.float32)
        cv.fit([r["chat"] for r, t in zip(rows, train) if t])
        X = W @ cv.transform([r["chat"] for r in rows])
        blocks.append(TfidfTransformer(sublinear_tf=True).fit(X[train]).transform(X))
    if "counts" in use:
        raw = np.array([r["n"] + [len(r["said"].split())] for r in rows], np.float32)
        s = W @ raw
        msgs = np.maximum(s[:, 0:1], 1)
        num = np.hstack([np.log1p(s[:, [0, 1, 7]]), s[:, 2:7] / msgs])
        blocks.append(sp.csr_matrix(StandardScaler().fit(num[train]).transform(num) * 0.3))
    if "events" in use and "ev" in rows[0]:
        if any("ev" not in r for r in rows):
            raise SystemExit("some streams have no events yet: run build_dataset.py --events")
        ev = W @ np.array([r["ev"] + [r["dn"]] for r in rows], np.float32)
        blocks.append(sp.csr_matrix(StandardScaler().fit(np.log1p(ev[train])).transform(np.log1p(ev)) * 0.3))
        cv = CountVectorizer(min_df=5, max_df=0.5, ngram_range=(1, 2), max_features=50_000, dtype=np.float32)
        cv.fit([r["evtext"] for r, t in zip(rows, train) if t])
        X = W @ cv.transform([r["evtext"] for r in rows])
        blocks.append(TfidfTransformer(sublinear_tf=True).fit(X[train]).transform(X) * 0.5)
    X = sp.hstack(blocks).tocsr()
    print(f"features {X.shape[1]} ({time.time() - t0:.0f} s)", flush=True)

    lab = y >= 0
    tr, va, te = train & lab, (part == "val") & lab, (part == "test") & lab
    best = None
    for alpha in (1e-6, 3e-6, 1e-5, 3e-5):
        clf = SGDClassifier(loss="log_loss", alpha=alpha, class_weight="balanced", max_iter=15, tol=None,
                            random_state=0, n_jobs=-1).fit(X[tr], y[tr])
        f = f1_score(y[va], clf.predict(X[va]), average="macro")
        print(f"  alpha {alpha:g}: tuning macro F1 {f:.3f}", flush=True)
        if not best or f > best[0]:
            best = (f, alpha, clf)
    clf = best[2]
    P = np.log(np.clip(clf.predict_proba(X), 1e-6, 1))

    def seqs(which, switch):
        out_t, out_p, flat_t, flat_p = [], [], [], []
        at = 0
        for s, ln in zip(split, lengths):
            if s == which:
                path = viterbi(P[at:at + ln], switch) if switch is not None else P[at:at + ln].argmax(1)
                yt = y[at:at + ln]
                keep = yt >= 0
                flat_t += list(yt[keep])
                flat_p += list(path[keep])
                out_t.append(list(yt[keep]))
                out_p.append(list(path[keep]))
            at += ln
        return out_t, out_p, np.array(flat_t), np.array(flat_p)

    tuned = (f1_score(*seqs("val", None)[2:], average="macro"), None)
    for sw in (2, 4, 6, 8, 12, 16, 24):
        f = f1_score(*seqs("val", sw)[2:], average="macro")
        if f > tuned[0]:
            tuned = (f, sw)
    print(f"  smoothing: switch cost {tuned[1]} (tuning macro F1 {tuned[0]:.3f})", flush=True)

    counts = Counter(y[te])
    major = counts.most_common(1)[0][0]
    print(f"\nTEST ({sum(te)} labelled minutes, {split.count('test')} streams)")
    print(f"  always '{kinds[major]}': accuracy {counts[major] / sum(te):.3f}")
    for name, sw in (("per minute", None), ("smoothed", tuned[1])):
        ts, ps, ft, fp = seqs("test", sw)
        p, r, _ = boundary_scores(ts, ps)
        print(f"  {name:10s}: accuracy {accuracy_score(ft, fp):.3f}, macro F1 {f1_score(ft, fp, average='macro'):.3f}, "
              f"changes found {r:.0%} (within 2 min), changes right {p:.0%}")
    ts, ps, ft, fp = seqs("test", tuned[1])
    print("\n  per kind (smoothed): F1, minutes")
    for i, k in enumerate(kinds):
        print(f"    {k:9s} {f1_score(ft == i, fp == i):.2f}  {int((ft == i).sum())}")
    cm = confusion_matrix(ft, fp, labels=range(len(kinds)))
    pairs = sorted(((cm[a, b], kinds[a], kinds[b]) for a in range(len(kinds)) for b in range(len(kinds)) if a != b), reverse=True)[:6]
    print("  mixed up most (true -> guessed, minutes): " + "; ".join(f"{a} -> {b} {c}" for c, a, b in pairs))
    print(f"\n({time.time() - t0:.0f} s)")


if __name__ == "__main__":
    main()
