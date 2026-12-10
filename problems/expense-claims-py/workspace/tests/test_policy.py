from datetime import date
from decimal import Decimal

from expenses.models import APPROVED, CAPPED, REJECTED, Expense
from expenses.policy import apply_policy


def expense(id: str, category: str, day: int = 4, receipt: bool = True) -> Expense:
    return Expense(
        id=id,
        employee_id="E1",
        date=date(2024, 3, day),
        category=category,
        amount=Decimal("0"),  # policy works on the converted amount
        currency="EUR",
        merchant="m",
        has_receipt=receipt,
    )


def by_id(lines):
    return {line.expense_id: line for line in lines}


def test_alcohol_is_never_reimbursed():
    [line] = apply_policy([(expense("A", "alcohol"), Decimal("12.00"))])
    assert line.status == REJECTED
    assert line.approved_eur == Decimal("0.00")


def test_receipt_required_above_threshold():
    lines = by_id(
        apply_policy(
            [
                (expense("A", "supplies", receipt=False), Decimal("25.00")),
                (expense("B", "supplies", receipt=False), Decimal("25.01")),
            ]
        )
    )
    assert lines["A"].status == APPROVED
    assert lines["B"].status == REJECTED
    assert "receipt" in lines["B"].reasons[0]


def test_single_meal_above_daily_cap_is_capped():
    [line] = apply_policy([(expense("A", "meals"), Decimal("75.00"))])
    assert line.status == CAPPED
    assert line.approved_eur == Decimal("60.00")
    assert line.claimed_eur == Decimal("75.00")


def test_daily_meal_cap_covers_all_meals_of_the_day():
    lines = by_id(
        apply_policy(
            [
                (expense("B", "meals"), Decimal("35.00")),
                (expense("A", "meals"), Decimal("40.00")),
            ]
        )
    )
    assert lines["A"].approved_eur == Decimal("40.00")
    assert lines["B"].approved_eur == Decimal("20.00")
    assert lines["B"].status == CAPPED


def test_meal_allowance_is_per_day():
    lines = by_id(
        apply_policy(
            [
                (expense("A", "meals", day=4), Decimal("50.00")),
                (expense("B", "meals", day=5), Decimal("50.00")),
            ]
        )
    )
    assert lines["A"].status == APPROVED
    assert lines["B"].status == APPROVED
