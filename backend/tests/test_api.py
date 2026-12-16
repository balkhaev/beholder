from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import pytest
from sqlalchemy import func, select

from app.models import Adventurer, Item, Loot, Order
from app.purchases import order_total

ORDERS = "/api/v1/orders"
MENU = "/api/v1/menu"
HEROES = "/api/v1/adventurers"


def order_payload(key="order-1", hero=1, item=1, quantity=1):
    return {"idempotency_key": key, "adventurer_id": hero, "item_id": item, "quantity": quantity}


def deposit(client, hero, key, amount):
    return client.post(f"{HEROES}/{hero}/loot", json={"idempotency_key": key, "gold_earned": amount})


def balance(client, hero=1):
    return next(row["gold_pieces"] for row in client.get(HEROES).json() if row["id"] == hero)


def quantity_in_stock(client, item=1):
    return next((row["stock"] for row in client.get(MENU).json() if row["id"] == item), 0)


def test_lists_and_health(client):
    assert client.get("/healthz").json() == {"status": "ok"}
    assert [row["id"] for row in client.get(MENU).json()] == [1, 2, 3]
    assert set(client.get(MENU).json()[0]) == {"id", "name", "category", "price_gp", "stock"}
    assert set(client.get(HEROES).json()[0]) == {"id", "name", "character_class", "gold_pieces"}


@pytest.mark.parametrize(("quantity", "total"), [(1, 7), (2, 14), (3, 19), (4, 26), (10, 63)])
def test_discount_rounding(quantity, total):
    assert order_total(7, quantity) == total


def test_order_returns_receipt_debits_gold_and_stock(client, session_factory):
    response = client.post(ORDERS, json=order_payload(quantity=3))
    assert response.status_code == 201
    receipt = response.json()
    assert receipt == {
        "id": receipt["id"],
        "status": "paid",
        "adventurer_id": 1,
        "item_id": 1,
        "quantity": 3,
        "total_gp": 19,
    }
    assert balance(client) == 81 and quantity_in_stock(client) == 9
    with session_factory() as db:
        assert db.get(Order, receipt["id"]).total_gp == 19


def test_business_errors_precede_in_order_and_have_no_economic_effect(client, session_factory):
    insufficient_stock = client.post(ORDERS, json=order_payload("stock", hero=3, item=2, quantity=6))
    blocked_class = client.post(ORDERS, json=order_payload("class", hero=3, item=2))
    empty_wallet = client.post(ORDERS, json=order_payload("wallet", hero=3, item=1))
    assert (insufficient_stock.status_code, insufficient_stock.json()["error"]) == (409, "out_of_stock")
    assert (blocked_class.status_code, blocked_class.json()["error"]) == (403, "cannot_read_magic")
    assert (empty_wallet.status_code, empty_wallet.json()["error"]) == (400, "not_enough_gold")
    assert balance(client, hero=3) == 5
    assert quantity_in_stock(client, item=2) == 5
    assert quantity_in_stock(client, item=1) == 12
    with session_factory() as db:
        assert db.scalar(select(func.count()).select_from(Order)) == 0


def test_wizard_can_buy_a_scroll(client):
    response = client.post(ORDERS, json=order_payload(hero=2, item=2))
    assert response.status_code == 201
    assert response.json()["total_gp"] == 35
    assert balance(client, hero=2) == 65


@pytest.mark.parametrize("quantity", [0, -1, True, 1.5, "1"])
def test_order_requires_positive_integer(client, quantity):
    assert client.post(ORDERS, json=order_payload(quantity=quantity)).status_code == 422


@pytest.mark.parametrize("amount", [0, -1, True, 1.5, "1"])
def test_loot_requires_positive_integer(client, amount):
    assert deposit(client, 1, "validation", amount).status_code == 422


def test_replaying_order_returns_original_receipt_and_does_not_debit_twice(client, session_factory):
    request = order_payload(quantity=3)
    first, replay = (client.post(ORDERS, json=request) for _ in range(2))
    assert first.status_code == replay.status_code == 201
    assert first.json() == replay.json()
    collision = client.post(ORDERS, json={**request, "quantity": 2})
    assert (collision.status_code, collision.json()["error"]) == (409, "idempotency_key_reused")
    assert balance(client) == 81 and quantity_in_stock(client) == 9
    with session_factory() as db:
        assert db.scalar(select(func.count()).select_from(Order)) == 1


