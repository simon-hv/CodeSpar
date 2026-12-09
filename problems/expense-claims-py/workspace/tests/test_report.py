from decimal import Decimal

from expenses.models import APPROVED, REJECTED, Employee
from expenses.rates import RateCache
from expenses.report import process_batch, process_claim
from tests.conftest import row, run


def test_eur_expenses_need_no_fx_call(ana, provider):
    report = run(process_claim(ana, [row("X1", "2024-03-04", "travel", "412.80")], provider))
    assert report.line("X1").approved_eur == Decimal("412.80")
    assert provider.calls == []


def test_converts_with_the_rate_of_the_expense_day(ana, provider):
    rows = [
        row("X1", "2024-03-04", "lodging", "100", "GBP"),
        row("X2", "2024-03-06", "software", "10.25", "USD"),
    ]
    report = run(process_claim(ana, rows, provider))
    assert report.line("X1").claimed_eur == Decimal("117.00")
    # 10.25 * 0.9000 = 9.225
    assert report.line("X2").claimed_eur == Decimal("9.23")


def test_uses_previous_rate_on_days_without_one(ana, provider):
    report = run(process_claim(ana, [row("X1", "2024-03-09", "travel", "10", "USD")], provider))
    assert report.line("X1").claimed_eur == Decimal("9.00")


def test_bad_rows_become_rejected_lines(ana, provider):
    rows = [
        row("X1", "2024-03-04", "travel", "abc"),
        row("X2", "2024-03-04", "travel", "10", employee_id="E2"),
        row("X3", "2024-03-04", "travel", "10", "XYZ"),
        row("X4", "2024-03-04", "travel", "10"),
    ]
    report = run(process_claim(ana, rows, provider))
    statuses = {line.expense_id: line.status for line in report.lines}
    assert statuses == {"X1": REJECTED, "X2": REJECTED, "X3": REJECTED, "X4": APPROVED}
    assert report.total_approved == Decimal("10")


def test_lines_are_sorted_by_date_then_id(ana, provider):
    rows = [
        row("X3", "2024-03-05", "travel", "1"),
        row("X2", "2024-03-04", "travel", "1"),
        row("X1", "2024-03-05", "travel", "1"),
    ]
    report = run(process_claim(ana, rows, provider))
    assert [line.expense_id for line in report.lines] == ["X2", "X1", "X3"]


def test_rate_cache_reuses_rates(provider):
    cache = RateCache(provider)

    async def twice():
        from datetime import date

        first = await cache.get_rate("USD", date(2024, 3, 4))
        second = await cache.get_rate("USD", date(2024, 3, 4))
        return first, second

    assert run(twice()) == (Decimal("0.9210"), Decimal("0.9210"))
    assert len(provider.calls) == 1


def test_batch_returns_one_report_per_claim(provider):
    ben = Employee(id="E2", name="Ben", department="Engineering")
    claims = [
        (Employee(id="E1", name="Ana", department="Sales"), [row("X1", "2024-03-04", "travel", "5")]),
        (ben, [row("Y1", "2024-03-04", "travel", "7", employee_id="E2")]),
    ]
    reports = run(process_batch(claims, provider))
    assert [r.employee_id for r in reports] == ["E1", "E2"]
    assert [r.total_approved for r in reports] == [Decimal("5"), Decimal("7")]
