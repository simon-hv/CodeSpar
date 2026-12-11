from datetime import date
from decimal import Decimal

import pytest

from expense_policy import FxRateMissing, FxRateTable, load_rates


def test_rate_for_published_day(rates):
    assert rates.rate_for("USD", date(2025, 3, 3)) == Decimal("1.1000")


def test_eur_is_identity(rates):
    assert rates.rate_for("EUR", date(2030, 1, 1)) == Decimal(1)


def test_weekend_falls_back_to_previous_publication(rates):
    assert rates.rate_for("USD", date(2025, 3, 1)) == Decimal("1.0500")
    assert rates.rate_for("GBP", date(2025, 3, 2)) == Decimal("0.8400")


def test_fallback_reaches_five_days_back(rates):
    assert rates.rate_for("USD", date(2025, 3, 9)) == Decimal("1.2000")


def test_missing_rate_beyond_fallback_window(rates):
    with pytest.raises(FxRateMissing):
        rates.rate_for("USD", date(2025, 3, 10))


def test_unknown_currency_raises(rates):
    with pytest.raises(FxRateMissing):
        rates.rate_for("JPY", date(2025, 3, 3))


def test_convert_foreign_to_eur(rates):
    # 1 EUR = 1.10 USD, so 110 USD is 100 EUR.
    assert rates.convert(Decimal("110.00"), "USD", "EUR", date(2025, 3, 3)) == Decimal("100.00")


def test_convert_eur_to_foreign(rates):
    assert rates.convert(Decimal("100.00"), "EUR", "SEK", date(2025, 3, 3)) == Decimal("1100.00")


def test_cross_conversion_goes_through_eur(rates):
    # 110 USD -> 100 EUR -> 85 GBP
    assert rates.convert(Decimal("110.00"), "USD", "GBP", date(2025, 3, 3)) == Decimal("85.00")


def test_same_currency_is_rounded_half_up(rates):
    assert rates.convert(Decimal("10.005"), "EUR", "EUR", date(2025, 3, 3)) == Decimal("10.01")


def test_from_dict_parses_string_rates():
    table = FxRateTable.from_dict(
        {"base": "EUR", "rates": {"2025-03-03": {"USD": "1.0479"}}}
    )
    assert table.rate_for("usd", date(2025, 3, 3)) == Decimal("1.0479")


def test_from_dict_rejects_non_eur_base():
    with pytest.raises(ValueError):
        FxRateTable.from_dict({"base": "USD", "rates": {}})


def test_bundled_rates_cover_weekends():
    table = load_rates()
    assert table.rate_for("PLN", date(2025, 3, 8)) == Decimal("4.1725")
