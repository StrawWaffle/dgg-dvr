import { describe, expect, it } from "vitest";
import { filmChapters, filmFrom, filmOpensAt, filmSpan, filmTime, filmUrl, findFilms, LEAD, type FilmRow } from "../src/lib/films";

const arrow = filmFrom([1798359693, "Broken Arrow", 0, 110, 1996, "Ozma", "", "poll", "aJA8a"]);
const day = filmFrom([1735534800, "Kraven the Hunter", 0, 127, 2024, "Pizza", "", "", "", "", 1]);
const params = (u: string) => new URL(u, "https://x/").searchParams;

describe("films", () => {
  it("opens a film's chat from half an hour before it", () => {
    const q = params(filmUrl(arrow));
    expect(+q.get("chat")!).toBe(arrow.at - LEAD);
    expect(q.get("title")).toBe("Broken Arrow (1996)");
    const f = filmSpan(q, +q.get("len")!, null)!;
    expect(f).toEqual({ at: LEAD, run: 6600, own: false });
    expect(filmOpensAt(f)).toBe(LEAD - 300);
    expect(filmChapters(f, +q.get("len")!)).toEqual([[0, "Before the film"], [LEAD, "The film"], [LEAD + 6600, "After the film"]]);
  });
  it("opens the whole day when only the date is known", () => {
    const q = params(filmUrl(day));
    expect([q.get("chat"), q.get("len"), q.get("run")]).toEqual(["1735534800", "86400", null]);
    expect(filmSpan(q, 86400, 500)).toBeNull();
  });
  it("prefers the link's start, then the viewer's own", () => {
    const q = new URLSearchParams("run=6600");
    expect(filmSpan(q, 11100, 2100)).toEqual({ at: 2100, run: 6600, own: true });
    expect(filmOpensAt(filmSpan(q, 11100, 2100)!)).toBe(2100);
    q.set("film", "1500");
    expect(filmSpan(q, 11100, 2100)!.at).toBe(1500);
    q.set("film", "99999");
    expect(filmSpan(q, 11100, null)).toEqual({ at: LEAD, run: 6600, own: false });
    expect(filmSpan(new URLSearchParams("run=x"), 100, null)).toBeNull();
  });
  it("writes times in the film", () => {
    expect([-252, -0.4, 0, 754.9, 3723].map(filmTime)).toEqual(["-4:12", "-0:01", "0:00", "12:34", "1:02:03"]);
  });
  it("finds films by title, people, notes and date", () => {
    const rows: FilmRow[] = [[1798359693, "Broken Arrow", 0, 110, 1996, "Ozma"], [1735534800, "Amélie", 0, 122, 2001, "Pizza", "", "", "", "arrow of time"], [1735534800, "Andor - S1E2", 1]];
    const films = rows.map(filmFrom), date = (at: number) => new Date(at * 1000).toISOString().slice(0, 10);
    const find = (q: string, kind: "" | "film" | "tv" = "") => findFilms(films, q, kind, date).map((f) => f.title);
    expect(find("")).toHaveLength(3);
    expect(find("arrow")).toEqual(["Broken Arrow", "Amélie"]);
    expect(find("amelie pizza")).toEqual(["Amélie"]);
    expect(find("\"broken arrow\" ozma")).toEqual(["Broken Arrow"]);
    expect(find("2024-12")).toEqual(["Amélie", "Andor - S1E2"]);
    expect(find("1996")).toEqual(["Broken Arrow"]);
    expect(find("2024", "tv")).toEqual(["Andor - S1E2"]);
  });
});
