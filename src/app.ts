// The router: the overview (guide) and the player are one page, so going between them loads
// nothing again. Links inside the site and go() land here; the address changes with
// history.pushState, and Back and Forward come back through popstate. Leaving the player for the
// overview keeps the tape playing in a corner (the miniplayer); opening it again, or any link to
// the same tape, brings it back as it was.
import { initChatAt } from "./ui/chatat";
import { route, setRouter } from "./ui/nav";
import { afterSignIn } from "./ui/paste";
import { initTheme } from "./ui/theme";

// A page open from before a deploy asking for a part that's gone (the site keeps one build back):
// load the page again, once a minute at most, rather than leave it broken.
window.addEventListener("vite:preloadError", (e) => {
  try {
    const last = Number(sessionStorage.getItem("dvr:stale-reload"));
    if (last && Date.now() - last < 60000) return;
    sessionStorage.setItem("dvr:stale-reload", String(Date.now()));
  } catch { return; }
  e.preventDefault();
  location.reload();
});

type GuideModule = typeof import("./guide/guide");
type PlayerModule = typeof import("./player/main");
type Route = "guide" | "player";

let guideMod: Promise<GuideModule> | null = null, playerMod: Promise<PlayerModule> | null = null;
let guideStarted = false, playerStarted = false;
let player: PlayerModule | null = null; // once the player has started
let guideY = 0; // where the overview was scrolled to, kept while the player is up
let root = "/"; // the site's folder: /dgg-dvr/

const loadGuide = () => (guideMod ??= import("./guide/guide"));
const loadPlayer = () => (playerMod ??= import("./player/main"));

/** Which view an address is, or null for anything that isn't one of the two (a data file, another site). */
function routeOf(u: URL): Route | null {
  if (u.origin !== location.origin || !u.pathname.startsWith(root)) return null;
  const rest = u.pathname.slice(root.length);
  if (rest === "watch.html" || rest === "watch") return "player";
  if (rest === "" || rest === "index.html") return /[?&](v|m)=/.test(u.search) ? "player" : "guide";
  return null;
}

function setRoute(r: Route, mini: boolean) {
  const html = document.documentElement;
  html.dataset.route = r;
  html.classList.toggle("mini", mini);
}

async function show(u: URL, r: Route): Promise<void> {
  const was = route();
  if (r === "player") {
    if (was === "guide") guideY = scrollY;
    setRoute("player", false);
    if (guideStarted) void loadGuide().then((g) => g.hideGuide());
    const p = await loadPlayer();
    if (!playerStarted) { playerStarted = true; player = p; p.initPlayer(); }
    await p.playerRoute(u);
    return;
  }
  const mini = !!player && player.hasTape();
  if (mini) player!.miniTick(); // its bar, before it shows
  setRoute("guide", mini);
  const g = await loadGuide();
  if (!guideStarted) { guideStarted = true; g.initGuide(); return; }
  // Back to an overview left earlier: where it was then (kept in its history entry), else where it was last.
  const y = was === "player" ? ((history.state as { y?: number } | null)?.y ?? guideY) : scrollY;
  await g.showGuide(y);
}

/** Goes to a view: a new history entry (push), or the one Back or Forward reached. */
function navigate(url: string, push: boolean) {
  const u = new URL(url, location.href);
  let r = routeOf(u);
  if (!r) { location.href = u.href; return; }
  // Old links (/dgg-dvr/?v=…) are the player's.
  if (r === "player" && !/watch(\.html)?$/.test(u.pathname)) u.pathname = root + "watch.html";
  if (push) {
    if (u.href === location.href && r === route()) return;
    if (route() === "guide") history.replaceState({ y: scrollY }, ""); // for Back to come back here
    history.pushState(null, "", u);
  }
  void show(u, r);
}

/** Starts the page with the module its first view needs already loaded (the other loads on demand). */
export function startApp(given: { guide?: GuideModule; player?: PlayerModule }): void {
  initTheme();
  initChatAt();
  if (given.guide) guideMod = Promise.resolve(given.guide);
  if (given.player) playerMod = Promise.resolve(given.player);
  root = new URL(".", location.href).pathname;
  history.scrollRestoration = "manual"; // the overview puts its scroll back itself
  setRouter((url) => navigate(url, true));

  // Links within the site: the same router, unless they ask for a new tab or a download.
  document.addEventListener("click", (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    const a = (e.target as Element).closest?.("a[href]") as HTMLAnchorElement | null;
    if (!a || (a.target && a.target !== "_self") || a.hasAttribute("download")) return;
    const u = new URL(a.href, location.href);
    if (!routeOf(u)) return;
    e.preventDefault();
    navigate(u.href, true);
  });
  addEventListener("popstate", () => navigate(location.href, false));

  // i: the miniplayer and back, as on YouTube.
  document.addEventListener("keydown", (e) => {
    if (e.key !== "i" || e.ctrlKey || e.metaKey || e.altKey || (e.target as Element).closest("input, select, textarea")) return;
    if (!player || !player.hasTape()) return;
    e.preventDefault();
    navigate(route() === "player" ? player.overviewHref() : player.shareUrl(player.currentTime()), true);
  });

  const u = new URL(location.href);
  void show(u, routeOf(u) ?? route()).then(afterSignIn);

  // Keeps the code, the emotes of the past and past chat between visits (site/sw.js).
  if (import.meta.env.PROD && "serviceWorker" in navigator)
    addEventListener("load", () => { navigator.serviceWorker.register("sw.js").catch(() => {}); }, { once: true });
}
