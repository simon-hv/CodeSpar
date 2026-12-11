"""Daily FX reference rates.

Rates follow the ECB reference convention: every published number is the amount of
foreign currency you get for 1 EUR (e.g. USD 1.0850 means 1 EUR = 1.0850 USD).
The ECB publishes on TARGET business days only, so weekends and holidays fall back
to the most recent earlier publication.
"""

from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal
from typing import Any

from expense_policy.models import parse_amount, to_money

BASE_CURRENCY = "EUR"
MAX_FALLBACK_DAYS = 5


class FxRateMissing(LookupError):
    """No usable rate for a currency on (or shortly before) the requested date."""

    def __init__(self, currency: str, on: date) -> None:
        super().__init__(
            f"no {currency} rate published on {on.isoformat()} "
            f"or in the {MAX_FALLBACK_DAYS} days before"
        )
        self.currency = currency
        self.on = on


class FxRateTable:
    def __init__(self, rates: dict[date, dict[str, Decimal]]) -> None:
        self._rates: dict[date, dict[str, Decimal]] = {
            day: {ccy.upper(): Decimal(str(rate)) for ccy, rate in day_rates.items()}
            for day, day_rates in rates.items()
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> FxRateTable:
        base = str(data.get("base", BASE_CURRENCY)).upper()
        if base != BASE_CURRENCY:
            raise ValueError(f"rate tables must be EUR-based, got base {base!r}")
        rates: dict[date, dict[str, Decimal]] = {}
        for day, day_rates in data.get("rates", {}).items():
            rates[date.fromisoformat(day)] = {
                ccy: parse_amount(value) for ccy, value in day_rates.items()
            }
        return cls(rates)

    def published_days(self) -> list[date]:
        return sorted(self._rates)

    def rate_for(self, currency: str, on: date) -> Decimal:
        """Units of `currency` per 1 EUR, using the latest publication on or before `on`."""
        currency = currency.upper()
        if currency == BASE_CURRENCY:
            return Decimal(1)
        for days_back in range(MAX_FALLBACK_DAYS + 1):
            day_rates = self._rates.get(on - timedelta(days=days_back))
            if day_rates and currency in day_rates:
                return day_rates[currency]
        raise FxRateMissing(currency, on)

    def convert(self, amount: Decimal, from_ccy: str, to_ccy: str, on: date) -> Decimal:
        """Convert through EUR and round to cents half-up."""
        from_ccy, to_ccy = from_ccy.upper(), to_ccy.upper()
        if from_ccy == to_ccy:
            return to_money(amount)
        in_eur = amount * self.rate_for(from_ccy, on)
        return to_money(in_eur / self.rate_for(to_ccy, on))
