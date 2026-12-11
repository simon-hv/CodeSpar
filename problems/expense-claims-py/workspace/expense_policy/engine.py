"""Evaluates a batch of claim lines against a company expense policy."""

from __future__ import annotations

from collections import defaultdict
from datetime import date, timezone
from decimal import Decimal

from expense_policy.fx import FxRateTable
from expense_policy.models import (
    REASON_CATEGORY_NOT_COVERED,
    REASON_DAILY_CAP_EXCEEDED,
    ZERO,
    ClaimLine,
    LineResult,
    Policy,
    to_money,
)

DayKey = tuple[str, str, date]


def _expense_day(line: ClaimLine) -> date:
    return line.spent_at.astimezone(timezone.utc).date()


def _apply_cap(amount: Decimal, cap: Decimal, used: Decimal) -> tuple[Decimal, bool]:
    """Return (allowed amount, whether the cap reduced it)."""
    remaining = max(cap - used, ZERO)
    if amount > remaining:
        return remaining, True
    return amount, False


def evaluate_claims(
    lines: list[ClaimLine], policy: Policy, rates: FxRateTable
) -> list[LineResult]:
    """Evaluate every line; results come back in the same order as `lines`.

    Caps are allocated chronologically (spent_at, then line_id) so the earliest
    receipts of a day consume the allowance first.
    """
    results: list[LineResult | None] = [None] * len(lines)
    daily_used: dict[DayKey, Decimal] = defaultdict(lambda: ZERO)

    order = sorted(range(len(lines)), key=lambda i: (lines[i].spent_at, lines[i].line_id))
    for index in order:
        line = lines[index]
        day = _expense_day(line)
        claimed = rates.convert(line.amount, line.currency, policy.currency, day)
        reasons: list[str] = []

        if line.category not in policy.covered_categories:
            reimbursable = ZERO
            reasons.append(REASON_CATEGORY_NOT_COVERED)
        else:
            reimbursable = claimed
            day_key = (line.employee_id, line.category, day)

            daily_cap = policy.daily_caps.get(line.category)
            if daily_cap is not None:
                reimbursable, reduced = _apply_cap(reimbursable, daily_cap, daily_used[day_key])
                if reduced:
                    reasons.append(REASON_DAILY_CAP_EXCEEDED)

            daily_used[day_key] += reimbursable

        reimbursable = to_money(reimbursable)
        results[index] = LineResult(
            line_id=line.line_id,
            claimed=claimed,
            reimbursable=reimbursable,
            rejected=to_money(claimed - reimbursable),
            reasons=tuple(reasons),
        )

    return [result for result in results if result is not None]
