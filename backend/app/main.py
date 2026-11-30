import os
from collections.abc import Callable
from contextlib import asynccontextmanager
from datetime import date, datetime, timezone
from pathlib import Path, PurePosixPath
from typing import Annotated, Literal
from urllib.parse import quote
from zoneinfo import ZoneInfo

from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, Field

from . import invoices, workflow
from .db import connect, database_path, migrate, transaction
from .domain import CATEGORIES, DEMO_DATE, INTAKE_THRESHOLD, SITES, STATUSES, USERS, parse_date, parse_pence

LONDON = ZoneInfo("Europe/London")


def demo_user(x_demo_user: Annotated[str | None, Header()] = None) -> dict:
    user = USERS.get(x_demo_user)
    if user is None:
        raise HTTPException(401, "Select a VEDIT demo user.")
    return user


Actor = Annotated[dict, Depends(demo_user)]
View = Literal["approved_this_month", "under_query", "overdue", "approval_time"]


class Decision(BaseModel):
    action: Literal["approve", "query", "reject", "respond"]
    expected_version: Annotated[int, Field(strict=True, ge=1)]
    reason: Annotated[str | None, Field(max_length=10_000)] = None


def read_original(upload: UploadFile) -> workflow.Original:
    filename = PurePosixPath((upload.filename or "").replace("\\", "/")).name.strip()
    if not filename or filename in (".", "..") or len(filename) > 255 or any(ord(c) < 32 for c in filename):
        raise ValueError("Select an original invoice with a valid filename.")
    content = upload.file.read(workflow.MAX_ORIGINAL_BYTES + 1)
    if not content:
        raise ValueError("The original invoice file is empty.")
    if len(content) > workflow.MAX_ORIGINAL_BYTES:
        raise ValueError("The original invoice file must be 20 MB or smaller.")
    return workflow.Original(filename, content)


