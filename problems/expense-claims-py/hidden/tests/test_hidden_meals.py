import asyncio
from decimal import Decimal

from expenses.models import Employee
from expenses.rates import StaticFxProvider
from expenses.report import process_batch, process_claim

RATES = {"USD": {"2024-03-04": "0.9200"}}
ANA = Employee(id="E1", name="Ana", department="Sales")
BEN = Employee(id="E2", name="Ben", department="Engineering")


def meal(id, amount, day="2024-03-04", receipt=True, currency="EUR", employee="E1"):
    return {"id": id, "employee_id": employee, "date": day, "category": "meals",
            "amount": amount, "currency": currency, "receipt": receipt, "merchant": "m"}


def claim(rows, employee=ANA):
    return asyncio.run(process_claim(employee, rows, StaticFxProvider(RATES, latency=0)))


def approved(report):
    return {line.expense_id: (line.approved_eur, line.status) for line in report.lines}


def test_hidden_meals_share_one_daily_allowance_in_id_order():
    report = claim([meal("M2", "25.00"), meal("M3", "20.00"), meal("M1", "30.00")])
    assert approved(report) == {
        "M1": (Decimal("30.00"), "approved"),
        "M2": (Decimal("25.00"), "approved"),
        "M3": (Decimal("5.00"), "capped"),
    }
    assert report.total_approved == Decimal("60.00")


def test_hidden_allowance_exhausted_gives_zero():
    report = claim([meal("M1", "70.00"), meal("M2", "10.00")])
    assert approved(report) == {
        "M1": (Decimal("60.00"), "capped"),
        "M2": (Decimal("0.00"), "capped"),
    }


def test_hidden_rejected_meals_do_not_use_the_allowance():
    report = claim([meal("M1", "40.00", receipt=False), meal("M2", "50.00")])
    result = approved(report)
    assert result["M1"][1] == "rejected"
    assert result["M2"] == (Decimal("50.00"), "approved")


def test_hidden_allowance_is_per_day_and_in_eur():
    report = claim([
        meal("M1", "50.00", day="2024-03-04"),
        meal("M2", "50.00", day="2024-03-05"),
        meal("M3", "15.00", day="2024-03-04", currency="USD"),  # 13.80 EUR
    ])
    result = approved(report)
    assert result["M1"] == (Decimal("50.00"), "approved")
    assert result["M2"] == (Decimal("50.00"), "approved")
    assert result["M3"] == (Decimal("10.00"), "capped")


def test_hidden_allowance_is_per_employee_in_a_batch():
    reports = asyncio.run(process_batch(
        [(ANA, [meal("A1", "50.00")]), (BEN, [meal("B1", "50.00", employee="E2")])],
        StaticFxProvider(RATES, latency=0),
    ))
    assert [r.total_approved for r in reports] == [Decimal("50.00"), Decimal("50.00")]
