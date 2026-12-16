# HTTP contract

The deployed web client uses same-origin JSON requests; the API serves the
interactive spec at `/docs` and machine-readable spec at `/openapi.json`.

| Request | Successful response |
| --- | --- |
| `GET /api/v1/adventurers` | `200 [{id, name, character_class, gold_pieces}]` |
| `GET /api/v1/menu` | `200 [{id, name, category, price_gp, stock}]`, only `stock > 0` |
| `POST /api/v1/orders` with `{idempotency_key, adventurer_id, item_id, quantity}` | `201 {id, status:"paid", adventurer_id, item_id, quantity, total_gp}` |
| `POST /api/v1/adventurers/{adventurer_id}/loot` with `{idempotency_key, gold_earned}` | `200 {id, adventurer_id, gold_earned, gold_pieces}` |
| `GET /healthz` | `200 {"status":"ok"}` when PostgreSQL and the application schema are available |

IDs, quantity and gold earned are positive integers. The request body is
limited to 8 KiB (`413` for oversized requests). The idempotency key is a
nonblank string of up to 255 characters (clients can use a UUID). Valid keys
are global across both POST endpoints. Retrying the same method, path and
validated JSON payload with the same key returns the saved HTTP status and
body, including deterministic business errors. Reusing the key for anything
else returns `409 idempotency_key_reused`. Failures before commit roll the transaction back and are not saved as receipts.
If a response is lost, or the database is temporarily unavailable (`503`),
retry the same intent with the same key. If the operation did commit, the
saved receipt is returned. Validation failures (`422`) and oversized
requests (`413`) do not claim a key.

Business errors have shape `{"error":"code","message":"human-readable text"}`.
For an order, stock is checked first (`409 out_of_stock`), then scroll
eligibility (`403 cannot_read_magic`), then the price and the balance
(`400 not_enough_gold`). Missing resources are `404`. Deposits larger
than the supported integer balance return `400 balance_limit_exceeded`.
The price uses integer rounding: 3 items at 7 gp cost 19 gp after the
discount, 2 cost 14 gp.
