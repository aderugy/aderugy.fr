// The site's phone trainer (?page=phone) on boards made here, through the same
// steps as real ones: read on the fake solver, compressed, read back.
import { createRoot } from "react-dom/client";
import { PackSetup } from "@/components/poker/trainer/PackSetup";
import { desktopApp } from "@/lib/solver/desktopApp";
import { decodeTree, encodeTree, exportTree } from "@/lib/trainer/savedTree";
import { SOURCE } from "../src/pages/TrainerDrill";
import "../src/styles.css";

const { entries } = await desktopApp.files("SRP/BB vs BTN");
const files = entries.filter((e) => e.kind === "cfr").map((e) => e.path).slice(0, 2);
const data = new Map<string, string>();
const trees = [];
for (const file of files) {
  const t = await exportTree(SOURCE, file, { turns: ["As", "9h", "3d"] });
  const bytes = await encodeTree(t);
  data.set(file, bytes);
  trees.push({ id: file, file, board: t.header.board.join(" "), turns: t.header.turns.join(" "), bytes: bytes.length, updated_at: "1" });
}
const pack = { id: "mock", name: "SRP BB vs BTN", trees, bytes: trees.reduce((a, t) => a + t.bytes, 0), updated_at: "1" };
createRoot(document.getElementById("root")!).render(
  <div className="h-[100dvh]">
    <PackSetup pack={pack} load={(t) => decodeTree(data.get(t.file)!)} onEnd={() => {}} />
  </div>,
);
