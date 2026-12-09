"""Foreign exchange rates.

Production uses a paid FX API billed per request, so rates are cached per (currency, day)
for the lifetime of a batch.
"""

from __future__ import annotations

import asyncio
import json
from datetime import date, timedelta
from decimal import Decimal
from pathlib import Path
from typing import Protocol

BASE_CURRENCY = "EUR"


class FxError(RuntimeError):
    pass


class FxProvider(Protocol):
    async def fetch_rate(self, currency: str, day: date) -> Decimal:
        """EUR value of one unit of `currency` on `day`."""
        ...


class StaticFxProvider:
    """Rates from a table ({currency: {"YYYY-MM-DD": "rate"}}), with API-like latency.

    Like the real API, a day without a published rate (weekend, holiday) uses the closest
    previous published rate, up to 7 days back.
    """

    def __init__(self, table: dict[str, dict[str, str]], latency: float = 0.01) -> None:
        self._table = {
            cur.upper(): {date.fromisoformat(d): Decimal(r) for d, r in days.items()}
            for cur, days in table.items()
        }
        self._latency = latency
        self.calls: list[tuple[str, date]] = []

    @classmethod
    def from_file(cls, path: str | Path, latency: float = 0.0) -> StaticFxProvider:
        return cls(json.loads(Path(path).read_text()), latency=latency)

    async def fetch_rate(self, currency: str, day: date) -> Decimal:
        self.calls.append((currency, day))
        await asyncio.sleep(self._latency)
        days = self._table.get(currency.upper())
        if days is None:
            raise FxError(f"no rates for {currency}")
        for back in range(8):
            rate = days.get(day - timedelta(days=back))
            if rate is not None:
                return rate
        raise FxError(f"no {currency} rate around {day.isoformat()}")


class RateCache:
    """Caches provider rates per (currency, day). EUR never hits the provider."""

    def __init__(self, provider: FxProvider) -> None:
        self._provider = provider
        self._rates: dict[tuple[str, date], Decimal] = {}

    async def get_rate(self, currency: str, day: date) -> Decimal:
        if currency == BASE_CURRENCY:
            return Decimal("1")
        key = (currency, day)
        if key in self._rates:
            return self._rates[key]
        rate = await self._provider.fetch_rate(currency, day)
        self._rates[key] = rate
        return rate
