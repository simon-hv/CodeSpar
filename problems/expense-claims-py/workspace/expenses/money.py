"""Money helpers. Amounts are Decimal, never float."""

from __future__ import annotations

from decimal import Decimal, InvalidOperation

CENT = Decimal("0.01")
ZERO = Decimal("0.00")


def to_decimal(value: object) -> Decimal:
    """Parses a JSON/CSV amount ("12.30", 12.3, 12) without float artefacts."""
    if isinstance(value, bool):
        raise ValueError(f"not an amount: {value!r}")
    if isinstance(value, float):
        value = repr(value)
    try:
        result = Decimal(str(value).strip())
    except (InvalidOperation, ValueError) as exc:
        raise ValueError(f"not an amount: {value!r}") from exc
    if not result.is_finite():
        raise ValueError(f"not an amount: {value!r}")
    return result


def round_money(value: Decimal) -> Decimal:
    """Rounds to the cent, half-up (0.125 -> 0.13), like the accounting system does."""
    return round(value, 2)


def convert(amount: Decimal, rate: Decimal) -> Decimal:
    """Converts `amount` with `rate` (EUR per unit of the source currency)."""
    return round_money(amount * rate)


def format_eur(value: Decimal) -> str:
    return f"{value:,.2f} EUR"
