// Screenshots of the window's pages on the fake bridge (mock/), for pull
// requests and for checking a UI change without Windows or PioSOLVER.
//
//   npm run shots                      every shot, into shots/
//   npm run shots -- pio spread        only those
//   SHOTS_THEME=light npm run shots    light theme (default: dark)
//
// Needs a Chrome or Chromium: CHROME_PATH, else Playwright's own browser
// (npx playwright install chromium), else google-chrome / chromium on PATH.
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { build, preview } from "vite";
import { chromium } from "playwright-core";

const here = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(here, "shots");
const theme = process.env.SHOTS_THEME === "light" ? "light" : "dark";
const size = { width: 1600, height: 950 };

/** name → how to get there. `popup` clicks a button that opens a second window. */
const SHOTS = {
  pio: { page: "pio" },
  spot: { page: "spot" },
  "spot-filter": { page: "spot", rightClicks: [/^Top pair$/] },
  "spot-turn": { page: "spot", clicks: [/^Call 15/, /^4h$/] },
  "spot-saves": { page: "spot", clicks: [/AQ5r · 76s/] },
  "spot-range": { page: "spot", clicks: [/^▶\s*Sample$/, /^▶\s*BB › vs open vs BTN$/, /^call\s*340$/i] },
  "spot-preview": { page: "spot", clicks: [/^▶\s*Sample$/, /^▶\s*BB › vs open vs BTN$/], hovers: [/^3bet\s*60$/i] },
  "spot-deck": { page: "spot", clicks: [/^Call\s*›/] },
  "spot-hero": { page: "spot&spot=empty", clicks: [/^Ah$/, /^Qd$/, /^5s$/, /^7s$/, /^6s$/] },
  "spot-copy": { page: "spot", rightClicks: [/^Call\s*\d+%$/] },
  "spot-size-edit": { page: "spot", dblClicks: [/^Raise 3x\s*\d+%$/] },
  "spot-size": { page: "spot", dblClicks: [/^Raise 3x\s*\d+%$/], keys: ["4", "Enter"] },
  "spot-check-bet": { page: "spot", clicks: [/^Bet 75%\s*▾$/, /^Check/, /^Actions of villain$/, /^Add Bet 33%$/, /^Add Bet 75%$/] },
  "spot-tree": { page: "spot", clicks: [/^Action tree$/, /^Check 100%\s*▸$/, /^Call.*▸$/, /^Raise 3x.*▸$/] },
  "spot-tree-edit": { page: "spot", clicks: [/^Action tree$/, /^Raise 3x.*▸$/], thens: [/^Actions of villain$/] },
  "spot-picker": { page: "spot&spot=empty", clicks: [/^Ah$/, /^Qd$/] },
  "spot-new": { page: "spot", keys: ["Control+n"] },
  "spot-no-tree": { page: "spot", clicks: [/^Range tree$/] },
  "spot-board": { page: "spot", clicks: [/^A\s*Q\s*5$/] },
  trainer: { page: "trainer" },
  "trainer-empty": { page: "trainer&groups=empty" },
  "trainer-hand": { page: "trainer", clicks: [/Train$/], keys: ["Space"] },
  "trainer-result": { page: "trainer", clicks: [/Train$/], until: { button: /^Continue$/, keys: ["1", "Space"] } },
  "trainer-over": { page: "trainer", clicks: [/Train$/], until: { button: /^Next hand$/, keys: ["2", "Space"] } },
  "trainer-tables": { page: "trainer&tables=4", clicks: [/Train$/], until: { button: /^Continue$/, keys: ["1", "Space"] } },
  "trainer-2-tables": { page: "trainer&tables=2", clicks: [/Train$/], until: { button: /^Continue$/, keys: ["1", "Space"] } },
  "trainer-tables-over": { page: "trainer&tables=4", clicks: [/Train$/], until: { button: /^Next hand$/, keys: ["2", "Space"] } },
  "trainer-tags": { page: "trainer", clicks: [/Train$/], keys: ["Space", "t", "l", "e", "a", "k", "Enter", "t", "r", "e", "v", "Enter"] },
  "trainer-spots": {
    page: "trainer",
    clicks: [/Train$/],
    keys: ["Space", "t", "l", "e", "a", "k", "Enter", "t", "r", "e", "v", "Enter", "1"],
    thens: [/^End$/, /^Tagged spots/],
  },
  "trainer-spots-play": {
    page: "trainer",
    clicks: [/Train$/],
    keys: ["Space", "t", "l", "e", "a", "k", "Enter", "1"],
    thens: [/^End$/, /^Tagged spots/, /Train 1$/],
  },
  "trainer-send": { page: "trainer", clicks: [/^To phone/] },
  "trainer-send-board": { page: "trainer", clicks: [/^To phone/, /^A♠\s*8♦\s*3♣/] },
  "trainer-sending": { page: "trainer", clicks: [/^To phone/, /^Send/] },
  // The site's page, at a phone's size.
  "trainer-phone-boards": { page: "phone", phone: true, wait: /Train$/ },
  "trainer-phone": { page: "phone", phone: true, wait: /Train$/, clicks: [/Train$/], until: { button: /^(Check|Fold)/, keys: ["Shift"] } },
  "trainer-phone-stop": { page: "phone", phone: true, wait: /Train$/, clicks: [/Train$/], until: { button: /^(Next hand|Continue)$/, tap: /^(Bet|Raise|All-in|Call)/ } },
  "trainer-phone-range": { page: "phone", phone: true, wait: /Train$/, clicks: [/Train$/], until: { button: /^(Next hand|Continue)$/, tap: /^(Bet|Raise|All-in|Call)/ }, then: /^Range$/ },
  "trainer-pio": { page: "trainer", clicks: [/Train$/], until: { button: /^Continue$/, keys: ["1", "Space"] }, then: /^Pio ↗$/ },
  spread: { page: "pio", popup: "Spread" },
  ranges: { page: "ranges" },
  odds: { page: "odds" },
  replayer: { page: "replayer", keys: ["End"] },
  "replayer-start": { page: "replayer" },
  "replayer-flop": { page: "replayer", keys: Array(9).fill("ArrowRight") },
  "replayer-fold": { page: "replayer", keys: ["ArrowDown", ...Array(12).fill("ArrowRight")] },
  "replayer-allin": { page: "replayer", keys: ["ArrowDown", "ArrowDown", ...Array(6).fill("ArrowRight")] },
  "replayer-empty": { page: "replayer&list=empty" },
  hud: { page: "hud" },
  "hud-uncoloured": { page: "hud", clicks: [/Dorian88/] },
  convert: { page: "convert" },
  settings: { page: "settings" },
  "settings-palette": { page: "settings", clicks: [/^Edit Night$/] },
};

