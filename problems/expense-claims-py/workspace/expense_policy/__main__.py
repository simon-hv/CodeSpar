"""CLI for finance reviewers.

    python -m expense_policy evaluate <claims.json> --company <id> [--rates <path>] [--json]
"""

from __future__ import annotations

import argparse
import json
import sys
from decimal import Decimal

from expense_policy.engine import evaluate_claims
from expense_policy.fx import FxRateMissing
from expense_policy.models import ClaimLine, LineResult, Policy
from expense_policy.store import load_claims, load_policy, load_rates


def _totals(results: list[LineResult]) -> dict[str, Decimal]:
    return {
        "claimed": sum((r.claimed for r in results), Decimal("0.00")),
        "reimbursable": sum((r.reimbursable for r in results), Decimal("0.00")),
        "rejected": sum((r.rejected for r in results), Decimal("0.00")),
    }


def _print_table(lines: list[ClaimLine], results: list[LineResult], policy: Policy) -> None:
    ccy = policy.currency
    header = (
        f"{'LINE':<8} {'EMPLOYEE':<11} {'CATEGORY':<14} {'SPENT AT':<17} "
        f"{'ORIGINAL':>14} {'CLAIMED ' + ccy:>13} {'REIMB ' + ccy:>11} "
        f"{'REJECTED ' + ccy:>14}  REASONS"
    )
    print(f"Company {policy.company_id} ({ccy})")
    print(header)
    print("-" * len(header))
    for line, result in zip(lines, results):
        original = f"{line.amount:.2f} {line.currency}"
        spent = line.spent_at.strftime("%Y-%m-%d %H:%M")
        print(
            f"{line.line_id:<8} {line.employee_id:<11} {line.category:<14} {spent:<17} "
            f"{original:>14} {result.claimed:>13} {result.reimbursable:>11} "
            f"{result.rejected:>14}  {', '.join(result.reasons) or '-'}"
        )
    totals = _totals(results)
    print("-" * len(header))
    print(
        f"{'TOTAL':<8} {'':<11} {'':<14} {'':<17} {'':>14} "
        f"{totals['claimed']:>13} {totals['reimbursable']:>11} {totals['rejected']:>14}"
    )


def _print_json(results: list[LineResult], policy: Policy) -> None:
    payload = {
        "company_id": policy.company_id,
        "currency": policy.currency,
        "lines": [r.to_dict() for r in results],
        "totals": {k: str(v) for k, v in _totals(results).items()},
    }
    print(json.dumps(payload, indent=2))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m expense_policy")
    sub = parser.add_subparsers(dest="command", required=True)
    evaluate = sub.add_parser("evaluate", help="evaluate a batch of claim lines")
    evaluate.add_argument("claims", help="path to a claims JSON file")
    evaluate.add_argument("--company", required=True, help="company id from policies.json")
    evaluate.add_argument("--rates", default=None, help="path to an FX rates JSON file")
    evaluate.add_argument("--json", action="store_true", help="print JSON instead of a table")
    args = parser.parse_args(argv)

    try:
        policy = load_policy(args.company)
        rates = load_rates(args.rates)
        lines = load_claims(args.claims)
        results = evaluate_claims(lines, policy, rates)
    except KeyError as exc:
        print(f"error: {exc.args[0]}", file=sys.stderr)
        return 2
    except FxRateMissing as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2

    if args.json:
        _print_json(results, policy)
    else:
        _print_table(lines, results, policy)
    return 0


if __name__ == "__main__":
    sys.exit(main())
