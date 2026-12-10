import asyncio
from datetime import date
from decimal import Decimal

from expenses.models import Employee
from expenses.rates import FxError, RateCache, StaticFxProvider
from expenses.report import process_batch

RATES = {
    "USD": {"2024-03-04": "0.9210", "2024-03-05": "0.9190"},
    "GBP": {"2024-03-04": "1.1700", "2024-03-05": "1.1690"},
}


class FlakyProvider:
    """Fails the first call, then answers."""

    def __init__(self):
        self.calls = 0

    async def fetch_rate(self, currency, day):
        self.calls += 1
        await asyncio.sleep(0.005)
        if self.calls == 1:
            raise FxError("upstream timeout")
        return Decimal("0.5")


def test_hidden_concurrent_lookups_share_one_request():
    provider = StaticFxProvider(RATES, latency=0.01)
    cache = RateCache(provider)

    async def many():
        return await asyncio.gather(*(cache.get_rate("USD", date(2024, 3, 4)) for _ in range(20)))

    rates = asyncio.run(many())
    assert set(rates) == {Decimal("0.9210")}
    assert len(provider.calls) == 1


def test_hidden_batch_requests_each_currency_day_once():
    provider = StaticFxProvider(RATES, latency=0.01)
    claims = []
    for i in range(6):
        emp = Employee(id=f"E{i}", name=f"Emp {i}", department="Sales")
        rows = [
            {"id": f"U{i}", "employee_id": emp.id, "date": "2024-03-04", "category": "travel",
             "amount": "10", "currency": "USD", "receipt": True},
            {"id": f"G{i}", "employee_id": emp.id, "date": "2024-03-05", "category": "travel",
             "amount": "10", "currency": "GBP", "receipt": True},
            {"id": f"U2{i}", "employee_id": emp.id, "date": "2024-03-04", "category": "supplies",
             "amount": "3", "currency": "USD", "receipt": True},
            {"id": f"E{i}", "employee_id": emp.id, "date": "2024-03-04", "category": "supplies",
             "amount": "3", "currency": "EUR", "receipt": True},
        ]
        claims.append((emp, rows))
    reports = asyncio.run(process_batch(claims, provider))
    assert sorted(provider.calls) == [("GBP", date(2024, 3, 5)), ("USD", date(2024, 3, 4))]
    # 9.21 + 11.69 + 2.76 (2.763) + 3.00
    assert all(r.total_approved == Decimal("26.66") for r in reports)


def test_hidden_failures_are_not_cached():
    provider = FlakyProvider()
    cache = RateCache(provider)

    async def scenario():
        first = await asyncio.gather(
            *(cache.get_rate("USD", date(2024, 3, 4)) for _ in range(3)), return_exceptions=True
        )
        second = await cache.get_rate("USD", date(2024, 3, 4))
        return first, second

    first, second = asyncio.run(scenario())
    assert isinstance(first[0], FxError)
    # Whether concurrent waiters share the failure or retry is up to the implementation;
    # what matters is that the failure is not cached.
    assert second == Decimal("0.5")
    assert 2 <= provider.calls <= 3
