from datetime import date, datetime
from decimal import Decimal

import pytest

from expense_policy import ClaimLine, FxRateTable, Policy


@pytest.fixture
def rates() -> FxRateTable:
    # Round numbers keep hand calculations easy. 2025-03-01/02 is a weekend.
    return FxRateTable(
        {
            date(2025, 2, 28): {"USD": "1.0500", "GBP": "0.8400", "SEK": "11.2000"},
            date(2025, 3, 3): {"USD": "1.1000", "GBP": "0.8500", "SEK": "11.0000"},
            date(2025, 3, 4): {"USD": "1.2000", "GBP": "0.8000", "SEK": "10.0000"},
        }
    )


@pytest.fixture
def policy() -> Policy:
    return Policy(
        company_id="test-co",
        currency="EUR",
        covered_categories=frozenset({"meals", "lodging", "transport"}),
        daily_caps={"meals": Decimal("60.00"), "lodging": Decimal("150.00")},
    )


def make_line(
    line_id: str,
    amount: str,
    currency: str = "EUR",
    category: str = "meals",
    employee_id: str = "emp-1",
    spent_at: str = "2025-03-03T12:30:00+02:00",
) -> ClaimLine:
    return ClaimLine(
        line_id=line_id,
        employee_id=employee_id,
        category=category,
        amount=Decimal(amount),
        currency=currency,
        spent_at=datetime.fromisoformat(spent_at),
    )
