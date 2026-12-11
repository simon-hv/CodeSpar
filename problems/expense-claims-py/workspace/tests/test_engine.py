from decimal import Decimal
from pathlib import Path

from expense_policy import Policy, evaluate_claims, load_claims, load_policy, load_rates
from expense_policy.models import to_money

from conftest import make_line

SAMPLE = Path(__file__).resolve().parent.parent / "expense_policy" / "data" / "sample_claims.json"


def test_eur_line_under_cap_is_fully_reimbursed(policy, rates):
    [result] = evaluate_claims([make_line("L1", "42.50")], policy, rates)
    assert (result.claimed, result.reimbursable, result.rejected) == (
        Decimal("42.50"), Decimal("42.50"), Decimal("0.00"),
    )
    assert result.reasons == ()


def test_foreign_line_is_converted_to_company_currency(policy, rates):
    [result] = evaluate_claims([make_line("L1", "55.00", currency="USD")], policy, rates)
    assert result.claimed == Decimal("50.00")
    assert result.reimbursable == Decimal("50.00")


def test_converted_amount_drives_the_cap(policy, rates):
    # 77 USD at 1.10 = 70.00 EUR, over the 60.00 meals cap.
    [result] = evaluate_claims([make_line("L1", "77.00", currency="USD")], policy, rates)
    assert result.claimed == Decimal("70.00")
    assert result.reimbursable == Decimal("60.00")
    assert result.rejected == Decimal("10.00")
    assert result.reasons == ("daily_cap_exceeded",)


def test_cents_round_half_up(policy, rates):
    [result] = evaluate_claims([make_line("L1", "12.345", category="transport")], policy, rates)
    assert result.claimed == Decimal("12.35")
    assert to_money(Decimal("2.675")) == Decimal("2.68")


def test_partial_reimbursement_when_crossing_cap(policy, rates):
    lines = [
        make_line("L1", "40.00", spent_at="2025-03-03T12:00:00+02:00"),
        make_line("L2", "35.00", spent_at="2025-03-03T19:00:00+02:00"),
    ]
    first, second = evaluate_claims(lines, policy, rates)
    assert first.reimbursable == Decimal("40.00") and first.reasons == ()
    assert second.reimbursable == Decimal("20.00")
    assert second.rejected == Decimal("15.00")
    assert second.reasons == ("daily_cap_exceeded",)


def test_allocation_is_chronological_but_results_keep_input_order(policy, rates):
    lines = [
        make_line("L-late", "50.00", spent_at="2025-03-03T20:00:00+02:00"),
        make_line("L-early", "50.00", spent_at="2025-03-03T09:00:00+02:00"),
    ]
    results = evaluate_claims(lines, policy, rates)
    assert [r.line_id for r in results] == ["L-late", "L-early"]
    assert results[1].reimbursable == Decimal("50.00")
    assert results[0].reimbursable == Decimal("10.00")


def test_same_timestamp_ties_break_on_line_id(policy, rates):
    lines = [make_line("L-B", "50.00"), make_line("L-A", "50.00")]
    b, a = evaluate_claims(lines, policy, rates)
    assert a.reimbursable == Decimal("50.00")
    assert b.reimbursable == Decimal("10.00")


def test_uncovered_category_is_rejected(policy, rates):
    [result] = evaluate_claims([make_line("L1", "80.00", category="entertainment")], policy, rates)
    assert result.reimbursable == Decimal("0.00")
    assert result.rejected == Decimal("80.00")
    assert result.reasons == ("category_not_covered",)


def test_category_without_cap_is_not_limited(policy, rates):
    [result] = evaluate_claims([make_line("L1", "500.00", category="transport")], policy, rates)
    assert result.reimbursable == Decimal("500.00")


def test_caps_are_separate_per_employee(policy, rates):
    lines = [
        make_line("L1", "60.00", employee_id="emp-1"),
        make_line("L2", "60.00", employee_id="emp-2"),
    ]
    assert [r.reimbursable for r in evaluate_claims(lines, policy, rates)] == [
        Decimal("60.00"), Decimal("60.00"),
    ]


def test_caps_reset_on_the_next_day(policy, rates):
    lines = [
        make_line("L1", "60.00", spent_at="2025-03-03T13:00:00+02:00"),
        make_line("L2", "60.00", spent_at="2025-03-04T13:00:00+02:00"),
    ]
    assert all(r.reasons == () for r in evaluate_claims(lines, policy, rates))


def test_policy_from_dict_parses_caps():
    policy = Policy.from_dict(
        {
            "company_id": "x",
            "currency": "gbp",
            "covered_categories": ["meals"],
            "daily_caps": {"meals": "50"},
        }
    )
    assert policy.currency == "GBP"
    assert policy.daily_caps == {"meals": Decimal("50.00")}


def test_sample_batch_balances():
    lines = load_claims(str(SAMPLE))
    results = evaluate_claims(lines, load_policy("acme-eu"), load_rates())
    assert len(results) == len(lines) == 15
    for result in results:
        assert result.claimed == result.reimbursable + result.rejected
        assert result.claimed.as_tuple().exponent == -2
