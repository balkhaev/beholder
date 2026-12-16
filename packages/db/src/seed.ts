import { pathToFileURL } from "node:url";
import { createDb, type Database } from "./index";
import { DEMO_ADVENTURERS, DEMO_ITEMS } from "./demo";
import { adventurers, items } from "./schema";

export async function seed(db: Database): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.insert(adventurers).values([...DEMO_ADVENTURERS]).onConflictDoNothing({ target: adventurers.id });
    await tx.insert(items).values([...DEMO_ITEMS]).onConflictDoNothing({ target: items.id });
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
