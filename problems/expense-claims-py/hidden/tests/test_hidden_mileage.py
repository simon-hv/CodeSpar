import asyncio
from decimal import Decimal

import pytest

from expenses.models import Employee
from expenses.rates import StaticFxProvider
from expenses.report import process_claim


def trip(id, km, vehicle, day="2024-03-04"):
    return {"id": id, "employee_id": "E1", "date": day, "category": "mileage",
            "distance_km": km, "vehicle": vehicle}


def claim(rows, ytd="0"):
    provider = StaticFxProvider({}, latency=0)
    employee = Employee(id="E1", name="Ana", department="Sales", mileage_ytd_km=Decimal(ytd))
    report = asyncio.run(process_claim(employee, rows, provider))
    assert provider.calls == []
    return report


@pytest.mark.parametrize(
    ("km", "vehicle", "expected"),
    [
        (12.5, "bicycle", "1.88"),
        (100, "motorbike", "25.00"),
        (200, "car", "90.00"),
        (42.5, "car", "19.13"),
        ("80", "Car", "36.00"),
    ],
)
def test_hidden_flat_rates(km, vehicle, expected):
    line = claim([trip("T1", km, vehicle)]).line("T1")
    assert line.status == "approved"
    assert line.category == "mileage"
    assert line.approved_eur == Decimal(expected)
    assert line.claimed_eur == Decimal(expected)


def test_hidden_car_trip_crossing_the_yearly_threshold_is_split():
    assert claim([trip("T1", 250, "car")], ytd="4900").line("T1").approved_eur == Decimal("90.00")


def test_hidden_car_beyond_threshold_uses_reduced_rate():
    assert claim([trip("T1", 100, "car")], ytd="6000").line("T1").approved_eur == Decimal("30.00")


def test_hidden_car_km_accumulate_in_date_then_id_order():
    report = claim([
        trip("T2", 300, "car", day="2024-03-05"),
        trip("T1", 4800, "car", day="2024-03-02"),
    ])
    assert report.line("T1").approved_eur == Decimal("2160.00")
    assert report.line("T2").approved_eur == Decimal("120.00")
    assert report.total_approved == Decimal("2280.00")


def test_hidden_only_car_km_count_towards_threshold():
    report = claim(
        [trip("T1", 100, "bicycle", day="2024-03-01"), trip("T2", 20, "car", day="2024-03-02")],
        ytd="4990",
    )
    assert report.line("T1").approved_eur == Decimal("15.00")
    assert report.line("T2").approved_eur == Decimal("7.50")


def test_hidden_invalid_mileage_rows_are_rejected():
    report = claim([
        trip("T1", 10, "truck"),
        trip("T2", 0, "car"),
        {"id": "T3", "employee_id": "E1", "date": "2024-03-04", "category": "mileage", "vehicle": "car"},
        trip("T4", 10, "car"),
    ])
    statuses = {line.expense_id: line.status for line in report.lines}
    assert statuses == {"T1": "rejected", "T2": "rejected", "T3": "rejected", "T4": "approved"}
    assert report.total_approved == Decimal("4.50")


def test_hidden_mileage_mixes_with_other_expenses():
    provider = StaticFxProvider({"USD": {"2024-03-04": "0.9000"}}, latency=0)
    employee = Employee(id="E1", name="Ana", department="Sales")
    rows = [
        trip("T1", 100, "motorbike"),
        {"id": "X1", "employee_id": "E1", "date": "2024-03-04", "category": "travel",
         "amount": "20", "currency": "USD", "receipt": True},
    ]
    report = asyncio.run(process_claim(employee, rows, provider))
    assert report.total_approved == Decimal("43.00")
