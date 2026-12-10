"""Travel & expense policy (see README, "Policy")."""

from __future__ import annotations

from decimal import Decimal

from expenses.models import APPROVED, CAPPED, REJECTED, Expense, ReportLine

RECEIPT_THRESHOLD = Decimal("25.00")
MEAL_DAILY_CAP = Decimal("60.00")
NON_REIMBURSABLE = frozenset({"alcohol"})


def apply_policy(items: list[tuple[Expense, Decimal]]) -> list[ReportLine]:
    """Evaluates converted expenses (expense, amount in EUR), in (date, id) order."""
    lines: list[ReportLine] = []
    for expense, amount_eur in sorted(items, key=lambda item: (item[0].date, item[0].id)):
        line = ReportLine(
            expense_id=expense.id,
            date=expense.date,
            category=expense.category,
            claimed_eur=amount_eur,
            approved_eur=amount_eur,
            status=APPROVED,
        )
        lines.append(line)

        if expense.category in NON_REIMBURSABLE:
            _reject(line, f"{expense.category} is not reimbursable")
            continue

        if amount_eur > RECEIPT_THRESHOLD and not expense.has_receipt:
            _reject(line, f"receipt required above {RECEIPT_THRESHOLD} EUR")
            continue

        if expense.category == "meals":
            allowed = min(amount_eur, MEAL_DAILY_CAP)
            if allowed < amount_eur:
                line.approved_eur = allowed
                line.status = CAPPED
                line.reasons.append(f"daily meal allowance is {MEAL_DAILY_CAP} EUR")

    return lines


def _reject(line: ReportLine, reason: str) -> None:
    line.approved_eur = Decimal("0.00")
    line.status = REJECTED
    line.reasons.append(reason)
