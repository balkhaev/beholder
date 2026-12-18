import { MAX_ID, MAX_SAFE_INTEGER } from "./inputs";

const positive = { type: "integer", minimum: 1, maximum: MAX_SAFE_INTEGER };
const id = { type: "integer", minimum: 1, maximum: MAX_ID };
const nonnegative = { ...positive, minimum: 0 };
const key = { type: "string", minLength: 1, maxLength: 255 };
const string = { type: "string" };
const object = (properties: Record<string, unknown>) => ({
  type: "object", properties, required: Object.keys(properties), additionalProperties: false,
});
const response = (description: string, schema: unknown) => ({
  description, content: { "application/json": { schema } },
});
const error = object({ error: string, message: string });
const requestBody = (schema: unknown) => ({ required: true, content: { "application/json": { schema } } });
const errors = (...codes: number[]) => Object.fromEntries(codes.map((code) => [code,
  response({
    400: "Not enough gold or balance limit exceeded", 403: "Unapproved browser origin",
    404: "Resource not found", 409: "Out of stock, stale/reused key, or custom data prevents reset",
    413: "Request exceeds 8 KiB", 415: "Expected application/json", 422: "Invalid request", 503: "Temporary database failure",
  }[code] ?? "Operation failed", error)]));

export const openapi = {
  openapi: "3.1.0",
  info: { title: "One-Eyed Beholder Tavern", version: "1.0.0" },
  paths: {
    "/api/v1/menu": { get: {
      responses: { 200: response("Items with positive stock", { type: "array", items: object({
        id, name: string, category: { enum: ["potion", "scroll", "gear"] }, price_gp: positive, stock: positive,
      }) }), ...errors(503) },
    } },
    "/api/v1/adventurers": { get: {
      responses: { 200: response("Adventurers", { type: "array", items: object({
        id, name: string, character_class: { enum: ["fighter", "wizard", "rogue"] }, gold_pieces: nonnegative,
        is_cursed: { type: "boolean" },
      }) }), ...errors(503) },
    } },
    "/api/v1/demo/reset": {
      get: { responses: { 200: response("Whether this deployment permits demo reset", object({ enabled: { type: "boolean" } })) } },
      post: {
        requestBody: requestBody(object({ idempotency_key: key, confirm: { const: "RESET" } })),
        responses: { 200: response("Demo data restored", object({
          status: { const: "reset" }, adventurers: nonnegative, items: nonnegative,
        })), ...errors(403, 404, 409, 413, 415, 422, 503) },
      },
    },
    "/api/v1/orders": { post: {
      requestBody: requestBody(object({ idempotency_key: key, adventurer_id: id, item_id: id, quantity: positive })),
      responses: {
        201: response("Paid order", object({
          id, status: { const: "paid" }, adventurer_id: id, item_id: id, quantity: positive, total_gp: positive,
        })),
        403: response("cursed_no_potions, cannot_read_magic, or forbidden_origin", error),
        ...errors(400, 404, 409, 413, 415, 422, 503),
      },
    } },
    "/api/v1/adventurers/{adventurer_id}/loot": { post: {
      parameters: [{ name: "adventurer_id", in: "path", required: true, schema: id }],
      requestBody: requestBody(object({ idempotency_key: key, gold_earned: positive })),
      responses: { 200: response("Credited loot", object({
        id, adventurer_id: id, gold_earned: positive, gold_pieces: nonnegative,
      })), ...errors(400, 403, 404, 409, 413, 415, 422, 503) },
    } },
  },
};
