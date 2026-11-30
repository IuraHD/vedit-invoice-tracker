from datetime import date, timedelta
from decimal import Decimal, InvalidOperation

DEMO_DATE = date(2026, 10, 30)
TARGET_DAYS = 2
BASELINE_DAYS = 6
INTAKE_THRESHOLD = 1_000_000
DIRECTOR_THRESHOLD = 5_000_000
MAX_AMOUNT_PENCE = 999_999_999_999

AWAITING = "Awaiting approval"
QUERIED = "Queried"
APPROVED = "Approved"
REJECTED = "Rejected"
OPEN_STATUSES = (AWAITING, QUERIED)
STATUSES = (AWAITING, QUERIED, APPROVED, REJECTED)
SITES = ("Head Office", "Warehouse")
CATEGORIES = ("Operations", "Facilities", "IT")

USERS = {
    "priya": {"id": "priya", "name": "Priya Chandra", "role": "ap"},
    "ben": {"id": "ben", "name": "Ben Osei", "role": "ap"},
    "tom": {"id": "tom", "name": "Tom Adeyemi", "role": "approver"},
    "claire": {"id": "claire", "name": "Claire Dunmore", "role": "approver"},
    "liam": {"id": "liam", "name": "Liam Foster", "role": "approver"},
    "sarah": {"id": "sarah", "name": "Sarah Whitfield", "role": "approver"},
    "grace": {"id": "grace", "name": "Grace Okafor", "role": "viewer"},
}
APPROVERS_BY_NAME = {user["name"]: user["id"] for user in USERS.values() if user["role"] == "approver"}


def approval_route(site: str, category: str, amount_pence: int) -> list[str]:
    if site == "Warehouse":
        route = ["liam", "tom"]
    else:
        route = ["claire" if category == "IT" else "tom"]
    if amount_pence > DIRECTOR_THRESHOLD:
        route.append("sarah")
    return route


def parse_pence(value: str) -> int:
    try:
        amount = Decimal(value.strip())
        if not amount.is_finite() or not (0 < amount <= Decimal(MAX_AMOUNT_PENCE) / 100):
            raise ValueError
        rounded = amount.quantize(Decimal("0.01"))
        if amount != rounded:
            raise ValueError
        return int(rounded * 100)
    except (InvalidOperation, ValueError, OverflowError) as exc:
        raise ValueError("Enter a positive GBP amount with up to two decimal places.") from exc


def parse_date(value: str) -> date:
    result = date.fromisoformat(value)
    if value != result.isoformat():
        raise ValueError("Use a date in YYYY-MM-DD format.")
    return result


def working_days(start: str | None, end: str | None) -> int | None:
    if start is None or end is None:
        return None
    start_date, end_date = date.fromisoformat(start), date.fromisoformat(end)
    weeks, remaining = divmod(max((end_date - start_date).days, 0), 7)
    return weeks * 5 + sum((start_date + timedelta(days=day)).weekday() < 5 for day in range(1, remaining + 1))
