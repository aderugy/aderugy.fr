import { cardRank, cardSuit, SUIT_SYMBOLS, type Suit } from "@/lib/solver/cards";

/** The whole card in its suit's colour (4-colour deck), readable from across the table. */
const SUIT_BG: Record<Suit, string> = { s: "#4a4e55", h: "#c93a3a", d: "#2f6fd0", c: "#2f8f4b" };

/** Sized in em: the table's font size follows its width. */
export function ReplayCard({ card, className = "" }: { card: string; className?: string }) {
  const suit = cardSuit(card);
  return (
    <span
      className={`inline-flex h-[1.4em] w-[1.02em] shrink-0 flex-col items-center justify-center rounded-[0.14em] font-bold leading-none text-white shadow-[inset_0_1px_0_rgb(255_255_255/0.22),0_1px_3px_rgb(0_0_0/0.45)] ${className}`}
      style={{ background: SUIT_BG[suit] }}
      aria-label={card}
    >
      <span className="text-[0.72em]">{cardRank(card)}</span>
      <span className="text-[0.42em] leading-[1.1]">{SUIT_SYMBOLS[suit]}</span>
    </span>
  );
}

export function ReplayCardBack({ className = "" }: { className?: string }) {
  return (
    <span
      className={`inline-block h-[1.4em] w-[1.02em] shrink-0 rounded-[0.14em] border border-white/15 shadow-[0_1px_3px_rgb(0_0_0/0.45)] ${className}`}
      style={{ background: "linear-gradient(135deg, #4b5a86, #333f63)" }}
    />
  );
}

/** Cards inside a line of text. */
export function InlineCards({ cards, className = "" }: { cards: string[]; className?: string }) {
  return (
    <span className={`inline-flex gap-px text-[15px] ${className}`}>
      {cards.map((c) => (
        <span
          key={c}
          className="inline-flex h-[1.2em] items-center gap-px rounded-[3px] px-[3px] text-[0.8em] font-bold leading-none text-white"
          style={{ background: SUIT_BG[cardSuit(c)] }}
          aria-label={c}
        >
          {cardRank(c)}
          <span className="text-[0.8em]">{SUIT_SYMBOLS[cardSuit(c)]}</span>
        </span>
      ))}
    </span>
  );
}
