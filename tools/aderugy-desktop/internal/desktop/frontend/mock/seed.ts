/* Mockup only: opening state, read from the address before the window starts.
   ?page=pio|trainer|spot|replayer|ranges|odds|hands|convert|hud|settings opens that page;
   ?theme=light|dark sets the theme. The Pio page opens on a sample save. */
import { sampleSpot } from "../src/spot";
import { HUD_PINS } from "./hud";

const params = new URLSearchParams(location.search);
const put = (key: string, value: unknown) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* no storage: the window falls back to its defaults */
  }
};
const missing = (key: string) => {
  try {
    return localStorage.getItem(key) === null;
  } catch {
    return false;
  }
};

const page = params.get("page");
if (page) put("aderugy-desktop.page", page);
if (missing("aderugy-desktop.pio.dir")) put("aderugy-desktop.pio.dir", "SRP/BB vs BTN");
if (missing("aderugy-desktop.customPalettes"))
  put("aderugy-desktop.customPalettes", [
    { id: "cnight", label: "Night", ramp: ["#7a1f5c", "#b8336a", "#e0607e", "#f2a1a8"], passive: "#5fa37a", fold: "#5b7fb8" },
  ]);
if (missing("aderugy-desktop.pio.file")) put("aderugy-desktop.pio.file", "SRP/BB vs BTN/Kh7d2c.cfr");

// The Spot page opens on a sample study (a real start is empty; ?spot=empty shows it).
if (page === "spot" && params.get("spot") !== "empty" && missing("aderugy-desktop.spot.v2")) put("aderugy-desktop.spot.v2", sampleSpot());

// The Trainer opens on two groups with some results (?groups=empty shows a real start).
if (page === "trainer" && params.get("groups") !== "empty" && missing("aderugy-desktop.trainer.groups")) {
  const tally = (hands: number, perfect: number, decisions: number, correct: number, blunders: number, evLoss: number) => ({ hands, perfect, decisions, correct, blunders, evLoss, evDecisions: decisions });
  put("aderugy-desktop.trainer.groups", [
    { id: "srp", name: "SRP BB vs BTN", members: [{ kind: "dir", path: "SRP/BB vs BTN" }], hero: params.get("hero") ?? "OOP", streets: params.get("streets") ?? "all", tables: Number(params.get("tables") ?? 1), turns: ["As", "Th", "9c", "5d", "2h"], ownTurns: { "SRP/BB vs BTN/As8d3c.cfr": ["Kd", "Tc", "8h"] } },
    { id: "3bp", name: "3BP SB vs BTN", members: [{ kind: "cfr", path: "3BP/BTN vs SB/AhQd5s.cfr" }, { kind: "cfr", path: "3BP/BTN vs SB/Ts9s8h.cfr" }], hero: "both", streets: "one" },
  ]);
  put("aderugy-desktop.trainer.dir", "SRP/BB vs BTN");
  put("aderugy-desktop.trainer.stats:srp", {
    total: tally(64, 31, 142, 101, 9, 11.3),
    files: { "SRP/BB vs BTN/Kh7d2c.cfr": tally(40, 22, 90, 68, 4, 6.1), "SRP/BB vs BTN/As8d3c.cfr": tally(24, 9, 52, 33, 5, 5.2) },
    sessions: [
      { id: "b", at: "2026-12-08T20:40:00Z", tally: tally(24, 14, 52, 40, 2, 3.4) },
      { id: "a", at: "2026-12-06T21:05:00Z", tally: tally(40, 17, 90, 61, 7, 7.9) },
    ],
  });
}

// The Replayer opens on a sample list (?list=empty shows a real start).
if (page === "replayer" && params.get("list") !== "empty" && missing("aderugy.replayer.list"))
  put("aderugy.replayer.list", { refs: ["384120", "384127", "384139", "384999"], current: "384120" });

// The HUD opens on a full table.
if (page === "hud" && missing("poker.hud.pins")) {
  put("poker.hud.pins", HUD_PINS);
  put("poker.hud.selected", 2);
}

const theme = params.get("theme");
if (theme === "light" || theme === "dark") {
  try {
    localStorage.setItem("theme", theme);
  } catch {
    /* ignore */
  }
  document.documentElement.dataset.theme = theme;
}

export {};
