"""Initial tavern ledger and idempotency records."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0001"
down_revision = None
branch_labels = None
depends_on = None


def timestamp() -> sa.Column:
    return sa.Column(
        "created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()
    )


def upgrade() -> None:
    op.create_table(
        "adventurers",
        sa.Column("id", sa.Integer, sa.Identity(start=1000), primary_key=True),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("character_class", sa.String(16), nullable=False),
        sa.Column("gold_pieces", sa.BigInteger, nullable=False),
        sa.CheckConstraint(
            "character_class IN ('fighter', 'wizard', 'rogue')",
            name="ck_adventurers_class",
        ),
        sa.CheckConstraint("gold_pieces >= 0", name="ck_adventurers_balance"),
    )
    op.create_table(
        "items",
        sa.Column("id", sa.Integer, sa.Identity(start=1000), primary_key=True),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("category", sa.String(16), nullable=False),
        sa.Column("price_gp", sa.BigInteger, nullable=False),
        sa.Column("stock", sa.BigInteger, nullable=False),
        sa.CheckConstraint("category IN ('potion', 'scroll', 'gear')", name="ck_items_category"),
        sa.CheckConstraint("price_gp > 0", name="ck_items_price"),
        sa.CheckConstraint("stock >= 0", name="ck_items_stock"),
    )
    op.create_table(
        "orders",
        sa.Column("id", sa.Integer, sa.Identity(), primary_key=True),
        sa.Column("adventurer_id", sa.Integer, sa.ForeignKey("adventurers.id"), nullable=False),
        sa.Column("item_id", sa.Integer, sa.ForeignKey("items.id"), nullable=False),
        sa.Column("quantity", sa.BigInteger, nullable=False),
        sa.Column("total_gp", sa.BigInteger, nullable=False),
        sa.Column("status", sa.String(16), server_default="paid", nullable=False),
        timestamp(),
        sa.CheckConstraint("status = 'paid'", name="ck_orders_status"),
        sa.CheckConstraint("quantity > 0", name="ck_orders_quantity"),
        sa.CheckConstraint("total_gp > 0", name="ck_orders_total"),
    )
    op.create_index("ix_orders_adventurer_id", "orders", ["adventurer_id"])
    op.create_index("ix_orders_item_id", "orders", ["item_id"])
    op.create_table(
        "loot",
        sa.Column("id", sa.Integer, sa.Identity(), primary_key=True),
        sa.Column("adventurer_id", sa.Integer, sa.ForeignKey("adventurers.id"), nullable=False),
        sa.Column("gold_earned", sa.BigInteger, nullable=False),
        timestamp(),
        sa.CheckConstraint("gold_earned > 0", name="ck_loot_amount"),
    )
    op.create_index("ix_loot_adventurer_id", "loot", ["adventurer_id"])
    op.create_table(
        "idempotency_records",
        sa.Column("key", sa.String(255), primary_key=True),
        sa.Column("fingerprint", sa.String(128), nullable=False),
        sa.Column("status_code", sa.Integer, nullable=True),
        sa.Column("response_body", postgresql.JSONB(none_as_null=True), nullable=True),
        timestamp(),
        sa.CheckConstraint(
            "(status_code IS NULL) = (response_body IS NULL)",
            name="ck_idempotency_complete_pair",
        ),
        sa.CheckConstraint("status_code BETWEEN 200 AND 499", name="ck_idempotency_status"),
    )


def downgrade() -> None:
    op.drop_table("idempotency_records")
    op.drop_table("loot")
    op.drop_table("orders")
    op.drop_table("items")
    op.drop_table("adventurers")
