import json
from datetime import date, datetime
from decimal import Decimal

import pytest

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
            date(2025, 2, 28): {"USD": "1.0500", "GBP": "0.8400", "SEK": "11.2000"},
            date(2025, 3, 3): {"USD": "1.1000", "GBP": "0.8500", "SEK": "11.0000", "CHF": "0.9500"},
            date(2025, 3, 4): {"USD": "1.2000", "GBP": "0.8000", "SEK": "10.0000"},
        }
    )


def _line(line_id, amount, currency="EUR", category="meals", employee_id="emp-1",
          spent_at="2025-03-03T12:30:00+01:00"):
    return ClaimLine(
        line_id=line_id,
        employee_id=employee_id,
        category=category,
        amount=Decimal(amount),
        currency=currency,
        spent_at=datetime.fromisoformat(spent_at),
    )


def _policy(currency="EUR") -> Policy:
    return Policy(
        company_id="fx-co",
        currency=currency,
        covered_categories=frozenset({"meals", "lodging", "transport"}),
        daily_caps={"meals": Decimal("60.00")},
    )


@pytest.mark.parametrize(
    "amount, ccy, expected",
    [
        ("110.00", "USD", "100.00"),
        ("85.00", "GBP", "100.00"),
        ("1100.00", "SEK", "100.00"),
        ("95.00", "CHF", "100.00"),
    ],
)
def test_foreign_to_eur_divides_by_rate(amount, ccy, expected):
    rates = _table()
    assert rates.convert(Decimal(amount), ccy, "EUR", date(2025, 3, 3)) == Decimal(expected)


@pytest.mark.parametrize(
    "ccy, expected",
    [("USD", "110.00"), ("GBP", "85.00"), ("SEK", "1100.00"), ("CHF", "95.00")],
)
def test_eur_to_foreign_multiplies_by_rate(ccy, expected):
    rates = _table()
    assert rates.convert(Decimal("100.00"), "EUR", ccy, date(2025, 3, 3)) == Decimal(expected)


def test_cross_conversions_in_both_directions():
    rates = _table()
    on = date(2025, 3, 3)
    assert rates.convert(Decimal("110.00"), "USD", "GBP", on) == Decimal("85.00")
    assert rates.convert(Decimal("85.00"), "GBP", "USD", on) == Decimal("110.00")
    assert rates.convert(Decimal("85.00"), "GBP", "SEK", on) == Decimal("1100.00")
    assert rates.convert(Decimal("1100.00"), "SEK", "GBP", on) == Decimal("85.00")


def test_conversion_uses_weekend_fallback_rate():
    rates = _table()
    assert rates.convert(Decimal("105.00"), "USD", "EUR", date(2025, 3, 1)) == Decimal("100.00")
    assert rates.convert(Decimal("1120.00"), "SEK", "EUR", date(2025, 3, 2)) == Decimal("100.00")


def test_converted_amount_rounds_half_up():
    rates = _table()
    # 0.02 GBP / 0.80 = 0.025 EUR -> 0.03 half-up
    assert rates.convert(Decimal("0.02"), "GBP", "EUR", date(2025, 3, 4)) == Decimal("0.03")
    assert rates.convert(Decimal("10.00"), "USD", "EUR", date(2025, 3, 3)) == Decimal("9.09")


def test_engine_sek_line_is_not_under_converted():
    # 660 SEK at 11.00 = 60.00 EUR, exactly the meals cap.
    [result] = evaluate_claims([_line("L1", "660.00", currency="SEK")], _policy(), _table())
    assert result.claimed == Decimal("60.00")
    assert result.reimbursable == Decimal("60.00")
    assert result.rejected == Decimal("0.00")
    assert result.reasons == ()


def test_engine_usd_line_under_cap_not_capped():
    # 60.50 USD at 1.10 = 55.00 EUR: under the cap.
    [result] = evaluate_claims([_line("L1", "60.50", currency="USD")], _policy(), _table())
    assert result.claimed == Decimal("55.00")
    assert result.reimbursable == Decimal("55.00")
    assert result.reasons == ()


def test_engine_converts_into_non_eur_company_currency():
    results = evaluate_claims(
        [
            _line("L1", "110.00", currency="USD", category="transport"),
            _line("L2", "100.00", currency="EUR", category="transport"),
            _line("L3", "85.00", currency="GBP", category="transport"),
        ],
        _policy("GBP"),
        _table(),
    )
    assert [r.claimed for r in results] == [Decimal("85.00"), Decimal("85.00"), Decimal("85.00")]


@pytest.mark.parametrize(
    "amount, ccy, on",
    [
        ("104.79", "USD", date(2025, 3, 3)),
        ("1115.25", "SEK", date(2025, 3, 3)),
        ("1120.75", "SEK", date(2025, 3, 1)),
        ("95.52", "CHF", date(2025, 3, 6)),
        ("417.25", "PLN", date(2025, 3, 7)),
        ("84.01", "GBP", date(2025, 3, 8)),
    ],
)
def test_bundled_rates_convert_into_eur(amount, ccy, on):
    assert load_rates().convert(Decimal(amount), ccy, "EUR", on) == Decimal("100.00")


def test_bundled_cross_conversion_into_gbp_policy():
    policy = load_policy("brightwell-uk")
    line = _line("L1", "104.79", currency="USD", category="transport",
                 spent_at="2025-03-03T12:00:00+00:00")
    [result] = evaluate_claims([line], policy, load_rates())
    assert result.claimed == Decimal("82.69")
    assert result.reimbursable == Decimal("82.69")


def test_cli_json_reports_converted_amount(tmp_path, capsys):
    from expense_policy.__main__ import main

    claims = tmp_path / "claims.json"
    claims.write_text(
        json.dumps(
            {
                "claims": [
                    {
                        "line_id": "X-1",
                        "employee_id": "emp-x",
                        "category": "transport",
                        "amount": "104.79",
                        "currency": "USD",
                        "spent_at": "2025-03-03T12:00:00+01:00",
                    }
                ]
            }
        ),
        encoding="utf-8",
    )
    code = main(["evaluate", str(claims), "--company", "acme-eu", "--json"])
    assert code in (0, None)
    payload = json.loads(capsys.readouterr().out)
    [line] = payload["lines"]
    assert Decimal(line["claimed"]) == Decimal("100.00")
    assert Decimal(line["reimbursable"]) == Decimal("100.00")
