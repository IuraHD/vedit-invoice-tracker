import argparse
import csv
import sqlite3
from pathlib import Path

from .audit import add_event
from .db import connect, database_path, migrate, transaction
from .domain import (
    APPROVED, APPROVERS_BY_NAME, AWAITING, CATEGORIES, OPEN_STATUSES, QUERIED,
    REJECTED, SITES, STATUSES, approval_route, parse_date, parse_pence,
)

FIELDS = {
    "Invoice_ID": "invoice_id",
    "Supplier": "supplier",
    "Site": "site",
    "Spend_Category": "spend_category",
    "Amount_GBP": "amount_pence",
    "PO_Number": "po_number",
    "Date_Received": "date_received",
    "Date_Sent_For_Approval": "date_sent_for_approval",
    "First_Approver": "first_approver",
    "Second_Approver": "second_approver",
    "Status": "status",
    "Date_Decision": "date_decision",
    "Working_Days_To_Decision": "working_days_to_decision",
    "Working_Days_Waiting_At_30_Oct": "working_days_waiting_at_30_oct",
    "Query_or_Rejection_Reason": "query_or_rejection_reason",
}


class ImportProblem(ValueError):
    pass


def parse_row(raw: dict) -> dict:
    if None in raw or any(raw[column] is None for column in FIELDS):
        raise ValueError("expected exactly 15 fields")
    values = {column: raw[column] or None for column in FIELDS}
    for column in ("Invoice_ID", "Supplier", "Site", "Spend_Category", "Amount_GBP", "Date_Received", "Status"):
        if values[column] is None or not values[column].strip():
            raise ValueError(f"{column} is required")
    if values["Invoice_ID"] != values["Invoice_ID"].strip():
        raise ValueError("Invoice_ID contains leading or trailing whitespace")
    for column, choices in (("Site", SITES), ("Spend_Category", CATEGORIES), ("Status", STATUSES)):
        if values[column] not in choices:
            raise ValueError(f"invalid {column}: {values[column]!r}")
    for column in ("First_Approver", "Second_Approver"):
        if values[column] is not None and values[column] not in APPROVERS_BY_NAME:
            raise ValueError(f"unknown {column}: {values[column]!r}")
    for column in ("Date_Received", "Date_Sent_For_Approval", "Date_Decision"):
        if values[column] is not None:
            try:
                parse_date(values[column])
            except ValueError as exc:
                raise ValueError(f"invalid {column}: {values[column]!r}") from exc
    for column in ("Working_Days_To_Decision", "Working_Days_Waiting_At_30_Oct"):
        if values[column] is not None:
            if not values[column].isascii() or not values[column].isdigit() or len(values[column]) > 8:
                raise ValueError(f"invalid {column}: {values[column]!r}")
            values[column] = int(values[column])
    try:
        values["Amount_GBP"] = parse_pence(values["Amount_GBP"])
    except ValueError as exc:
        raise ValueError(f"invalid Amount_GBP: {values['Amount_GBP']!r}") from exc
    return {field: values[column] for column, field in FIELDS.items()}


