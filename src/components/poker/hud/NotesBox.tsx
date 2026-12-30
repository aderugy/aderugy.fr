"use client";

import { useEffect, useRef, useState } from "react";
import { NoteConflictError, pt4 } from "@/lib/hud/client";
import type { Pt4AutoNote, Pt4Note } from "@/lib/hud/types";
import { AutoNotes } from "./AutoNotes";
import { CardText } from "./CardText";
import { NOTE_COLORS, noteColor } from "@/lib/hud/noteColors";
import { DesktopAppError } from "@/lib/solver/desktopApp";


type Draft = { text: string; color: number; base: string };

/** How long typing must pause before the note is saved to PT4. */
const AUTOSAVE_MS = 800;

/**
 * The text as PT4 will store it: aderugy-desktop drops trailing blank lines
 * (wxWidgets keeps an empty last paragraph), so they don't count as a change.
 */
const stored = (s: string) => s.replace(/\r\n?/g, "\n").replace(/(\n[ \t]*)+$/, "").replace(/^[ \t]+$/, "");

/** Shared by the textarea and the highlighted layer behind it. */
const FIELD =
  "rounded-md border px-2 py-1.5 font-mono text-xs leading-5 whitespace-pre-wrap break-words [overflow-wrap:anywhere] [scrollbar-gutter:stable]";

/**
 * The PokerTracker 4 note of one player, editable, with PT4's auto-notes
 * under it (the notes column of the HUD page). Edits are saved to PT4 on
 * their own: a colour at once, text once typing pauses or the box loses
 * focus (Ctrl/⌘+Enter saves now). If PT4 changed the note since it was loaded, the save is
 * refused and both versions are offered, as they are as soon as the page sees
 * PT4 change the note during an edit. While nothing is being edited, the box
 * follows the note as the page polls it.
 */