const wanted = process.argv.slice(2);
for (const w of wanted) if (!SHOTS[w]) throw new Error(`unknown shot "${w}": ${Object.keys(SHOTS).join(", ")}`);
const names = wanted.length ? wanted : Object.keys(SHOTS);

function browserPath() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  try {
    const own = chromium.executablePath();
    if (own && existsSync(own)) return own;
  } catch {
    /* no Playwright browser installed */
  }
  for (const bin of ["google-chrome", "chromium", "chromium-browser"]) {
    try {
      return execFileSync("which", [bin], { encoding: "utf8" }).trim();
    } catch {
      /* next */
    }
  }
  throw new Error("no Chrome found: set CHROME_PATH or run npx playwright install chromium");
}

process.chdir(here);
await build({ configFile: path.join(here, "vite.mock.config.ts"), logLevel: "warn" });
const server = await preview({ configFile: path.join(here, "vite.mock.config.ts"), preview: { port: 0, host: "127.0.0.1" }, logLevel: "warn" });
const base = server.resolvedUrls.local[0];
const browser = await chromium.launch({ executablePath: browserPath() });
mkdirSync(out, { recursive: true });

const settle = async (page) => {
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(800);
};

try {
  for (const name of names) {
    const shot = SHOTS[name];
    const context = await browser.newContext({ viewport: shot.phone ? { width: 390, height: 760 } : size, deviceScaleFactor: shot.phone ? 2 : 1, colorScheme: theme });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${base}mock.html?page=${shot.page}&theme=${theme}`);
    await settle(page);
    // The page is made ready by the fake solver.
    if (shot.wait) await page.getByRole("button", { name: shot.wait }).first().waitFor({ timeout: 90_000 });
    for (const name of shot.clicks ?? []) {
      await page.getByRole("button", { name }).first().click();
      await settle(page);
    }
    for (const name of shot.dblClicks ?? []) {
      await page.getByRole("button", { name }).first().dblclick();
      await settle(page);
    }
    for (const key of shot.keys ?? []) {
      await page.keyboard.press(key);
      await settle(page);
    }
    for (const name of shot.rightClicks ?? []) {
      await page.getByRole("button", { name }).first().click({ button: "right" });
      await settle(page);
    }
    for (const name of shot.hovers ?? []) {
      await page.getByRole("button", { name }).first().hover();
      await settle(page);
    }
    // Keys pressed over and over until a button is there (a hand played to its end).
    for (let i = 0; shot.until && i < 60 && !(await page.getByRole("button", { name: shot.until.button }).count()); i++) {
      if (shot.until.tap) await page.getByRole("button", { name: shot.until.tap }).first().click({ timeout: 300 }).catch(() => {});
      else await page.keyboard.press(shot.until.keys[i % shot.until.keys.length]);
      await page.waitForTimeout(250);
    }
    for (const name of shot.thens ?? (shot.then ? [shot.then] : [])) {
      await page.getByRole("button", { name }).first().click();
      await settle(page);
    }
    let target = page;
    if (shot.popup) {
      const [popup] = await Promise.all([
        page.waitForEvent("popup"),
        page.getByRole("button", { name: shot.popup }).first().click(),
      ]);
      await popup.setViewportSize({ width: 1360, height: 900 });
      await settle(popup);
      target = popup;
    }
    const file = path.join(out, `${name}.png`);
    await target.screenshot({ path: file });
    console.log(`${name}: ${path.relative(process.cwd(), file)}${errors.length ? `  (page errors: ${errors.join(" | ")})` : ""}`);
    await context.close();
  }
} finally {
  await browser.close();
  await new Promise((resolve) => server.httpServer.close(resolve));
}
