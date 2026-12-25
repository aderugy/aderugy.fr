"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

/** `wide`: computer only, left out of the nav on a phone (the page still opens from its address). */
const LINKS: { href: string; label: string; wide?: boolean }[] = [
  { href: "/poker/live", label: "Live" },
  { href: "/poker/hud", label: "HUD", wide: true },
  { href: "/poker/replayer", label: "Replayer", wide: true },
  { href: "/poker/spots", label: "Solver notes" },
  { href: "/poker/trainers", label: "Trainers" },
  { href: "/poker", label: "Calculator" },
];

/**
 * The poker tools' shared nav: Live · HUD · Replayer · Solver notes · Trainers · Calculator. Scrolls
 * rather than wraps, like the other sections' navs, so the header keeps one
 * height on a phone.
 */
export function PokerNav() {
  const path = usePathname();
  return (
    <nav className="-mx-1 flex min-w-0 items-center gap-3 overflow-x-auto px-1 sm:gap-5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      {LINKS.map((l) => {
        const active = l.href === "/poker" ? path === "/poker" : path === l.href || path.startsWith(`${l.href}/`);
        return (
          <Link
            key={l.href}
            href={l.href}
            className={[
              "shrink-0 text-sm",
              l.wide ? "max-sm:hidden" : "",
              active ? "font-semibold tracking-tight" : "text-muted hover:text-foreground",
            ].join(" ")}
          >
            {l.label}
          </Link>
        );
      })}
    </nav>
  );
}
