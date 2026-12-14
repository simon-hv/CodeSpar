from datetime import date, datetime
from decimal import Decimal

from expense_policy import (
    ClaimLine,
    FxRateTable,
    Policy,
    evaluate_claims,
    load_policy,
    load_rates,
)


def _table() -> FxRateTable:
    return FxRateTable(
        {
            date(2025, 2, 28): {"USD": "1.0500", "GBP": "0.8400"},
            date(2025, 3, 3): {"USD": "1.1000", "GBP": "0.8500"},
            date(2025, 3, 4): {"USD": "1.2000", "GBP": "0.8000"},
        }
    )


def _line(line_id, amount, spent_at, currency="EUR", category="meals", employee_id="emp-1"):
    return ClaimLine(
        line_id=line_id,
        employee_id=employee_id,
        category=category,
        amount=Decimal(amount),
        currency=currency,
        spent_at=datetime.fromisoformat(spent_at),
    )


def _policy() -> Policy:
    return Policy(
        company_id="tz-co",
        currency="EUR",
        covered_categories=frozenset({"meals", "transport"}),
        daily_caps={"meals": Decimal("60.00")},
    )


def test_helsinki_early_morning_breakfast_not_charged_to_previous_day():
    lines = [
        _line("D-0302", "60.00", "2025-03-02T20:00:00+02:00"),
        _line("B-0303", "18.50", "2025-03-03T01:30:00+02:00"),
    ]
    dinner, breakfast = evaluate_claims(lines, _policy(), _table())
    assert dinner.reimbursable == Decimal("60.00")
    assert breakfast.reimbursable == Decimal("18.50")
    assert breakfast.rejected == Decimal("0.00")
    assert breakfast.reasons == ()


def test_helsinki_ticket_with_bundled_policy():
    policy = load_policy("nordlys-fi")
    lines = [
        _line("D", "75.00", "2025-03-02T20:00:00+02:00"),
        _line("B", "18.50", "2025-03-03T01:30:00+02:00"),
    ]
    dinner, breakfast = evaluate_claims(lines, policy, load_rates())
    assert dinner.reasons == ()
    assert breakfast.reimbursable == Decimal("18.50")
    assert breakfast.reasons == ()


def test_same_local_day_shares_cap_even_across_utc_midnight():
    # 01:00+02:00 is 23:00 UTC the day before, but it is the same local day.
    lines = [
        _line("L1", "40.00", "2025-03-03T01:00:00+02:00"),
        _line("L2", "40.00", "2025-03-03T20:00:00+02:00"),
    ]
    first, second = evaluate_claims(lines, _policy(), _table())
    assert first.reimbursable == Decimal("40.00")
    assert second.reimbursable == Decimal("20.00")
    assert second.rejected == Decimal("20.00")
    assert second.reasons == ("daily_cap_exceeded",)


def test_negative_offset_late_evening_stays_on_local_day():
    # 21:00-05:00 on 3 March is 02:00 UTC on 4 March; local days differ.
    lines = [
        _line("L1", "50.00", "2025-03-03T21:00:00-05:00"),
        _line("L2", "50.00", "2025-03-04T09:00:00-05:00"),
    ]
    results = evaluate_claims(lines, _policy(), _table())
    assert [r.reimbursable for r in results] == [Decimal("50.00"), Decimal("50.00")]
    assert all(r.reasons == () for r in results)


def test_fx_date_uses_local_day_east_of_utc():
    # Local 4 March (USD 1.20); UTC would be 3 March (USD 1.10).
    line = _line("L1", "120.00", "2025-03-04T00:30:00+02:00", currency="USD", category="transport")
    [result] = evaluate_claims([line], _policy(), _table())
    assert result.claimed == Decimal("100.00")


def test_fx_date_uses_local_day_on_monday_after_weekend():
    # Local Monday 3 March (1.10); UTC Sunday would fall back to 28 Feb (1.05).
    line = _line("L1", "110.00", "2025-03-03T00:30:00+02:00", currency="USD", category="transport")
    [result] = evaluate_claims([line], _policy(), _table())
    assert result.claimed == Decimal("100.00")


def test_fx_date_uses_local_day_west_of_utc():
    # Local 3 March (1.10); UTC would be 4 March (1.20).
    line = _line("L1", "110.00", "2025-03-03T22:00:00-05:00", currency="USD", category="transport")
    [result] = evaluate_claims([line], _policy(), _table())
    assert result.claimed == Decimal("100.00")


def test_daytime_lines_unchanged():
    lines = [
        _line("L1", "40.00", "2025-03-03T12:00:00+02:00"),
        _line("L2", "35.00", "2025-03-03T19:00:00+02:00"),
    ]
    first, second = evaluate_claims(lines, _policy(), _table())
    assert first.reimbursable == Decimal("40.00")
    assert second.reimbursable == Decimal("20.00")
    for r in (first, second):
        assert r.claimed == r.reimbursable + r.rejected
