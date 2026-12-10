from datetime import date
from decimal import Decimal

import pytest

from expenses.parsing import ParseError, parse_expense
from tests.conftest import row


def test_parses_a_valid_row():
    expense = parse_expense(row("X1", "2024-03-04", "Meals", "38.50", "usd", receipt=False))
    assert expense.id == "X1"
    assert expense.date == date(2024, 3, 4)
    assert expense.category == "meals"
    assert expense.amount == Decimal("38.50")
    assert expense.currency == "USD"
    assert expense.has_receipt is False


@pytest.mark.parametrize(
    ("overrides", "message"),
    [
        ({"amount": None}, "missing field: amount"),
        ({"amount": "-3"}, "amount must be positive"),
        ({"amount": "abc"}, "not an amount"),
        ({"date": "04/03/2024"}, "invalid date"),
        ({"category": "gifts"}, "unknown category"),
        ({"currency": "EURO"}, "invalid currency"),
        ({"id": ""}, "missing field: id"),
    ],
)
def test_rejects_invalid_rows(overrides, message):
    raw = row("X1", "2024-03-04", "travel", "10")
    raw.update(overrides)
    with pytest.raises(ParseError, match=message):
        parse_expense(raw)
