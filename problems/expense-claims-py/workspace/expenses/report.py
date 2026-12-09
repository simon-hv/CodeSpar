"""Claim processing pipeline: parse -> convert to EUR -> policy -> report."""

from __future__ import annotations

import asyncio
from collections.abc import Mapping, Sequence
from decimal import Decimal
from typing import Any

from expenses.models import REJECTED, Employee, Expense, Report, ReportLine
from expenses.money import convert
from expenses.parsing import ParseError, parse_date, parse_expense
from expenses.policy import apply_policy
from expenses.rates import FxError, FxProvider, RateCache

Row = Mapping[str, Any]


def _rejected_row(row: Row, reason: str) -> ReportLine:
    try:
        day = parse_date(row.get("date"))
    except ParseError:
        day = None
    return ReportLine(
        expense_id=str(row.get("id") or "?"),
        date=day,
        category=str(row.get("category") or "?"),
        claimed_eur=Decimal("0.00"),
        approved_eur=Decimal("0.00"),
        status=REJECTED,
        reasons=[reason],
    )


async def process_claim(
    employee: Employee,
    rows: Sequence[Row],
    provider: FxProvider,
    *,
    cache: RateCache | None = None,
) -> Report:
    """Processes one employee's claim. Bad rows become rejected lines, never exceptions."""
    cache = cache or RateCache(provider)
    expenses: list[Expense] = []
    lines: list[ReportLine] = []

    for row in rows:
        try:
            expense = parse_expense(row)
        except ParseError as exc:
            lines.append(_rejected_row(row, str(exc)))
            continue
        if expense.employee_id != employee.id:
            lines.append(_rejected_row(row, "expense belongs to another employee"))
            continue
        expenses.append(expense)

    async def to_eur(expense: Expense) -> Decimal | FxError:
        try:
            rate = await cache.get_rate(expense.currency, expense.date)
        except FxError as exc:
            return exc
        return convert(expense.amount, rate)

    converted = await asyncio.gather(*(to_eur(e) for e in expenses))

    priced: list[tuple[Expense, Decimal]] = []
    for expense, result in zip(expenses, converted, strict=True):
        if isinstance(result, FxError):
            lines.append(_rejected_row({"id": expense.id, "date": expense.date.isoformat(),
                                        "category": expense.category}, str(result)))
        else:
            priced.append((expense, result))

    lines.extend(apply_policy(priced))
    lines.sort(key=lambda line: (line.date is None, line.date, line.expense_id))
    return Report(employee_id=employee.id, lines=lines)


async def process_batch(
    claims: Sequence[tuple[Employee, Sequence[Row]]],
    provider: FxProvider,
) -> list[Report]:
    """Month-end close: all claims processed concurrently, sharing one rate cache."""
    cache = RateCache(provider)
    return list(
        await asyncio.gather(
            *(process_claim(employee, rows, provider, cache=cache) for employee, rows in claims)
        )
    )
