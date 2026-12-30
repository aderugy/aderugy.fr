/** PT4's note colour labels, by `notes.id_color` (0 = none). `ink` reads on top of `hex`. */
export const NOTE_COLORS: { id: number; name: string; hex: string; ink: string }[] = [
  { id: 1, name: "Yellow", hex: "#facc15", ink: "#111110" },
  { id: 2, name: "Green", hex: "#22c55e", ink: "#111110" },
  { id: 3, name: "Cyan", hex: "#06b6d4", ink: "#111110" },
  { id: 4, name: "Blue", hex: "#3b82f6", ink: "#ffffff" },
  { id: 5, name: "Indigo", hex: "#6366f1", ink: "#ffffff" },
  { id: 6, name: "Purple", hex: "#a855f7", ink: "#ffffff" },
  { id: 7, name: "Red", hex: "#ef4444", ink: "#ffffff" },
  { id: 8, name: "Orange", hex: "#f97316", ink: "#111110" },
];

export function noteColor(id: number) {
  return NOTE_COLORS.find((c) => c.id === id);
}

/** Background washed with a label's colour, over whatever is behind it. */
export function noteTint(hex: string, percent: number) {
  return `color-mix(in oklab, ${hex} ${percent}%, transparent)`;
}
