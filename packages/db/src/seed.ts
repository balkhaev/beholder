import { pathToFileURL } from "node:url";
import { createDb, type Database } from "./index";
import { adventurers, items } from "./schema";

export async function seed(db: Database): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.insert(adventurers).values([
      { id: 1, name: "Бран", characterClass: "fighter", goldPieces: 100n },
      { id: 2, name: "Лира", characterClass: "wizard", goldPieces: 120n },
      { id: 3, name: "Финн", characterClass: "rogue", goldPieces: 70n },
    ]).onConflictDoNothing({ target: adventurers.id });
    await tx.insert(items).values([
      { id: 1, name: "Зелье лечения", category: "potion", priceGp: 7n, stock: 12n },
      { id: 2, name: "Свиток Огненного шара", category: "scroll", priceGp: 35n, stock: 5n },
      { id: 3, name: "Факел", category: "gear", priceGp: 3n, stock: 1n },
    ]).onConflictDoNothing({ target: items.id });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.env.BEHOLDER_REQUIRE_EXISTING_DB === "1" || process.env.BEHOLDER_SEED_DEMO === "0") {
    console.log("Demo seed disabled.");
  } else {
    const db = createDb({ DATABASE_URL: process.env.DATABASE_URL ?? "" }, true);
    try {
      await seed(db);
    } finally {
      await db.$client.end();
    }
  }
}
