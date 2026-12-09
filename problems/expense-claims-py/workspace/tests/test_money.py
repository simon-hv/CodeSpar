from decimal import Decimal

import pytest

from expenses.money import convert, format_eur, round_money, to_decimal


def test_to_decimal_accepts_json_values():
    assert to_decimal("12.30") == Decimal("12.30")
    assert to_decimal(12.3) == Decimal("12.3")
    assert to_decimal(7) == Decimal("7")
    assert to_decimal(" 4.5 ") == Decimal("4.5")


@pytest.mark.parametrize("value", ["abc", "", None, True, "NaN", "Infinity"])
def test_to_decimal_rejects_garbage(value):
    with pytest.raises(ValueError):
        to_decimal(value)


def test_round_money_rounds_to_the_cent():
    assert round_money(Decimal("1.234")) == Decimal("1.23")
    assert round_money(Decimal("1.236")) == Decimal("1.24")
    assert round_money(Decimal("10")) == Decimal("10.00")


def test_convert():
    assert convert(Decimal("100"), Decimal("0.9210")) == Decimal("92.10")
    assert convert(Decimal("21500"), Decimal("0.006150")) == Decimal("132.23")


def test_format_eur():
    assert format_eur(Decimal("1234.5")) == "1,234.50 EUR"
