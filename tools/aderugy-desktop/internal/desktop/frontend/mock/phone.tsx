// The site's phone trainer (?page=phone) on a pack dealt here, through the
// same steps as a real one: dealt on the fake solver, compressed, read back.
import { createRoot } from "react-dom/client";
import { PackDrill } from "@/components/poker/trainer/PackDrill";
import { desktopApp } from "@/lib/solver/desktopApp";
import { decodePack, encodePack, makePack } from "@/lib/trainer/pack";
import { SOURCE } from "../src/pages/TrainerDrill";
import "../src/styles.css";

const { entries } = await desktopApp.files("SRP/BB vs BTN");
const files = entries.filter((e) => e.kind === "cfr").map((e) => e.path);
const count = Number(new URLSearchParams(location.search).get("hands") ?? 12);
const data = await encodePack(await makePack(SOURCE, files, { hero: "both", streets: "turn", count }));
Object.assign(window, { packBytes: data.length });
const pack = await decodePack(data);
createRoot(document.getElementById("root")!).render(
  <div className="h-[100dvh]">
    <PackDrill id="mock" version="1" name="SRP BB vs BTN" pack={pack} onEnd={() => {}} />
  </div>,
);
