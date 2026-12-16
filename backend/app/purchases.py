"""Transactional order and loot operations with durable idempotency."""

from collections.abc import Callable
from hashlib import sha256
import json
from typing import Any

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from .models import Adventurer, IdempotencyRecord, Item, Loot, Order
from .schemas import MAX_SAFE_INTEGER, LootInput, OrderInput, WriteInput

Result = tuple[int, dict[str, Any]]


def error(status: int, code: str, message: str) -> Result:
    return status, {"error": code, "message": message}


def idempotent(
    db: Session,
    *,
    operation_path: str,
    command: WriteInput,
    execute: Callable[[], Result],
) -> Result:
    payload = command.model_dump(exclude={"idempotency_key"})
    canonical = json.dumps([operation_path, payload], sort_keys=True, separators=(",", ":"))
    fingerprint = sha256(canonical.encode("utf-8")).hexdigest()

    # With PostgreSQL READ COMMITTED, a concurrent insert for the same key
    # waits for this transaction to commit or roll back. After a conflict the
    # following SELECT can see the committed record and its complete receipt.
    # No key or receipt is left behind if execute() or commit() fails.
    with db.begin():
        inserted = db.execute(
            insert(IdempotencyRecord)
            .values(key=command.idempotency_key, fingerprint=fingerprint)
            .on_conflict_do_nothing(index_elements=[IdempotencyRecord.key])
            .returning(IdempotencyRecord.key)
        ).scalar_one_or_none()
        record = db.get(IdempotencyRecord, command.idempotency_key)
        if record is None:
            raise RuntimeError("The idempotency record could not be loaded")

        if inserted is None:
            if record.fingerprint != fingerprint:
                return error(409, "idempotency_key_reused", "This key already belongs to a different request.")
            if record.status_code is None or record.response_body is None:
                raise RuntimeError("The committed idempotency record has no result")
            return record.status_code, record.response_body

        status, response = execute()
        record.status_code = status
        record.response_body = response
        return status, response


def order_total(price_gp: int, quantity: int) -> int:
    subtotal = price_gp * quantity
    # ceil(subtotal * 0.9), computed without floating-point rounding.
    return (subtotal * 9 + 9) // 10 if quantity >= 3 else subtotal


def purchase(db: Session, command: OrderInput) -> Result:
    # Every order locks item then adventurer. Loot only locks adventurer.
    item = db.execute(
        select(Item).where(Item.id == command.item_id).with_for_update()
    ).scalar_one_or_none()
    if item is None:
        return error(404, "item_not_found", "This item does not exist.")
    if item.stock < command.quantity:
        return error(409, "out_of_stock", "There is not enough stock to fill this order.")

    adventurer = db.execute(
        select(Adventurer).where(Adventurer.id == command.adventurer_id).with_for_update()
    ).scalar_one_or_none()
    if adventurer is None:
        return error(404, "adventurer_not_found", "This adventurer does not exist.")
    if item.category == "scroll" and adventurer.character_class != "wizard":
        return error(403, "cannot_read_magic", "Only wizards may buy scrolls.")

    total_gp = order_total(item.price_gp, command.quantity)
    if adventurer.gold_pieces < total_gp:
        return error(400, "not_enough_gold", "This adventurer does not have enough gold.")

    item.stock -= command.quantity
    adventurer.gold_pieces -= total_gp
    receipt = Order(
        adventurer_id=adventurer.id,
        item_id=item.id,
        quantity=command.quantity,
        total_gp=total_gp,
        status="paid",
    )
    db.add(receipt)
    db.flush()
    return 201, {
        "id": receipt.id,
        "status": receipt.status,
        "adventurer_id": receipt.adventurer_id,
        "item_id": receipt.item_id,
        "quantity": receipt.quantity,
        "total_gp": receipt.total_gp,
    }


def deposit_loot(db: Session, adventurer_id: int, command: LootInput) -> Result:
    adventurer = db.execute(
        select(Adventurer).where(Adventurer.id == adventurer_id).with_for_update()
    ).scalar_one_or_none()
    if adventurer is None:
        return error(404, "adventurer_not_found", "This adventurer does not exist.")
    balance = adventurer.gold_pieces + command.gold_earned
    if balance > MAX_SAFE_INTEGER:
        return error(400, "balance_limit_exceeded", "This deposit would exceed the maximum gold balance.")

    adventurer.gold_pieces = balance
    receipt = Loot(adventurer_id=adventurer.id, gold_earned=command.gold_earned)
    db.add(receipt)
    db.flush()
    return 200, {
        "id": receipt.id,
        "adventurer_id": receipt.adventurer_id,
        "gold_earned": receipt.gold_earned,
        "gold_pieces": adventurer.gold_pieces,
    }
