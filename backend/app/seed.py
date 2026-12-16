"""Insert the initial fixtures without restoring spent gold or sold stock.

From backend/: alembic upgrade head && python -m app.seed
"""

from sqlalchemy.dialects.postgresql import insert

from .db import SessionLocal
from .models import Adventurer, Item

ADVENTURERS = [
    dict(id=1, name="Бран", character_class="fighter", gold_pieces=100),
    dict(id=2, name="Лира", character_class="wizard", gold_pieces=120),
    dict(id=3, name="Финн", character_class="rogue", gold_pieces=70),
]

ITEMS = [
    dict(id=1, name="Зелье лечения", category="potion", price_gp=7, stock=12),
    dict(id=2, name="Свиток Огненного шара", category="scroll", price_gp=35, stock=5),
    dict(id=3, name="Факел", category="gear", price_gp=3, stock=1),
]


def seed() -> None:
    with SessionLocal.begin() as db:
        for model, rows in ((Adventurer, ADVENTURERS), (Item, ITEMS)):
            db.execute(insert(model).values(rows).on_conflict_do_nothing(index_elements=["id"]))


if __name__ == "__main__":
    seed()
