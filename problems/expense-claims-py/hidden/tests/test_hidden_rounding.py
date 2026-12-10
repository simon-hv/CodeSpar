import asyncio
from decimal import Decimal

import pytest

from expenses.models import Employee
from expenses.money import convert, round_money
from expenses.rates import StaticFxProvider
from expenses.report import process_claim

RATES = {"USD": {"2024-03-06": "0.9000"}, "JPY": {"2024-03-04": "0.006150"}}
EMP = Employee(id="E1", name="Ana", department="Sales")


def claim(rows):
    return asyncio.run(process_claim(EMP, rows, StaticFxProvider(RATES, latency=0)))


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        ("0.125", "0.13"),
        ("2.675", "2.68"),
        ("0.005", "0.01"),
        ("10.245", "10.25"),
        ("1.2349", "1.23"),
        ("7", "7.00"),
    ],
)
def test_hidden_round_money_half_up(value, expected):
    assert round_money(Decimal(value)) == Decimal(expected)


def test_hidden_convert_half_up():
    assert convert(Decimal("21500"), Decimal("0.006150")) == Decimal("132.23")
    assert convert(Decimal("10.25"), Decimal("0.9000")) == Decimal("9.23")


def test_hidden_report_amounts_are_rounded_half_up():
    report = claim(
        [
            {"id": "A", "employee_id": "E1", "date": "2024-03-06", "category": "software",
             "amount": "10.25", "currency": "USD", "receipt": True},
            {"id": "B", "employee_id": "E1", "date": "2024-03-04", "category": "lodging",
             "amount": "21500", "currency": "JPY", "receipt": True},
            {"id": "C", "employee_id": "E1", "date": "2024-03-04", "category": "supplies",
             "amount": "10.125", "currency": "EUR", "receipt": True},
        ]
    )
    assert report.line("A").approved_eur == Decimal("9.23")
    assert report.line("B").approved_eur == Decimal("132.23")
    assert report.line("C").approved_eur == Decimal("10.13")
    assert report.total_approved == Decimal("151.59")