def insert_import(connection: sqlite3.Connection, row: dict) -> None:
    invoice_id, status = row["invoice_id"], row["status"]
    is_open = status in OPEN_STATUSES
    historical_approvers = [
        APPROVERS_BY_NAME[name]
        for name in (row["first_approver"], row["second_approver"])
        if name is not None
    ]
    route = approval_route(row["site"], row["spend_category"], row["amount_pence"]) if is_open else historical_approvers
    connection.execute(
        """INSERT INTO invoices
           (invoice_id, invoice_number, supplier, site, spend_category, amount_pence, po_number,
            date_received, date_sent_for_approval, status, date_decision, working_days_to_decision,
            current_step, reason, source)
           VALUES (:invoice_id, :invoice_id, :supplier, :site, :spend_category, :amount_pence, :po_number,
                   :date_received, :date_sent_for_approval, :status, :date_decision, :working_days_to_decision,
                   :current_step, :query_or_rejection_reason, 'csv')""",
        {**row, "current_step": 1 if is_open else None},
    )
    columns = tuple(FIELDS.values())
    field_list = ", ".join(columns)
    placeholders = ", ".join("?" for _ in columns)
    connection.execute(
        f"INSERT INTO invoice_imports ({field_list}) VALUES ({placeholders})",
        tuple(row[column] for column in columns),
    )
    connection.executemany(
        "INSERT INTO invoice_routes (invoice_id, position, approver_id, state) VALUES (?, ?, ?, ?)",
        [(invoice_id, position, user, "pending" if is_open else "unknown") for position, user in enumerate(route, 1)],
    )
    add_event(connection, invoice_id, "received", row["date_received"], source="csv")
    if row["date_sent_for_approval"] is not None:
        add_event(
            connection, invoice_id, "routed", row["date_sent_for_approval"], source="csv",
            to_status=AWAITING, to_stage=row["first_approver"],
        )
    if status in (APPROVED, QUERIED, REJECTED):
        add_event(
            connection, invoice_id, {APPROVED: "approved", QUERIED: "queried", REJECTED: "rejected"}[status],
            row["date_decision"], source="csv", reason=row["query_or_rejection_reason"],
            to_status=status, to_stage="Accounts Payable" if status in (QUERIED, REJECTED) else None,
        )


def import_csv(csv_path: str | Path, db_path: str | Path) -> dict:
    csv_path = Path(csv_path)
    if not csv_path.is_file():
        raise ImportProblem(f"Missing invoice CSV: {csv_path.resolve()}")
    migrate(db_path)
    inserted, total_pence = 0, 0
    seen = set()
    with csv_path.open(encoding="utf-8-sig", newline="") as stream, connect(db_path) as connection, transaction(connection):
        reader = csv.DictReader(stream, strict=True)
        try:
            if len(reader.fieldnames or []) != len(FIELDS) or set(reader.fieldnames or []) != FIELDS.keys():
                raise ImportProblem(f"{csv_path}: row 1 must contain the 15 invoice source headers")
            for raw in reader:
                try:
                    row = parse_row(raw)
                    invoice_id = row["invoice_id"]
                    identity = invoice_id.casefold()
                    if identity in seen:
                        raise ValueError("duplicate Invoice_ID within the source CSV")
                    prior = connection.execute("SELECT * FROM invoice_imports WHERE invoice_id = ? COLLATE NOCASE", (invoice_id,)).fetchone()
                    if prior is not None:
                        different = [source for source, field in FIELDS.items() if prior[field] != row[field]]
                        if different:
                            raise ValueError(f"conflicts with previous import in {', '.join(different)}")
                    else:
                        insert_import(connection, row)
                        inserted += 1
                    seen.add(identity)
                    total_pence += row["amount_pence"]
                except (ValueError, sqlite3.IntegrityError) as exc:
                    raise ImportProblem(f"{csv_path}: row {reader.line_num}, invoice {raw.get('Invoice_ID') or '[unknown]'}: {exc}") from exc
        except csv.Error as exc:
            raise ImportProblem(f"{csv_path}: row {reader.line_num}, invoice [unknown]: {exc}") from exc
    return {"rows": len(seen), "inserted": inserted, "total_pence": total_pence}


def main() -> None:
    parser = argparse.ArgumentParser(description="Apply schema migrations and import the VEDIT invoice CSV.")
    parser.add_argument("csv", type=Path, help="path to the 15-column invoice export")
    parser.add_argument("--db", type=Path, default=database_path(), help="SQLite path (or set VEDIT_DB_PATH)")
    args = parser.parse_args()
    try:
        result = import_csv(args.csv, args.db)
    except (ImportProblem, OSError, sqlite3.Error) as exc:
        parser.exit(1, f"Import failed: {exc}\n")
    print(f"Imported {result['inserted']} new invoices from {result['rows']} source invoices; source total {result['total_pence']:,} pence.")
    print(f"Database: {args.db.resolve()}")


if __name__ == "__main__":
    main()
