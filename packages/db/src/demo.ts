/** Canonical fixtures used to initialize or explicitly reset a demo ledger. */
export const DEMO_ADVENTURERS = [
  { id: 1, name: "Бран", characterClass: "fighter", goldPieces: 100n, isCursed: false },
  { id: 2, name: "Лира", characterClass: "wizard", goldPieces: 120n, isCursed: false },
  { id: 3, name: "Финн", characterClass: "rogue", goldPieces: 70n, isCursed: true },
] as const;

export const DEMO_ITEMS = [
  { id: 1, name: "Зелье лечения", category: "potion", priceGp: 7n, stock: 12n },
  { id: 2, name: "Свиток Огненного шара", category: "scroll", priceGp: 35n, stock: 5n },
  { id: 3, name: "Факел", category: "gear", priceGp: 3n, stock: 1n },
] as const;
