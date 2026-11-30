import sqlite3
from datetime import date

from fastapi import HTTPException

from .domain import (
    APPROVED, AWAITING, BASELINE_DAYS, DEMO_DATE, OPEN_STATUSES, QUERIED, REJECTED,
    SITES, TARGET_DAYS, USERS,
)

INVOICE_SELECT = """
    SELECT i.*, route.approver_id AS current_approver_id, file.filename AS original_filename,
           CASE
               WHEN i.status NOT IN ('Awaiting approval', 'Queried') THEN NULL
               WHEN i.source = 'csv' AND :as_of = :snapshot_date
                    AND historical.working_days_waiting_at_30_oct IS NOT NULL
                   THEN historical.working_days_waiting_at_30_oct
               ELSE working_days(i.date_sent_for_approval, :as_of)
           END AS days_waiting
    FROM invoices i
    LEFT JOIN invoice_imports historical ON historical.invoice_id = i.invoice_id
    LEFT JOIN invoice_routes route ON route.invoice_id = i.invoice_id AND route.position = i.current_step
    LEFT JOIN invoice_originals file ON file.invoice_id = i.invoice_id
"""
RECENT_ORDER = "date_received DESC, invoice_id DESC"
WAITING_ORDER = "days_waiting DESC NULLS LAST, date_sent_for_approval ASC NULLS LAST, date_received ASC, invoice_id ASC"


def stage_name(status: str, approver_id: str | None) -> str | None:
    if status in (QUERIED, REJECTED):
        return "Accounts Payable"
    if status == AWAITING and approver_id is not None:
        return USERS[approver_id]["name"]
    return None


def approver_can_act(row: sqlite3.Row, user: dict) -> bool:
    return (
        user["role"] == "approver"
        and row["status"] == AWAITING
        and row["current_approver_id"] == user["id"]
        and row["logged_by"] != user["id"]
    )


def may_attach_original(row: sqlite3.Row, user: dict) -> bool:
    return (
        user["role"] == "ap"
        and row["status"] in OPEN_STATUSES
        and row["source"] == "csv"
        and row["original_filename"] is None
    )


def invoice_summary(row: sqlite3.Row, user: dict) -> dict:
    fields = (
        "invoice_id", "invoice_number", "invoice_date", "supplier", "site", "spend_category",
        "amount_pence", "po_number", "date_received", "date_sent_for_approval", "status", "date_decision",
        "working_days_to_decision", "days_waiting", "reason", "original_filename", "source", "version",
    )
    allowed_actions = []
    if user["role"] == "ap" and row["status"] == QUERIED:
        allowed_actions = ["respond"]
    if approver_can_act(row, user):
        allowed_actions = ["query", "reject"]
        if row["original_filename"] is not None:
            allowed_actions.insert(0, "approve")
    waiting = row["days_waiting"]
    priority = None if waiting is None else "Overdue" if waiting > TARGET_DAYS else "On track"
    return {
        **{field: row[field] for field in fields},
        "current_owner": stage_name(row["status"], row["current_approver_id"]),
        "current_owner_id": row["current_approver_id"] if row["status"] == AWAITING else None,
        "priority": priority,
        "allowed_actions": allowed_actions,
        "can_attach_original": may_attach_original(row, user),
    }


def get_invoice(connection: sqlite3.Connection, invoice_id: str, as_of: date) -> sqlite3.Row:
    row = connection.execute(
        INVOICE_SELECT + " WHERE i.invoice_id = :invoice_id",
        {"invoice_id": invoice_id, "as_of": as_of.isoformat(), "snapshot_date": DEMO_DATE.isoformat()},
    ).fetchone()
    if row is None:
        raise HTTPException(404, "Invoice not found.")
    return row


def invoice_detail(connection: sqlite3.Connection, row: sqlite3.Row, user: dict) -> dict:
    invoice_id = row["invoice_id"]
    route = [
        {**dict(item), "approver": USERS[item["approver_id"]]["name"]}
        for item in connection.execute(
            "SELECT position, approver_id, state, decision_at FROM invoice_routes WHERE invoice_id = ? ORDER BY position",
            (invoice_id,),
        )
    ]
    audit = []
    for event in connection.execute("SELECT * FROM audit_events WHERE invoice_id = ? ORDER BY id", (invoice_id,)):
        actor = USERS.get(event["actor_id"])
        audit.append({**dict(event), "actor": actor["name"] if actor else None})
    return {**invoice_summary(row, user), "current_step": row["current_step"], "route": route, "audit": audit}


