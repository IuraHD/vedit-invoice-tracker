import re
import sqlite3
from dataclasses import dataclass
from datetime import date
from pathlib import PurePosixPath
from uuid import uuid4

from fastapi import HTTPException

from .audit import add_event
from .domain import APPROVED, AWAITING, QUERIED, REJECTED, USERS, approval_route, working_days
from .invoices import get_invoice, may_attach_original, stage_name

MAX_ORIGINAL_BYTES = 20 * 1024 * 1024
ORIGINAL_MEDIA_TYPES = {
    ".pdf": "application/pdf",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
}


@dataclass(frozen=True)
class Original:
    filename: str
    content: bytes


def field_error(field: str, message: str) -> dict:
    return {"loc": ["body", field], "msg": message, "type": "value_error"}


def require_role(user: dict, role: str) -> None:
    if user["role"] != role:
        raise HTTPException(403, "This action is unavailable for your role.")


def check_version(row: sqlite3.Row, version: int) -> None:
    if row["version"] != version:
        raise HTTPException(409, "This invoice changed. Refresh the review before continuing.")


def insert_original(connection: sqlite3.Connection, invoice_id: str, original: Original) -> None:
    extension = PurePosixPath(original.filename).suffix.lower()
    media_type = ORIGINAL_MEDIA_TYPES.get(extension, "application/octet-stream")
    connection.execute(
        "INSERT INTO invoice_originals (invoice_id, filename, media_type, content) VALUES (?, ?, ?, ?)",
        (invoice_id, original.filename, media_type, original.content),
    )


def log_invoice(
    connection: sqlite3.Connection, user: dict, values: dict, original: Original,
    business_date: date, occurred_at: str,
) -> str:
    existing = connection.execute(
        "SELECT 1 FROM invoices WHERE invoice_number = ? OR invoice_id = ?",
        (values["invoice_number"], values["invoice_number"]),
    ).fetchone()
    if existing:
        raise HTTPException(409, [field_error("invoice_number", "An invoice with this reference already exists.")])

    # Keep familiar invoice references in ordinary URLs while supporting supplier references containing path separators.
    reference = values["invoice_number"]
    invoice_id = reference if re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*", reference) else f"REF-{uuid4().hex}"
    route = approval_route(values["site"], values["spend_category"], values["amount_pence"])
    connection.execute(
        """INSERT INTO invoices
           (invoice_id, invoice_number, invoice_date, supplier, site, spend_category, amount_pence, po_number,
            date_received, date_sent_for_approval, status, current_step, logged_by, source)
           VALUES (:invoice_id, :invoice_number, :invoice_date, :supplier, :site, :spend_category, :amount_pence, :po_number,
                   :business_date, :business_date, :status, 1, :actor_id, 'application')""",
        {**values, "invoice_id": invoice_id, "business_date": business_date.isoformat(),
         "status": AWAITING, "actor_id": user["id"]},
    )
    insert_original(connection, invoice_id, original)
    connection.executemany(
        "INSERT INTO invoice_routes (invoice_id, position, approver_id, state) VALUES (?, ?, ?, 'pending')",
        [(invoice_id, position, approver_id) for position, approver_id in enumerate(route, 1)],
    )
    first_stage = USERS[route[0]]["name"]
    add_event(connection, invoice_id, "logged", occurred_at, actor_id=user["id"], from_status="New", to_status="Logged")
    add_event(
        connection, invoice_id, "original_attached", occurred_at, actor_id=user["id"], reason=original.filename,
        from_status="Logged", to_status="Logged",
    )
    add_event(
        connection, invoice_id, "routed", occurred_at, actor_id=user["id"],
        from_status="Logged", to_status=AWAITING, to_stage=first_stage,
    )
    return invoice_id


def attach_original(
    connection: sqlite3.Connection, row: sqlite3.Row, user: dict,
    original: Original, version: int, occurred_at: str,
) -> None:
    require_role(user, "ap")
    check_version(row, version)
    if not may_attach_original(row, user):
        raise HTTPException(409, "An original can be supplied only for an open imported invoice with a missing file.")
    invoice_id, status = row["invoice_id"], row["status"]
    stage = stage_name(status, row["current_approver_id"])
    insert_original(connection, invoice_id, original)
    connection.execute("UPDATE invoices SET version = version + 1 WHERE invoice_id = ?", (invoice_id,))
    add_event(
        connection, invoice_id, "original_attached", occurred_at, actor_id=user["id"], reason=original.filename,
        from_status=status, to_status=status, from_stage=stage, to_stage=stage,
    )


def decide(
    connection: sqlite3.Connection, invoice_id: str, user: dict, action: str,
    version: int, reason: str | None, business_date: date, occurred_at: str,
) -> None:
    require_role(user, "ap" if action == "respond" else "approver")
    row = get_invoice(connection, invoice_id, business_date)
    check_version(row, version)
    invoice_id, status, current_step = row["invoice_id"], row["status"], row["current_step"]
    approver = row["current_approver_id"]

    if action == "respond":
        if status != QUERIED:
            raise HTTPException(409, "Only a queried invoice can be answered.")
    else:
        if row["logged_by"] == user["id"]:
            raise HTTPException(403, "You cannot decide on an invoice you logged.")
        if status != AWAITING:
            raise HTTPException(409, "This invoice is no longer awaiting an approver decision.")
        if approver != user["id"]:
            raise HTTPException(403, "Only the assigned approver can decide this step.")
        if action == "approve" and row["original_filename"] is None:
            raise HTTPException(409, "Accounts Payable must supply the original invoice before approval.")

    if action != "approve" and not reason:
        raise HTTPException(422, [field_error("reason", "Enter a response." if action == "respond" else "Enter a reason.")])

    next_step = current_step
    next_approver = approver
    date_decision = None
    duration = None
    if action == "approve":
        next_route = connection.execute(
            "SELECT position, approver_id FROM invoice_routes WHERE invoice_id = ? AND position = ?",
            (invoice_id, current_step + 1),
        ).fetchone()
        next_status = AWAITING if next_route else APPROVED
        next_step = next_route["position"] if next_route else None
        next_approver = next_route["approver_id"] if next_route else None
        event = "approved"
    elif action == "query":
        next_status = QUERIED
        event = "queried"
    elif action == "reject":
        next_status = REJECTED
        next_step = None
        next_approver = None
        event = "rejected"
    else:
        next_status = AWAITING
        event = "query_answered"

    if action in ("approve", "reject"):
        updated = connection.execute(
            """UPDATE invoice_routes SET state = ?, decision_at = ?
               WHERE invoice_id = ? AND position = ? AND state = 'pending'""",
            (event, occurred_at, invoice_id, current_step),
        )
        if updated.rowcount != 1:
            raise HTTPException(409, "A decision has already been recorded for this step.")
    if next_status in (APPROVED, REJECTED):
        date_decision = business_date.isoformat()
        duration = working_days(row["date_sent_for_approval"], date_decision)

    connection.execute(
        """UPDATE invoices SET status = ?, current_step = ?, reason = ?, date_decision = ?,
           working_days_to_decision = ?, version = version + 1 WHERE invoice_id = ?""",
        (next_status, next_step, reason if next_status in (QUERIED, REJECTED) else None,
         date_decision, duration, invoice_id),
    )
    add_event(
        connection, invoice_id, event, occurred_at, actor_id=user["id"], reason=reason,
        from_status=status, to_status=next_status, from_stage=stage_name(status, approver),
        to_stage=stage_name(next_status, next_approver),
    )
