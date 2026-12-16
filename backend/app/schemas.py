"""Shared input and output types for the tavern API."""

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StrictInt, StringConstraints, field_validator

# PostgreSQL IDs are signed integers; monetary values use JS-safe integers.
MAX_SAFE_INTEGER = 2**53 - 1
PositiveId = Annotated[StrictInt, Field(ge=1, le=2**31 - 1)]
PositiveAmount = Annotated[StrictInt, Field(ge=1, le=MAX_SAFE_INTEGER)]
IdempotencyKey = Annotated[str, StringConstraints(min_length=1, max_length=255)]


class WriteInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    idempotency_key: IdempotencyKey

    @field_validator("idempotency_key")
    @classmethod
    def validate_key(cls, key: str) -> str:
        # Keep valid keys verbatim. PostgreSQL text cannot store NUL.
        if not key.strip() or "\0" in key:
            raise ValueError("Idempotency key cannot be blank or contain NUL")
        return key


class OrderInput(WriteInput):
    adventurer_id: PositiveId
    item_id: PositiveId
    quantity: PositiveAmount


class LootInput(WriteInput):
    gold_earned: PositiveAmount


class FromDatabase(BaseModel):
    model_config = ConfigDict(from_attributes=True)


class AdventurerOut(FromDatabase):
    id: int
    name: str
    character_class: Literal["fighter", "wizard", "rogue"]
    gold_pieces: int


class ItemOut(FromDatabase):
    id: int
    name: str
    category: Literal["potion", "scroll", "gear"]
    price_gp: int
    stock: int


class OrderOut(BaseModel):
    id: int
    status: Literal["paid"]
    adventurer_id: int
    item_id: int
    quantity: int
    total_gp: int


class LootOut(BaseModel):
    id: int
    adventurer_id: int
    gold_earned: int
    gold_pieces: int


class ErrorOut(BaseModel):
    error: str
    message: str
