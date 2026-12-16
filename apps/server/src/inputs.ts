import { z } from "zod";

export const MAX_SAFE_INTEGER = Number.MAX_SAFE_INTEGER;
export const MAX_ID = 2 ** 31 - 1;
export const id = z.number().int().min(1).max(MAX_ID);
const quantity = z.number().int().min(1).max(MAX_SAFE_INTEGER);

// Length is measured in Unicode code points, as in the original API.
// Leave nonblank valid keys untouched, including padding.
const idempotencyKey = z.string().refine(
  (key) => key.isWellFormed() && !key.includes("\u0000")
    && !/^[\p{White_Space}\u001c-\u001f]*$/u.test(key)
    && Array.from(key).length <= 255,
  "Use a nonblank key of up to 255 valid Unicode characters.",
);

export const orderInput = z.strictObject({
  idempotency_key: idempotencyKey,
  adventurer_id: id,
  item_id: id,
  quantity,
});

export const lootInput = z.strictObject({
  idempotency_key: idempotencyKey,
  gold_earned: quantity,
});

export const demoResetInput = z.strictObject({
  idempotency_key: idempotencyKey,
  confirm: z.literal("RESET"),
});

export type DemoResetInput = z.infer<typeof demoResetInput>;
export type OrderInput = z.infer<typeof orderInput>;
export type LootInput = z.infer<typeof lootInput>;