def create_app(
    db_path: str | Path | None = None,
    clock: Callable[[], datetime] | None = None,
    report_date: date | str | None = None,
) -> FastAPI:
    path = Path(db_path) if db_path is not None else database_path()
    clock = clock or (lambda: datetime.now(timezone.utc))
    configured_date = report_date or os.environ.get("VEDIT_REPORT_DATE") or DEMO_DATE
    fixed_date = None if configured_date == "today" else (
        parse_date(configured_date) if isinstance(configured_date, str) else configured_date
    )

    def real_time() -> datetime:
        value = clock()
        return value if value.tzinfo is not None else value.replace(tzinfo=timezone.utc)

    def business_date(now: datetime | None = None) -> date:
        return fixed_date or (now or real_time()).astimezone(LONDON).date()

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        migrate(path)
        yield

    app = FastAPI(title="VEDIT Invoice Tracker", version="1.0.0", lifespan=lifespan)

    @app.get("/api/health")
    def health():
        return {"status": "ok"}

    @app.get("/api/users")
    def users():
        return list(USERS.values())

    @app.get("/api/dashboard")
    def dashboard(actor: Actor, as_of: date | None = None):
        with connect(path) as connection, transaction(connection, write=False):
            return invoices.dashboard(connection, as_of or business_date(), actor)

    @app.get("/api/options")
    def options(actor: Actor):
        with connect(path) as connection:
            suppliers = [row[0] for row in connection.execute("SELECT DISTINCT supplier FROM invoices ORDER BY supplier COLLATE NOCASE")]
        return {"suppliers": suppliers, "sites": SITES, "spend_categories": CATEGORIES, "statuses": STATUSES}

    @app.get("/api/invoices")
    def register(
        actor: Actor, search: str | None = None, supplier: str | None = None, status: str | None = None,
        site: str | None = None, spend_category: str | None = None, received_from: date | None = None,
        received_to: date | None = None, view: View | None = None, as_of: date | None = None,
    ):
        if received_from is not None and received_to is not None and received_from > received_to:
            raise HTTPException(422, "Received from must be on or before received to.")
        filters = {
            "supplier": supplier, "status": status, "site": site, "spend_category": spend_category,
            "received_from": received_from, "received_to": received_to,
        }
        with connect(path) as connection:
            return invoices.list_invoices(connection, as_of or business_date(), actor, search=search, filters=filters, view=view)

    @app.get("/api/my-approvals")
    def my_approvals(actor: Actor, as_of: date | None = None):
        if actor["role"] != "approver":
            return []
        with connect(path) as connection:
            return invoices.list_invoices(connection, as_of or business_date(), actor, my_queue=True)

    @app.post("/api/invoices", status_code=201)
    def log_invoice(
        actor: Actor,
        invoice_number: Annotated[str, Form(max_length=120)],
        invoice_date: Annotated[str, Form(max_length=10)],
        supplier: Annotated[str, Form(max_length=200)],
        gross_amount: Annotated[str, Form(max_length=80)],
        po_number: Annotated[str, Form(max_length=120)],
        site: Annotated[str, Form(max_length=60)],
        spend_category: Annotated[str, Form(max_length=60)],
        original: Annotated[UploadFile, File()],
    ):
        workflow.require_role(actor, "ap")
        values = {"invoice_number": invoice_number.strip(), "supplier": supplier.strip(), "po_number": po_number.strip()}
        errors = [workflow.field_error(field, "This field is required.") for field, value in values.items() if not value]
        try:
            values["invoice_date"] = parse_date(invoice_date.strip()).isoformat()
        except ValueError:
            errors.append(workflow.field_error("invoice_date", "Enter a valid invoice date in YYYY-MM-DD format."))
        try:
            values["amount_pence"] = parse_pence(gross_amount)
        except ValueError as exc:
            errors.append(workflow.field_error("gross_amount", str(exc)))
        else:
            if values["amount_pence"] <= INTAKE_THRESHOLD:
                errors.append(workflow.field_error("gross_amount", "Use the standard local process for invoices of £10,000 or less."))
        for field, value, choices in (("site", site, SITES), ("spend_category", spend_category, CATEGORIES)):
            if value not in choices:
                errors.append(workflow.field_error(field, "Choose an available option."))
            values[field] = value
        try:
            document = read_original(original)
        except ValueError as exc:
            errors.append(workflow.field_error("original", str(exc)))
        if errors:
            raise HTTPException(422, errors)
        with connect(path) as connection, transaction(connection):
            now = real_time()
            today = business_date(now)
            invoice_id = workflow.log_invoice(connection, actor, values, document, today, now.astimezone(timezone.utc).isoformat())
            return invoices.invoice_detail(connection, invoices.get_invoice(connection, invoice_id, today), actor)

    @app.get("/api/invoices/{invoice_id}")
    def detail(invoice_id: str, actor: Actor, as_of: date | None = None):
        with connect(path) as connection, transaction(connection, write=False):
            return invoices.invoice_detail(connection, invoices.get_invoice(connection, invoice_id, as_of or business_date()), actor)

    @app.get("/api/invoices/{invoice_id}/original")
    def original(invoice_id: str, actor: Actor):
        with connect(path) as connection:
            record = connection.execute(
                """SELECT file.* FROM invoice_originals file JOIN invoices i ON i.invoice_id = file.invoice_id
                   WHERE i.invoice_id = ?""", (invoice_id,),
            ).fetchone()
        if record is None:
            raise HTTPException(404, "There is no original invoice on file.")
        return Response(
            record["content"], media_type=record["media_type"],
            headers={
                "Content-Disposition": f"attachment; filename*=UTF-8''{quote(record['filename'], safe='')}",
                "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store",
            },
        )

    @app.post("/api/invoices/{invoice_id}/original")
    def supply_original(
        invoice_id: str, actor: Actor, original: Annotated[UploadFile, File()],
        expected_version: Annotated[int, Form(ge=1)],
    ):
        workflow.require_role(actor, "ap")
        try:
            document = read_original(original)
        except ValueError as exc:
            raise HTTPException(422, [workflow.field_error("original", str(exc))]) from exc
        with connect(path) as connection, transaction(connection):
            now = real_time()
            today = business_date(now)
            row = invoices.get_invoice(connection, invoice_id, today)
            workflow.attach_original(connection, row, actor, document, expected_version, now.astimezone(timezone.utc).isoformat())
            return invoices.invoice_detail(connection, invoices.get_invoice(connection, invoice_id, today), actor)

    @app.post("/api/invoices/{invoice_id}/actions")
    def action(invoice_id: str, decision: Decision, actor: Actor):
        reason = decision.reason.strip() if decision.reason else None
        with connect(path) as connection, transaction(connection):
            now = real_time()
            today = business_date(now)
            workflow.decide(
                connection, invoice_id, actor, decision.action, decision.expected_version, reason or None,
                today, now.astimezone(timezone.utc).isoformat(),
            )
            return invoices.invoice_detail(connection, invoices.get_invoice(connection, invoice_id, today), actor)

    return app


app = create_app()
