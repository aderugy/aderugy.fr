/** PokerTracker 4's card numbers: 1…52 = rank + 13 × suit, rank 1 = 2 … 13 = A, suits clubs, diamonds, hearts, spades. */
export function cardFromPt4(n: number): string | null {
  if (!Number.isInteger(n) || n < 1 || n > 52) return null;
  return "23456789TJQKA"[(n - 1) % 13] + "cdhs"[Math.floor((n - 1) / 13)];
}

/** The user's own PT4 accounts: the hero when the history has no "Dealt to" line. */
export const HERO_NAMES = ["aderugx", "aderugy"];
