"""python -m expenses [claims.json] [fx_rates.json]

Processes a month-end batch and prints one report per employee.
"""

from __future__ import annotations

import asyncio
import json
import sys
from pathlib import Path

from expenses.models import Employee, Report
from expenses.money import format_eur, to_decimal
from expenses.rates import StaticFxProvider
from expenses.report import process_batch

DATA = Path(__file__).resolve().parent.parent / "data"


def load_claims(path: Path) -> list[tuple[Employee, list[dict]]]:
    payload = json.loads(path.read_text())
    employees = {
        e["id"]: Employee(
            id=e["id"],
            name=e["name"],
            department=e["department"],
            mileage_ytd_km=to_decimal(e.get("mileage_ytd_km", 0)),
        )
        for e in payload["employees"]
    }
    rows_by_employee: dict[str, list[dict]] = {emp_id: [] for emp_id in employees}
    for row in payload["expenses"]:
        rows_by_employee.setdefault(row.get("employee_id", ""), []).append(row)
    return [(employees[emp_id], rows) for emp_id, rows in rows_by_employee.items() if emp_id in employees]


def render(employee: Employee, report: Report) -> str:
    out = [f"== {employee.name} ({employee.department})"]
    for line in report.lines:
        day = line.date.isoformat() if line.date else "????-??-??"
        reasons = f"  [{'; '.join(line.reasons)}]" if line.reasons else ""
        out.append(
            f"  {day}  {line.expense_id:<8} {line.category:<9} "
            f"{format_eur(line.claimed_eur):>14} -> {format_eur(line.approved_eur):>14}  "
            f"{line.status}{reasons}"
        )
    out.append(f"  total approved: {format_eur(report.total_approved)}")
    return "\n".join(out)


def main(argv: list[str]) -> int:
    claims_path = Path(argv[1]) if len(argv) > 1 else DATA / "claims.json"
    rates_path = Path(argv[2]) if len(argv) > 2 else DATA / "fx_rates.json"
    claims = load_claims(claims_path)
    provider = StaticFxProvider.from_file(rates_path)
    reports = asyncio.run(process_batch(claims, provider))
    for (employee, _), report in zip(claims, reports, strict=True):
        print(render(employee, report))
        print()
    print(f"FX API calls: {len(provider.calls)}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
