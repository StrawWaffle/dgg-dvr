// Going to another view of the site. Every view goes through here; app.ts answers it with its
// router (the overview and the player are one page), anything else is a plain page load.
let router: ((url: string) => void) | null = null;

export function go(url: string): void {
  if (router) router(url); else location.href = url;
}
/** app.ts hands its router in here. */
export function setRouter(fn: (url: string) => void): void { router = fn; }

/** Which view the page shows: set on <html> before the first paint (Shell.astro), then by app.ts. */
export const route = (): "guide" | "player" => (document.documentElement.dataset.route === "player" ? "player" : "guide");
