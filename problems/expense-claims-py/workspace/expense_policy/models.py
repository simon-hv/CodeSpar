"""Domain models for claim evaluation: claim lines, policies, results and money helpers."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from typing import Any

CENT = Decimal("0.01")
ZERO = Decimal("0.00")

REASON_CATEGORY_NOT_COVERED = "category_not_covered"
REASON_DAILY_CAP_EXCEEDED = "daily_cap_exceeded"


def parse_amount(value: Any) -> Decimal:
    """Parse an amount from JSON. Floats are refused so binary noise never reaches money maths."""
    if isinstance(value, (bool, float)):
        raise ValueError(f"amounts must be strings or integers, got {value!r}")
    try:
        return Decimal(str(value))
    except InvalidOperation as exc:
        raise ValueError(f"invalid amount: {value!r}") from exc


def to_money(value: Decimal | int | str) -> Decimal:
    """Quantize to cents, rounding half-up as finance expects (2.675 -> 2.68)."""
    return Decimal(value).quantize(CENT, rounding=ROUND_HALF_UP)


def _parse_caps(raw: dict[str, Any] | None) -> dict[str, Decimal]:
    caps: dict[str, Decimal] = {}
    for category, value in (raw or {}).items():
        amount = to_money(parse_amount(value))
        if amount < 0:
            raise ValueError(f"cap for {category!r} must not be negative")
        caps[category] = amount
    return caps


@dataclass(frozen=True)
class ClaimLine:
    line_id: str
    employee_id: str
    category: str
    amount: Decimal
    currency: str
    # Receipt timestamp, carrying the employee's local UTC offset.
    spent_at: datetime

    def __post_init__(self) -> None:
        if self.spent_at.tzinfo is None or self.spent_at.utcoffset() is None:
            raise ValueError(f"line {self.line_id}: spent_at must be timezone-aware")
        if self.amount < 0:
            raise ValueError(f"line {self.line_id}: amount must not be negative")
        if len(self.currency) != 3 or not self.currency.isupper():
            raise ValueError(f"line {self.line_id}: invalid currency {self.currency!r}")

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> ClaimLine:
        return cls(
            line_id=str(data["line_id"]),
            employee_id=str(data["employee_id"]),
            category=str(data["category"]),
            amount=parse_amount(data["amount"]),
            currency=str(data["currency"]).upper(),
            spent_at=datetime.fromisoformat(data["spent_at"]),
        )


@dataclass(frozen=True)
class Policy:
    company_id: str
    currency: str
    covered_categories: frozenset[str]
    daily_caps: dict[str, Decimal]

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> Policy:
        return cls(
            company_id=str(data["company_id"]),
            currency=str(data["currency"]).upper(),
            covered_categories=frozenset(data.get("covered_categories", [])),
            daily_caps=_parse_caps(data.get("daily_caps")),
        )


@dataclass(frozen=True)
class LineResult:
    """Outcome for one claim line. All amounts are in company currency, 2 dp."""

    line_id: str
    claimed: Decimal
    reimbursable: Decimal
    rejected: Decimal
    reasons: tuple[str, ...] = ()

    def to_dict(self) -> dict[str, Any]:
        return {
            "line_id": self.line_id,
            "claimed": str(self.claimed),
            "reimbursable": str(self.reimbursable),
            "rejected": str(self.rejected),
            "reasons": list(self.reasons),
        }
