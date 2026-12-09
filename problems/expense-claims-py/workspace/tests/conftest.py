from __future__ import annotations

import asyncio
from decimal import Decimal

import pytest

from expenses.models import Employee
from expenses.rates import StaticFxProvider

RATES = {
    "USD": {"2024-03-04": "0.9210", "2024-03-05": "0.9190", "2024-03-06": "0.9000"},
    "GBP": {"2024-03-04": "1.1700", "2024-03-05": "1.1690", "2024-03-06": "1.1710"},
}


@pytest.fixture
def provider() -> StaticFxProvider:
    return StaticFxProvider(RATES, latency=0.001)


@pytest.fixture
def ana() -> Employee:
    return Employee(id="E1", name="Ana", department="Sales", mileage_ytd_km=Decimal("0"))


def row(id: str, date: str, category: str, amount: str, currency: str = "EUR", **extra) -> dict:
    return {
        "id": id,
        "employee_id": extra.pop("employee_id", "E1"),
        "date": date,
        "category": category,
        "amount": amount,
        "currency": currency,
        "merchant": extra.pop("merchant", "Some merchant"),
        "receipt": extra.pop("receipt", True),
        **extra,
    }


def run(coro):
    return asyncio.run(coro)
