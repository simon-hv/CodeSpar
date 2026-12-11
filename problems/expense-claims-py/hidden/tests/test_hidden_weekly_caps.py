import json
from datetime import date, datetime
from decimal import Decimal

from expense_policy import (
    ClaimLine,
    FxRateTable,
    Policy,
    evaluate_claims,
    load_policy,
)

WEEKLY = "weekly_cap_exceeded"
DAILY = "daily_cap_exceeded"


def _table() -> FxRateTable:
    return FxRateTable(
        {
            date(2025, 3, 3): {"USD": "1.1000"},
            date(2025, 3, 4): {"USD": "1.2000"},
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


def _policy(weekly=None) -> Policy:
    kwargs = {}
    if weekly is not None:
        kwargs["weekly_caps"] = weekly
    return Policy(
        company_id="wk-co",
        currency="EUR",
        covered_categories=frozenset({"meals", "lodging", "transport"}),
        daily_caps={"meals": Decimal("60.00"), "lodging": Decimal("150.00")},
        **kwargs,
    )


MEALS_150 = {"meals": Decimal("150.00")}


def _amounts(results):
    return [r.reimbursable for r in results]


def test_policy_weekly_caps_default_empty():
    assert _policy().weekly_caps == {}


def test_policy_from_dict_reads_weekly_caps():
    p = Policy.from_dict(
        {
            "company_id": "x",
            "currency": "EUR",
            "covered_categories": ["meals"],
            "daily_caps": {"meals": "60.00"},
            "weekly_caps": {"meals": "150.00"},
        }
    )
    assert p.weekly_caps == {"meals": Decimal("150.00")}
    assert isinstance(p.weekly_caps["meals"], Decimal)


def test_policy_from_dict_without_weekly_caps():
    p = Policy.from_dict(
        {"company_id": "x", "currency": "EUR", "covered_categories": ["meals"],
         "daily_caps": {"meals": "60.00"}}
    )
    assert not p.weekly_caps


def test_bundled_acme_has_weekly_meals_cap():
    assert load_policy("acme-eu").weekly_caps == {"meals": Decimal("150.00")}


def test_load_policy_from_custom_path(tmp_path):
    path = tmp_path / "policies.json"
    path.write_text(
        json.dumps(
            {
                "policies": [
                    {"company_id": "a", "currency": "EUR", "covered_categories": ["meals"],
                     "daily_caps": {"meals": "60.00"}, "weekly_caps": {"meals": "90.00"}},
                    {"company_id": "b", "currency": "EUR", "covered_categories": ["meals"],
                     "daily_caps": {"meals": "60.00"}},
                ]
            }
        ),
        encoding="utf-8",
    )
    assert load_policy("a", str(path)).weekly_caps == {"meals": Decimal("90.00")}
    assert not load_policy("b", str(path)).weekly_caps


def test_acceptance_example():
    lines = [
        _line("MON", "55.00", "2025-03-03T12:00:00+01:00"),
        _line("TUE", "55.00", "2025-03-04T12:00:00+01:00"),
        _line("WED", "55.00", "2025-03-05T12:00:00+01:00"),
        _line("THU", "40.00", "2025-03-06T12:00:00+01:00"),
        _line("NEXT-MON", "30.00", "2025-03-10T12:00:00+01:00"),
    ]
    mon, tue, wed, thu, nxt = evaluate_claims(lines, _policy(MEALS_150), _table())
    assert _amounts([mon, tue, wed, thu, nxt]) == [
        Decimal("55.00"), Decimal("55.00"), Decimal("40.00"), Decimal("0.00"), Decimal("30.00"),
    ]
    assert mon.reasons == () and tue.reasons == ()
    assert wed.reasons == (WEEKLY,)
    assert wed.rejected == Decimal("15.00")
    assert thu.reasons == (WEEKLY,)
    assert thu.rejected == Decimal("40.00")
    assert nxt.reasons == ()
    assert nxt.rejected == Decimal("0.00")


def test_daily_then_weekly_reason_order():
    lines = [
        _line("MON", "55.00", "2025-03-03T12:00:00+01:00"),
        _line("TUE", "55.00", "2025-03-04T12:00:00+01:00"),
        _line("WED", "70.00", "2025-03-05T12:00:00+01:00"),
    ]
    _, _, wed = evaluate_claims(lines, _policy(MEALS_150), _table())
    assert wed.claimed == Decimal("70.00")
    assert wed.reimbursable == Decimal("40.00")
    assert wed.rejected == Decimal("30.00")
    assert wed.reasons == (DAILY, WEEKLY)


def test_only_daily_reason_when_weekly_not_binding():
    lines = [_line("MON", "80.00", "2025-03-03T12:00:00+01:00")]
    [r] = evaluate_claims(lines, _policy(MEALS_150), _table())
    assert r.reimbursable == Decimal("60.00")
    assert r.reasons == (DAILY,)


def test_weekly_allowance_counts_reimbursed_not_claimed():
    lines = [
        _line("MON", "100.00", "2025-03-03T12:00:00+01:00"),
        _line("TUE", "100.00", "2025-03-04T12:00:00+01:00"),
        _line("WED", "50.00", "2025-03-05T12:00:00+01:00"),
    ]
    mon, tue, wed = evaluate_claims(lines, _policy(MEALS_150), _table())
    assert mon.reimbursable == Decimal("60.00") and mon.reasons == (DAILY,)
    assert tue.reimbursable == Decimal("60.00") and tue.reasons == (DAILY,)
    assert wed.reimbursable == Decimal("30.00")
    assert wed.reasons == (WEEKLY,)


def test_weekly_allocation_is_chronological_results_in_input_order():
    lines = [
        _line("THU", "40.00", "2025-03-06T12:00:00+01:00"),
        _line("WED", "55.00", "2025-03-05T12:00:00+01:00"),
        _line("TUE", "55.00", "2025-03-04T12:00:00+01:00"),
        _line("MON", "55.00", "2025-03-03T12:00:00+01:00"),
    ]
    results = evaluate_claims(lines, _policy(MEALS_150), _table())
    assert [r.line_id for r in results] == ["THU", "WED", "TUE", "MON"]
    assert _amounts(results) == [
        Decimal("0.00"), Decimal("40.00"), Decimal("55.00"), Decimal("55.00"),
    ]


def test_weekly_ties_break_on_line_id():
    lines = [
        _line("MON", "60.00", "2025-03-03T12:00:00+01:00"),
        _line("TUE", "60.00", "2025-03-04T12:00:00+01:00"),
        _line("W-B", "20.00", "2025-03-05T12:00:00+01:00"),
        _line("W-A", "20.00", "2025-03-05T12:00:00+01:00"),
    ]
    _, _, b, a = evaluate_claims(lines, _policy(MEALS_150), _table())
    assert a.reimbursable == Decimal("20.00") and a.reasons == ()
    assert b.reimbursable == Decimal("10.00") and b.reasons == (WEEKLY,)


def test_employees_do_not_share_weekly_bucket():
    lines = [
        _line("A1", "60.00", "2025-03-03T12:00:00+01:00", employee_id="emp-a"),
        _line("A2", "60.00", "2025-03-04T12:00:00+01:00", employee_id="emp-a"),
        _line("A3", "60.00", "2025-03-05T12:00:00+01:00", employee_id="emp-a"),
        _line("B1", "50.00", "2025-03-05T13:00:00+01:00", employee_id="emp-b"),
    ]
    a1, a2, a3, b1 = evaluate_claims(lines, _policy(MEALS_150), _table())
    assert a3.reimbursable == Decimal("30.00")
    assert b1.reimbursable == Decimal("50.00") and b1.reasons == ()


def test_category_without_weekly_cap_is_unaffected():
    lines = [
        _line(f"LDG{i}", "140.00", f"2025-03-0{3 + i}T12:00:00+01:00", category="lodging")
        for i in range(4)
    ] + [
        _line("TR", "500.00", "2025-03-05T12:00:00+01:00", category="transport"),
    ]
    with_weekly = evaluate_claims(lines, _policy(MEALS_150), _table())
    without = evaluate_claims(lines, _policy(), _table())
    assert with_weekly == without
    assert all(r.reasons == () for r in with_weekly)
    assert all(r.reimbursable == r.claimed for r in with_weekly)


def test_policy_without_weekly_caps_unchanged_behaviour():
    lines = [
        _line("MON", "55.00", "2025-03-03T12:00:00+01:00"),
        _line("TUE", "55.00", "2025-03-04T12:00:00+01:00"),
        _line("WED", "55.00", "2025-03-05T12:00:00+01:00"),
        _line("THU", "70.00", "2025-03-06T12:00:00+01:00"),
    ]
    results = evaluate_claims(lines, _policy(), _table())
    assert _amounts(results) == [
        Decimal("55.00"), Decimal("55.00"), Decimal("55.00"), Decimal("60.00"),
    ]
    assert [r.reasons for r in results] == [(), (), (), (DAILY,)]


def test_weekly_cap_applies_in_company_currency():
    lines = [
        _line("MON", "66.00", "2025-03-03T12:00:00+01:00", currency="USD"),  # 60.00
        _line("TUE", "72.00", "2025-03-04T12:00:00+01:00", currency="USD"),  # 60.00
        _line("WED", "36.00", "2025-03-05T12:00:00+01:00", currency="USD"),  # 30.00
        _line("THU", "12.00", "2025-03-06T12:00:00+01:00", currency="USD"),  # 10.00
    ]
    results = evaluate_claims(lines, _policy(MEALS_150), _table())
    assert [r.claimed for r in results] == [
        Decimal("60.00"), Decimal("60.00"), Decimal("30.00"), Decimal("10.00"),
    ]
    assert _amounts(results) == [
        Decimal("60.00"), Decimal("60.00"), Decimal("30.00"), Decimal("0.00"),
    ]
    assert results[3].reasons == (WEEKLY,)


def test_iso_week_uses_local_date_at_week_boundary():
    lines = [
        _line("MON", "60.00", "2025-03-03T12:00:00+02:00"),
        _line("TUE", "60.00", "2025-03-04T12:00:00+02:00"),
        _line("SUN", "30.00", "2025-03-09T23:30:00+02:00"),
        # Local Monday 10 March, although still Sunday in UTC.
        _line("NEXT", "40.00", "2025-03-10T00:30:00+02:00"),
    ]
    _, _, sun, nxt = evaluate_claims(lines, _policy(MEALS_150), _table())
    assert sun.reimbursable == Decimal("30.00") and sun.reasons == ()
    assert nxt.reimbursable == Decimal("40.00") and nxt.reasons == ()


def test_iso_week_local_sunday_west_of_utc_stays_in_week():
    lines = [
        _line("MON", "60.00", "2025-03-03T12:00:00-05:00"),
        _line("TUE", "60.00", "2025-03-04T12:00:00-05:00"),
        _line("WED", "30.00", "2025-03-05T12:00:00-05:00"),
        # Local Sunday 9 March; Monday in UTC.
        _line("SUN", "20.00", "2025-03-09T22:00:00-05:00"),
    ]
    *_, sun = evaluate_claims(lines, _policy(MEALS_150), _table())
    assert sun.reimbursable == Decimal("0.00")
    assert sun.reasons == (WEEKLY,)


def test_iso_week_spans_year_boundary():
    lines = [
        _line("SUN-W52", "60.00", "2024-12-29T12:00:00+01:00"),
        _line("MON-W01", "60.00", "2024-12-30T12:00:00+01:00"),
        _line("THU-W01", "60.00", "2025-01-02T12:00:00+01:00"),
        _line("FRI-W01", "60.00", "2025-01-03T12:00:00+01:00"),
    ]
    sun, mon, thu, fri = evaluate_claims(lines, _policy(MEALS_150), _table())
    assert sun.reimbursable == Decimal("60.00")
    assert mon.reimbursable == Decimal("60.00")
    assert thu.reimbursable == Decimal("60.00")
    assert fri.reimbursable == Decimal("30.00")
    assert fri.reasons == (WEEKLY,)


def test_amounts_balance_and_have_two_decimals():
    lines = [
        _line("A", "55.555", "2025-03-03T12:00:00+01:00"),
        _line("B", "70.00", "2025-03-04T12:00:00+01:00"),
        _line("C", "45.67", "2025-03-05T12:00:00+01:00", currency="USD"),
        _line("D", "33.00", "2025-03-06T12:00:00+01:00"),
        _line("E", "200.00", "2025-03-06T13:00:00+01:00", category="lodging"),
    ]
    for r in evaluate_claims(lines, _policy(MEALS_150), _table()):
        assert r.claimed == r.reimbursable + r.rejected
        assert r.reimbursable >= Decimal("0.00")
        for value in (r.claimed, r.reimbursable, r.rejected):
            assert value.as_tuple().exponent == -2
