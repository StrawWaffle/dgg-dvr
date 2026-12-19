// Who may search what was said across every stream (the overview's SAID ON STREAM). Off for visitors
// since 8 Dec 2026 (owner): the overview's box searches chapters and titles. People the owner lets in
// sign in with destiny.gg on the auth service's page (auth/, /dgg-dvr/auth/, not linked from the
// site), which marks this browser with localStorage dvr:said. The overview trusts that mark at once
// (so the box doesn't change under someone typing) and asks /dgg-dvr/auth/me in the background; if
// the answer is no (signed out, session over, taken off the list) the mark goes and the page reloads
// without the search. The files themselves are guarded by the server, not by this. Visitors without
// the mark make no request. The player's own SAID tab (one stream's transcript) isn't affected.
import { store, storedText, unstore } from "../ui/dom";

const KEY = "dvr:said";
const ME = "/dgg-dvr/auth/me";
// "1": search access (Destiny's streams); "all": an admin (every stream's index, src/lib/said.ts).
const mark = storedText(KEY, "");
const said = mark === "1" || mark === "all";

/** Whether this visitor gets the transcript search across streams. */
export const saidSearch = (): boolean => said;

if (said) {
  void fetch(ME, { credentials: "same-origin", cache: "no-store" })
    .then((r) => (r.ok ? (r.json() as Promise<{ said?: boolean; admin?: boolean }>) : r.status === 404 ? { said: false } : null))
    .then((me) => {
      if (!me) return; // a server error: keep the mark; the files answer for themselves
      const want = !me.said ? "" : me.admin ? "all" : "1";
      if (want === mark) return;
      if (want) store(KEY, want); else unstore(KEY);
      location.reload();
    })
    .catch(() => {});
}
