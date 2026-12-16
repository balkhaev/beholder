"""Persistence for the tavern, its paid receipts and replayable outcomes."""

from datetime import datetime
from typing import Any

from sqlalchemy import BigInteger, CheckConstraint, DateTime, ForeignKey, Identity, String, func
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from .db import Base


class Adventurer(Base):
    __tablename__ = "adventurers"
    __table_args__ = (
        CheckConstraint("gold_pieces >= 0", name="ck_adventurers_balance"),
        CheckConstraint(
            "character_class IN ('fighter', 'wizard', 'rogue')",
            name="ck_adventurers_class",
        ),
    )

    # Keep explicit demo IDs below the range of generated IDs.
    id: Mapped[int] = mapped_column(Identity(start=1000), primary_key=True)
    name: Mapped[str] = mapped_column(String(120))
    character_class: Mapped[str] = mapped_column(String(16))
    gold_pieces: Mapped[int] = mapped_column(BigInteger)


class Item(Base):
    __tablename__ = "items"
    __table_args__ = (
        CheckConstraint("price_gp > 0", name="ck_items_price"),
        CheckConstraint("stock >= 0", name="ck_items_stock"),
        CheckConstraint("category IN ('potion', 'scroll', 'gear')", name="ck_items_category"),
    )

    id: Mapped[int] = mapped_column(Identity(start=1000), primary_key=True)
    name: Mapped[str] = mapped_column(String(120))
    category: Mapped[str] = mapped_column(String(16))
    price_gp: Mapped[int] = mapped_column(BigInteger)
    stock: Mapped[int] = mapped_column(BigInteger)


class Order(Base):
    __tablename__ = "orders"
    __table_args__ = (
        CheckConstraint("quantity > 0", name="ck_orders_quantity"),
        CheckConstraint("total_gp > 0", name="ck_orders_total"),
        CheckConstraint("status = 'paid'", name="ck_orders_status"),
    )

    id: Mapped[int] = mapped_column(Identity(), primary_key=True)
    adventurer_id: Mapped[int] = mapped_column(ForeignKey("adventurers.id"), index=True)
    item_id: Mapped[int] = mapped_column(ForeignKey("items.id"), index=True)
    quantity: Mapped[int] = mapped_column(BigInteger)
    total_gp: Mapped[int] = mapped_column(BigInteger)
    status: Mapped[str] = mapped_column(String(16), server_default="paid")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class Loot(Base):
    __tablename__ = "loot"
    __table_args__ = (CheckConstraint("gold_earned > 0", name="ck_loot_amount"),)

    id: Mapped[int] = mapped_column(Identity(), primary_key=True)
    adventurer_id: Mapped[int] = mapped_column(ForeignKey("adventurers.id"), index=True)
    gold_earned: Mapped[int] = mapped_column(BigInteger)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class IdempotencyRecord(Base):
    __tablename__ = "idempotency_records"
    __table_args__ = (
        # During a write only the key and fingerprint exist. The response and
        # its status become visible together with the business transaction.
        CheckConstraint(
            "(status_code IS NULL) = (response_body IS NULL)",
            name="ck_idempotency_complete_pair",
        ),
        CheckConstraint(
            "status_code BETWEEN 200 AND 499",
            name="ck_idempotency_status",
        ),
    )

    key: Mapped[str] = mapped_column(String(255), primary_key=True)
    fingerprint: Mapped[str] = mapped_column(String(128))
    status_code: Mapped[int | None]
    response_body: Mapped[dict[str, Any] | None] = mapped_column(JSONB(none_as_null=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
