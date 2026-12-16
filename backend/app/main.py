"""FastAPI routes for the Beholder tavern."""

from typing import Annotated

from fastapi import Depends, FastAPI, Path, Response
from fastapi.responses import JSONResponse
from sqlalchemy import select, text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from .db import get_db
from .models import Adventurer, Item
from .purchases import deposit_loot, idempotent, purchase
from .schemas import AdventurerOut, ErrorOut, ItemOut, LootInput, LootOut, OrderInput, OrderOut

app = FastAPI(title="One-Eyed Beholder Tavern", version="1.0.0")
DbSession = Annotated[Session, Depends(get_db)]


@app.get("/healthz", include_in_schema=False)
def healthz(db: DbSession) -> Response:
    try:
        # Confirm both connectivity and that the required migration ran.
        db.execute(select(Adventurer.id).limit(0))
        db.execute(text("SELECT 1"))
    except SQLAlchemyError:
        return JSONResponse(status_code=503, content={"status": "unavailable"})
    return JSONResponse(content={"status": "ok"})


@app.get("/api/v1/menu", response_model=list[ItemOut])
def menu(db: DbSession, response: Response) -> list[Item]:
    response.headers["Cache-Control"] = "no-store"
    return list(db.scalars(select(Item).where(Item.stock > 0).order_by(Item.id)))


@app.get("/api/v1/adventurers", response_model=list[AdventurerOut])
def adventurers(db: DbSession, response: Response) -> list[Adventurer]:
    response.headers["Cache-Control"] = "no-store"
    return list(db.scalars(select(Adventurer).order_by(Adventurer.id)))


@app.post(
    "/api/v1/orders",
    status_code=201,
    response_model=OrderOut,
    responses={code: {"model": ErrorOut} for code in (400, 403, 404, 409)},
)
def create_order(command: OrderInput, db: DbSession) -> JSONResponse:
    status, body = idempotent(
        db,
        operation_path="POST /api/v1/orders",
        command=command,
        execute=lambda: purchase(db, command),
    )
    return JSONResponse(status_code=status, content=body)


@app.post(
    "/api/v1/adventurers/{adventurer_id}/loot",
    response_model=LootOut,
    responses={code: {"model": ErrorOut} for code in (400, 404, 409)},
)
def add_loot(
    adventurer_id: Annotated[int, Path(ge=1, le=2**31 - 1)],
    command: LootInput,
    db: DbSession,
) -> JSONResponse:
    status, body = idempotent(
        db,
        operation_path=f"POST /api/v1/adventurers/{adventurer_id}/loot",
        command=command,
        execute=lambda: deposit_loot(db, adventurer_id, command),
    )
    return JSONResponse(status_code=status, content=body)