VIEW_PREDICATES = {
    "approved_this_month": "status = 'Approved' AND date_decision BETWEEN :month_start AND :as_of",
    "approval_time": (
        "status = 'Approved' AND date_decision BETWEEN :month_start AND :as_of "
        "AND working_days_to_decision IS NOT NULL"
    ),
    "under_query": "status = 'Queried'",
    "overdue": "days_waiting > :target",
}


def date_parameters(as_of: date) -> dict:
    return {
        "as_of": as_of.isoformat(),
        "snapshot_date": DEMO_DATE.isoformat(),
        "month_start": as_of.replace(day=1).isoformat(),
        "target": TARGET_DAYS,
    }


def list_invoices(
    connection: sqlite3.Connection, as_of: date, user: dict, *, search: str | None = None,
    filters: dict | None = None, view: str | None = None, my_queue: bool = False,
) -> list[dict]:
    parameters = date_parameters(as_of)
    predicates = []
    if view or my_queue:
        predicates.append("date_received <= :as_of")
    if view:
        predicates.append(VIEW_PREDICATES[view])
    if my_queue:
        predicates.append("status = 'Awaiting approval' AND current_approver_id = :actor AND logged_by IS NOT :actor")
        parameters["actor"] = user["id"]
    if search and search.strip():
        predicates.append(
            "(instr(lower(supplier), lower(:search)) > 0 OR instr(lower(invoice_number), lower(:search)) > 0 "
            "OR instr(lower(invoice_id), lower(:search)) > 0)"
        )
        parameters["search"] = search.strip()
    for name, operator, value in (
        ("supplier", "supplier =", (filters or {}).get("supplier")),
        ("site", "site =", (filters or {}).get("site")),
        ("status", "status =", (filters or {}).get("status")),
        ("category", "spend_category =", (filters or {}).get("spend_category")),
        ("received_from", "date_received >=", (filters or {}).get("received_from")),
        ("received_to", "date_received <=", (filters or {}).get("received_to")),
    ):
        if value is not None:
            predicates.append(f"{operator} :{name}")
            parameters[name] = value.isoformat() if isinstance(value, date) else value
    order = WAITING_ORDER if view == "overdue" or my_queue else RECENT_ORDER
    where_clause = " WHERE " + " AND ".join(predicates) if predicates else ""
    rows = connection.execute(f"SELECT * FROM ({INVOICE_SELECT}){where_clause} ORDER BY {order}", parameters)
    return [invoice_summary(row, user) for row in rows]


def dashboard(connection: sqlite3.Connection, as_of: date, user: dict) -> dict:
    parameters = date_parameters(as_of)
    month_approvals = VIEW_PREDICATES["approved_this_month"]
    metrics = connection.execute(
        f"""WITH snapshot AS ({INVOICE_SELECT})
            SELECT count(*) FILTER (WHERE {month_approvals}) AS approved_this_month,
                   count(*) FILTER (WHERE status = 'Queried') AS under_query,
                   count(*) FILTER (WHERE days_waiting > :target) AS overdue,
                   round(avg(working_days_to_decision) FILTER (WHERE {month_approvals}), 1) AS average_approval_days,
                   avg(working_days_to_decision) FILTER (WHERE {month_approvals}) <= :target AS on_target
            FROM snapshot WHERE date_received <= :as_of""",
        parameters,
    ).fetchone()

    averages_by_site = dict(connection.execute(
        f"SELECT site, round(avg(working_days_to_decision), 1) FROM invoices WHERE {month_approvals} GROUP BY site",
        parameters,
    ).fetchall())
    month_index = as_of.year * 12 + as_of.month - 1
    months = [f"{index // 12:04d}-{index % 12 + 1:02d}" for index in range(max(12, month_index - 2), month_index + 1)]
    averages_by_month = dict(connection.execute(
        """SELECT substr(date_decision, 1, 7), round(avg(working_days_to_decision), 1) FROM invoices
           WHERE status = 'Approved' AND date_decision BETWEEN ? AND ? GROUP BY substr(date_decision, 1, 7)""",
        (months[0] + "-01", as_of.isoformat()),
    ).fetchall())
    recent = connection.execute(
        f"{INVOICE_SELECT} WHERE i.date_received <= :as_of ORDER BY {RECENT_ORDER} LIMIT 5",
        parameters,
    )
    return {
        **dict(metrics), "as_of": as_of.isoformat(),
        "on_target": bool(metrics["on_target"]) if metrics["on_target"] is not None else None,
        "target_days": TARGET_DAYS, "baseline_days": BASELINE_DAYS,
        "trend": [{"month": month, "average_approval_days": averages_by_month.get(month)} for month in months],
        "site_averages": [{"site": site, "average_approval_days": averages_by_site.get(site)} for site in SITES],
        "recent": [invoice_summary(row, user) for row in recent],
    }
