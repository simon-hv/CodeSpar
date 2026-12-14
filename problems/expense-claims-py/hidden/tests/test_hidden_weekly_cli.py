import json
from decimal import Decimal

from expense_policy.__main__ import main


def _write_claims(tmp_path):
    days = [("MON", "03", "55.00"), ("TUE", "04", "55.00"), ("WED", "05", "55.00"), ("THU", "06", "40.00")]
    claims = [
        {
            "line_id": line_id,
            "employee_id": "emp-cli",
            "category": "meals",
            "amount": amount,
            "currency": "EUR",
            "spent_at": f"2025-03-{day}T12:00:00+01:00",
        }
        for line_id, day, amount in days
    ]
    path = tmp_path / "claims.json"
    path.write_text(json.dumps({"claims": claims}), encoding="utf-8")
    return path


def test_cli_json_shows_weekly_reason(tmp_path, capsys):
    path = _write_claims(tmp_path)
    code = main(["evaluate", str(path), "--company", "acme-eu", "--json"])
    assert code in (0, None)
    payload = json.loads(capsys.readouterr().out)
    lines = {line["line_id"]: line for line in payload["lines"]}
    assert [Decimal(lines[k]["reimbursable"]) for k in ("MON", "TUE", "WED", "THU")] == [
        Decimal("55.00"), Decimal("55.00"), Decimal("40.00"), Decimal("0.00"),
    ]
    assert list(lines["WED"]["reasons"]) == ["weekly_cap_exceeded"]
    assert list(lines["THU"]["reasons"]) == ["weekly_cap_exceeded"]
    assert list(lines["MON"]["reasons"]) == []
    assert Decimal(payload["totals"]["reimbursable"]) == Decimal("150.00")
    assert Decimal(payload["totals"]["rejected"]) == Decimal("55.00")


def test_cli_table_shows_weekly_reason(tmp_path, capsys):
    path = _write_claims(tmp_path)
    code = main(["evaluate", str(path), "--company", "acme-eu"])
    assert code in (0, None)
    out = capsys.readouterr().out
    assert "weekly_cap_exceeded" in out
    wed_rows = [row for row in out.splitlines() if row.startswith("WED")]
    assert wed_rows and "weekly_cap_exceeded" in wed_rows[0]


def test_cli_policy_without_weekly_caps_has_no_weekly_reason(tmp_path, capsys):
    path = _write_claims(tmp_path)
    code = main(["evaluate", str(path), "--company", "nordlys-fi", "--json"])
    assert code in (0, None)
    payload = json.loads(capsys.readouterr().out)
    assert all("weekly_cap_exceeded" not in line["reasons"] for line in payload["lines"])
    assert Decimal(payload["totals"]["reimbursable"]) == Decimal("205.00")
