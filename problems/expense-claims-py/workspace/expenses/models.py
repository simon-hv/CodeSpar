from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date
from decimal import Decimal

# Categories accepted on a claim line.
CATEGORIES = frozenset({"meals", "travel", "lodging", "supplies", "software", "alcohol"})

APPROVED = "approved"
CAPPED = "capped"
REJECTED = "rejected"


@dataclass(frozen=True)
class Employee:
    id: str
    name: str
    department: str
    # Car kilometres already reimbursed this calendar year (from payroll).
    mileage_ytd_km: Decimal = Decimal("0")


@dataclass(frozen=True)
class Expense:
    id: str
    employee_id: str
    date: date
    category: str
    amount: Decimal
    currency: str
    merchant: str
    has_receipt: bool = False
    description: str = ""


@dataclass
class ReportLine:
    expense_id: str
    date: date | None
    category: str
    # Amount claimed, converted to EUR (0 when the line could not be read).
    claimed_eur: Decimal
    # Amount we will reimburse, in EUR.
    approved_eur: Decimal
    status: str
    reasons: list[str] = field(default_factory=list)


@dataclass
class Report:
    employee_id: str
    lines: list[ReportLine]

    @property
    def total_claimed(self) -> Decimal:
        return sum((line.claimed_eur for line in self.lines), Decimal("0"))

    @property
    def total_approved(self) -> Decimal:
        return sum((line.approved_eur for line in self.lines), Decimal("0"))

    def line(self, expense_id: str) -> ReportLine:
        for line in self.lines:
            if line.expense_id == expense_id:
                return line
        raise KeyError(expense_id)
