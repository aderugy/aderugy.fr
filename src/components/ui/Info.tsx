"use client";

import { useId, useRef, type ReactNode } from "react";

/**
 * The info box: an ⓘ that opens an explanation, closed by default.
 *
 * The last resort for something the interface can't make obvious by itself (a
 * scoring rule, a consequence you can't see): never usage instructions left on
 * the page. A native popover, so a tap opens it, and a tap outside or Esc
 * closes it. It opens under the icon and stays inside the window.
 */
export function Info({ label = "More information", children }: { label?: string; children: ReactNode }) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLSpanElement>(null);

  // Runs once the box is laid out, so its real height is known.
  const place = () => {
    const b = button.current?.getBoundingClientRect();
    const el = box.current;
    if (!b || !el || !el.matches(":popover-open")) return;
    const margin = 8;
    const { width, height } = el.getBoundingClientRect();
    const left = Math.max(margin, Math.min(b.left, window.innerWidth - width - margin));
    const below = b.bottom + 4;
    const top = below + height + margin > window.innerHeight ? Math.max(margin, b.top - height - 4) : below;
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
  };

  return (
    <>
      <button
        ref={button}
        type="button"
        popoverTarget={id}
        aria-label={label}
        // The circle is small; the ::after makes it big enough for a thumb.
        className="relative ml-1.5 inline-block size-4 shrink-0 rounded-full border border-line align-middle font-sans text-[10px] leading-[14px] font-semibold text-muted after:absolute after:-inset-2.5 hover:border-accent hover:text-accent"
      >
        i
      </button>
      <span
        ref={box}
        id={id}
        popover="auto"
        onToggle={place}
        className="fixed inset-auto m-0 w-72 max-w-[calc(100vw-1rem)] rounded-lg border border-line bg-surface p-3 text-left font-sans text-xs leading-relaxed font-normal tracking-normal text-foreground normal-case shadow-lg"
      >
        {children}
      </span>
    </>
  );
}
