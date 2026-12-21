/* Mockup only: opening state, read from the address before the window starts.
   ?page=pio|spot|replayer|ranges|odds|hands|convert|hud|settings opens that page;
   ?theme=light|dark sets the theme. The Pio page opens on a sample save. */
import { sampleSpot } from "../src/spot";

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

// The Replayer opens on a sample list (?list=empty shows a real start).
if (page === "replayer" && params.get("list") !== "empty" && missing("aderugy.replayer.list"))
  put("aderugy.replayer.list", { refs: ["384120", "384127", "384139", "384999"], current: "384120" });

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