def test_replaying_loot_returns_historical_balance_and_rejects_reuse_across_paths(client, session_factory):
    first = deposit(client, 1, "loot-1", 25)
    assert first.status_code == 200 and first.json()["gold_pieces"] == 125
    assert deposit(client, 1, "loot-2", 5).status_code == 200
    replay = deposit(client, 1, "loot-1", 25)
    assert replay.status_code == 200 and replay.json() == first.json()
    assert deposit(client, 1, "loot-1", 24).json()["error"] == "idempotency_key_reused"
    assert deposit(client, 2, "loot-1", 25).json()["error"] == "idempotency_key_reused"
    assert client.post(ORDERS, json=order_payload("loot-1")).json()["error"] == "idempotency_key_reused"
    assert balance(client) == 130
    assert balance(client, hero=2) == 100
    with session_factory() as db:
        assert db.scalar(select(func.count()).select_from(Loot)) == 2


def test_business_failure_is_replayed_after_state_changes(client):
    request = order_payload("wallet-race", hero=3)
    failed = client.post(ORDERS, json=request)
    assert failed.status_code == 400
    assert deposit(client, 3, "new-gold", 20).status_code == 200
    replay = client.post(ORDERS, json=request)
    assert replay.status_code == failed.status_code and replay.json() == failed.json()
    assert client.post(ORDERS, json={**request, "idempotency_key": "new-order"}).status_code == 201


def test_unexpected_error_rolls_back_receipt_stock_money_and_key(client, monkeypatch):
    from app import main

    original = main.purchase

    def fail_after_db_writes(db, request):
        assert original(db, request)[0] == 201
        raise RuntimeError("Injected unexpected failure after flush")

    request = order_payload("uncertain-response")
    with monkeypatch.context() as patch:
        patch.setattr(main, "purchase", fail_after_db_writes)
        assert client.post(ORDERS, json=request).status_code == 500
    assert quantity_in_stock(client) == 12 and balance(client) == 100
    assert client.post(ORDERS, json=request).status_code == 201
    assert quantity_in_stock(client) == 11 and balance(client) == 93


def in_parallel(*operations):
    start = Barrier(len(operations), timeout=5)

    def invoke(operation):
        start.wait()
        return operation()

    with ThreadPoolExecutor(max_workers=len(operations)) as pool:
        futures = [pool.submit(invoke, operation) for operation in operations]
        return [future.result(timeout=15) for future in futures]


def test_two_parallel_orders_cannot_take_last_item_twice(client, session_factory):
    responses = in_parallel(
        lambda: client.post(ORDERS, json=order_payload("last-1", hero=1, item=3)),
        lambda: client.post(ORDERS, json=order_payload("last-2", hero=2, item=3)),
    )
    assert sorted(response.status_code for response in responses) == [201, 409]
    assert next(response for response in responses if response.status_code == 409).json()["error"] == "out_of_stock"
    with session_factory() as db:
        assert db.get(Item, 3).stock == 0
        assert db.scalar(select(func.count()).select_from(Order)) == 1
        assert sum(db.get(Adventurer, hero).gold_pieces for hero in (1, 2)) == 193


def test_parallel_orders_of_different_items_cannot_overdraw_one_hero(client, session_factory):
    assert deposit(client, 3, "top-up", 5).status_code == 200
    responses = in_parallel(
        lambda: client.post(ORDERS, json=order_payload("wallet-1", hero=3, item=1)),
        lambda: client.post(ORDERS, json=order_payload("wallet-2", hero=3, item=3)),
    )
    assert sorted(response.status_code for response in responses) == [201, 400]
    assert next(response for response in responses if response.status_code == 400).json()["error"] == "not_enough_gold"
    with session_factory() as db:
        assert db.get(Adventurer, 3).gold_pieces == 3
        assert db.get(Item, 1).stock + db.get(Item, 3).stock == 12
        assert db.scalar(select(func.count()).select_from(Order)) == 1


def test_parallel_identical_keys_apply_order_and_loot_once(client, session_factory):
    request = order_payload("order-twice")
    orders = in_parallel(*(lambda: client.post(ORDERS, json=request) for _ in range(2)))
    assert orders[0].status_code == orders[1].status_code == 201
    assert orders[0].json() == orders[1].json()
    receipts = in_parallel(*(lambda: deposit(client, 1, "loot-twice", 10) for _ in range(2)))
    assert receipts[0].status_code == receipts[1].status_code == 200
    assert receipts[0].json() == receipts[1].json()
    with session_factory() as db:
        assert db.scalar(select(func.count()).select_from(Order)) == 1
        assert db.scalar(select(func.count()).select_from(Loot)) == 1
        assert db.get(Item, 1).stock == 11
        assert db.get(Adventurer, 1).gold_pieces == 103
