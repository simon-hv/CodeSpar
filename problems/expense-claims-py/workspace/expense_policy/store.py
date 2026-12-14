"""JSON fixture adapter. Production reads these from the policy service; here they ship as files."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from expense_policy.fx import FxRateTable
from expense_policy.models import ClaimLine, Policy

DATA_DIR = Path(__file__).resolve().parent / "data"
DEFAULT_POLICIES = DATA_DIR / "policies.json"
DEFAULT_RATES = DATA_DIR / "fx_rates.json"


def _read_json(path: str | Path) -> Any:
    with open(path, encoding="utf-8") as fh:
        return json.load(fh)


def load_policy(company_id: str, path: str | None = None) -> Policy:
    data = _read_json(path or DEFAULT_POLICIES)
    for entry in data.get("policies", []):
        if entry.get("company_id") == company_id:
            return Policy.from_dict(entry)
    raise KeyError(f"unknown company: {company_id}")


def load_rates(path: str | None = None) -> FxRateTable:
    return FxRateTable.from_dict(_read_json(path or DEFAULT_RATES))


def load_claims(path: str) -> list[ClaimLine]:
    data = _read_json(path)
    items = data["claims"] if isinstance(data, dict) else data
    return [ClaimLine.from_dict(item) for item in items]