export function NotesBox({
  player,
  note,
  autos = [],
  onSaved,
  surface = false,
}: {
  player: number;
  note: Pt4Note | undefined;
  /** PT4's auto-notes, shown read-only under the note when expanded. */
  autos?: Pt4AutoNote[];
  onSaved: (n: Pt4Note) => void;
  /** aderugy-desktop: a white card titled "Note" (the site keeps the inset box). */
  surface?: boolean;
}) {
  // A draft exists only while editing; otherwise the stored note is shown.
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<Pt4Note | null | undefined>(undefined);
  const backdrop = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  // A save is in flight (state lags a render behind; this doesn't).
  const inFlight = useRef(false);

  const text = draft?.text ?? note?.text ?? "";
  const color = draft?.color ?? note?.color ?? 0;
  const label = noteColor(color);
  const dirty = draft !== null && (stored(draft.text) !== (note?.text ?? "") || draft.color !== (note?.color ?? 0));

  // PT4's note moved on while editing (the page follows it as it polls):
  // offer both versions before a save is even tried.
  const moved = draft !== null && (note?.date ?? "") !== draft.base ? (note ?? null) : undefined;
  const clash = conflict !== undefined ? conflict : moved;

  const edit = (patch: Partial<Draft>) => {
    setError(null);
    setDraft((d) => ({ text, color, base: d?.base ?? note?.date ?? "", ...d, ...patch }));
  };

  const save = async (base = draft?.base ?? note?.date ?? "") => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    setError(null);
    try {
      const saved = await pt4.saveNote(player, color, stored(text), base);
      onSaved(saved);
      // Typing may have gone on during the save: keep the draft, now based on
      // the saved version (it is no longer dirty if nothing changed). Once the
      // box is left, the stored note takes over again.
      setDraft((d) => (d && document.activeElement === field.current ? { ...d, base: saved.date } : null));
      setConflict(undefined);
    } catch (e) {
      if (e instanceof NoteConflictError) setConflict(e.current);
      else setError(e instanceof DesktopAppError ? e.message : String(e));
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  };

  // Autosave: a pause in typing (or a colour click) saves, unless a save is
  // running (the next one picks up what changed meanwhile), PT4 changed the
  // note (the user picks a version first) or the last save failed (retried
  // on the next edit or with the button).
  const latest = useRef(save);
  useEffect(() => {
    latest.current = save;
  });
  const autosave = dirty && !saving && clash === undefined && !error;
  useEffect(() => {
    if (!autosave) return;
    const t = setTimeout(() => void latest.current(), AUTOSAVE_MS);
    return () => clearTimeout(t);
  }, [autosave, draft]);

  return (
    <div
      className={[
        "flex flex-col rounded-lg border border-line font-mono text-foreground lg:h-full",
        surface ? "bg-surface p-3" : "bg-inset p-2.5",
        clash !== undefined ? "ring-1 ring-amber-500" : "",
      ].join(" ")}
      style={label && { borderColor: label.hex, borderTopWidth: 4 }}
    >
      <div className="mb-1.5 flex flex-wrap items-center gap-1 text-[11px] text-muted">
        {surface && <span className="mr-1.5 font-sans text-xs font-semibold text-foreground">Note</span>}
        <ColorChip value={0} active={color === 0} onClick={() => edit({ color: 0 })} />
        {NOTE_COLORS.map((c) => (
          <ColorChip key={c.id} value={c.id} active={color === c.id} onClick={() => edit({ color: c.id })} />
        ))}
        <span className={`ml-auto ${dirty ? "font-medium text-amber-600 dark:text-amber-400" : ""}`}>
          {saving ? "saving…" : error ? "not saved" : dirty ? "editing…" : note ? `saved ${note.date.replace("T", " ").slice(0, 16)}` : ""}
        </span>
      </div>
      {/* The text is drawn by the layer behind (cards bold in their suit's
          colour); the textarea on top is transparent but for the caret.
          Same font, padding, border and wrapping, so the two line up. */}
      {/* On wide screens the note takes all the height the column has left. */}
      <div className={`relative rounded-md lg:min-h-24 lg:flex-1 ${surface ? "bg-background" : "bg-surface"}`}>
        <div
          ref={backdrop}
          aria-hidden
          className={`${FIELD} pointer-events-none absolute inset-0 overflow-hidden border-transparent text-foreground`}
        >
          <CardText text={text} />
          {"\n"}
        </div>
        <textarea
          ref={field}
          value={text}
          onChange={(e) => edit({ text: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              if (dirty && clash === undefined) void save();
            } else if (e.key === "Escape") {
              e.currentTarget.blur();
            }
          }}
          onBlur={() => {
            // Leaving the box saves what's left; with nothing to save, the
            // stored note is shown (and followed) again.
            if (clash !== undefined) return;
            if (dirty) void save();
            else if (!inFlight.current) setDraft(null);
          }}
          rows={Math.min(14, Math.max(4, text.split("\n").length + 1))}
          placeholder="No note on this player"
          spellCheck={false}
          onScroll={(e) => {
            if (backdrop.current) backdrop.current.scrollTop = e.currentTarget.scrollTop;
          }}
          className={`${FIELD} relative block w-full resize-y border-line lg:h-full lg:resize-none bg-transparent text-transparent caret-foreground outline-none placeholder:text-muted focus:border-accent`}
        />
      </div>
      {((dirty && error) || note?.rich || error) && (
        <div className="mt-1.5 flex flex-wrap items-center gap-2 font-sans text-xs">
          {dirty && error && (
            <>
              <button
                type="button"
                disabled={saving}
                onClick={() => void save()}
                className="rounded-md bg-accent px-2 py-0.5 font-medium text-white disabled:opacity-60"
              >
                Retry
              </button>
              <button
                type="button"
                onClick={() => {
                  setDraft(null);
                  setError(null);
                }}
                className="text-muted hover:text-foreground"
              >
                Discard
              </button>
            </>
          )}
          {note?.rich && <span className="text-muted">PT4 formatting is dropped on save.</span>}
          {error && <span className="text-red-600 dark:text-red-400">{error}</span>}
        </div>
      )}
      {clash !== undefined && (
        <div className="mt-1.5 rounded-md border border-amber-500/40 bg-amber-500/10 p-2 font-sans text-xs">
          <p className="font-medium text-amber-700 dark:text-amber-300">Changed in PokerTracker since you started editing.</p>
          {clash ? (
            <pre className="mt-1 max-h-24 overflow-y-auto whitespace-pre-wrap font-mono text-foreground">
              {clash.text || "(empty)"}
            </pre>
          ) : (
            <p className="mt-1 text-muted">PT4 has no note on this player any more.</p>
          )}
          <div className="mt-1.5 flex gap-3">
            <button type="button" onClick={() => void save(clash?.date ?? "")} className="font-medium text-amber-700 dark:text-amber-300">
              Keep mine
            </button>
            <button
              type="button"
              onClick={() => {
                if (clash) onSaved(clash);
                setDraft(null);
                setConflict(undefined);
              }}
              className="text-muted hover:text-foreground"
            >
              Take PT4&apos;s
            </button>
          </div>
        </div>
      )}
      {autos.length > 0 && (
        <div className="lg:max-h-[50%] lg:shrink-0 lg:overflow-y-auto lg:[scrollbar-width:thin]">
          <AutoNotes notes={autos} />
        </div>
      )}
    </div>
  );
}

function ColorChip({ value, active, onClick }: { value: number; active: boolean; onClick: () => void }) {
  const c = noteColor(value);
  return (
    <button
      type="button"
      onClick={onClick}
      title={c ? c.name : "No colour"}
      aria-label={c ? c.name : "No colour"}
      aria-pressed={active}
      style={c ? { backgroundColor: c.hex } : undefined}
      className={[
        "flex h-5 w-5 items-center justify-center rounded-full text-[11px] leading-none",
        c ? "" : "border border-line text-muted",
        active ? "ring-2 ring-foreground ring-offset-1 ring-offset-inset" : "opacity-60 hover:opacity-100",
      ].join(" ")}
    >
      {c ? null : "–"}
    </button>
  );
}
