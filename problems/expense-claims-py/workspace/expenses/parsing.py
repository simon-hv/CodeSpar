"""Turns raw claim rows (JSON objects from the expense app) into Expense objects."""

from __future__ import annotations

import re
from collections.abc import Mapping
from datetime import date
from typing import Any

from expenses.models import CATEGORIES, Expense
from expenses.money import to_decimal

_CURRENCY = re.compile(r"^[A-Z]{3}$")


class ParseError(ValueError):
    """A claim row that cannot be processed. The message is shown to the employee."""


def _required(row: Mapping[str, Any], key: str) -> Any:
    value = row.get(key)
    if value is None or (isinstance(value, str) and not value.strip()):
        raise ParseError(f"missing field: {key}")
    return value


def parse_date(value: Any) -> date:
    try:
        return date.fromisoformat(str(value))
    except ValueError as exc:
        raise ParseError(f"invalid date: {value!r}") from exc


def parse_expense(row: Mapping[str, Any]) -> Expense:
    category = str(_required(row, "category")).strip().lower()
    if category not in CATEGORIES:
        raise ParseError(f"unknown category: {category}")

    try:
        amount = to_decimal(_required(row, "amount"))
    except ValueError as exc:
        raise ParseError(str(exc)) from exc
    if amount <= 0:
        raise ParseError("amount must be positive")

    currency = str(_required(row, "currency")).strip().upper()
    if not _CURRENCY.match(currency):
        raise ParseError(f"invalid currency: {currency}")

    return Expense(
        id=str(_required(row, "id")),
        employee_id=str(_required(row, "employee_id")),
        date=parse_date(_required(row, "date")),
        category=category,
        amount=amount,
        currency=currency,
        merchant=str(row.get("merchant") or "").strip(),
        has_receipt=bool(row.get("receipt", False)),
        description=str(row.get("description") or "").strip(),
    )
