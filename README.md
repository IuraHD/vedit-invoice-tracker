# VEDIT Invoice Tracker

VEDIT is a local demo for tracking supplier invoices above £10,000. Accounts Payable logs an invoice and attaches its original. VEDIT routes it to the right approvers, records every decision, and shows the result in the register and dashboard.

## Architecture

```mermaid
flowchart TD
    UI["Browser · React and TypeScript"] -->|"/api requests"| Proxy["Vite · local proxy"]
    Proxy --> API["FastAPI · roles, routing and reports"]
    API -->|"Reads and transactions"| DB[("SQLite")]
    CSV["Local invoice CSV"] --> Import["Python import command"]
    Import -->|"Migrations and import"| DB
```

| Layer | Responsibility |
| --- | --- |
| [React frontend](frontend/src/) | Dashboard, invoice register, intake form, approval queue, and invoice review with the original file and audit history. The demo user selector supplies the identity for API requests. |
| [FastAPI backend](backend/app/) | Validates input, checks the active role and assignment, routes invoices, applies decisions, and calculates reporting metrics. The API receives the demo identity through `X-Demo-User`. |
| [SQLite storage](backend/app/migrations/) | Stores invoices in integer GBP pence, tracks ordered approval steps, keeps one original per invoice, and records an append-only audit trail. Foreign keys protect the relationships between records. |
| [CSV import](backend/app/import_csv.py) | Applies migrations and saves source fields separately from live workflow state. Re-importing the same data preserves attachments and approval decisions. |

### How an approval moves through the app

| Invoice route | Approval order |
| --- | --- |
| Head Office IT | IT approver |
| Head Office Operations or Facilities | Operations approver |
| Warehouse | Warehouse approver → Operations approver |
| Any invoice over £50,000 | Finance Director signs after all steps above |

An invoice at exactly £50,000 uses its standard route. The invoice stays **Awaiting approval** until the last required sign-off. A **Query** returns the invoice to Accounts Payable, whose response sends it back to the same approver. A **Rejection** returns it to Accounts Payable for follow-up.

Approval requires an original. Accounts Payable can attach a missing file to an open imported invoice. FastAPI checks the invoice version before saving a decision, and commits the state change and its audit event together. The dashboard uses final approval dates for monthly counts and working-day averages.

## Run locally

Use **Python 3.13** and **Node.js 22.12 or newer**. The commands below use Windows PowerShell and start from the repository root.

**Terminal 1 · Backend**

```powershell
Set-Location backend
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

**Terminal 2 · Frontend**

```powershell
Set-Location frontend
npm.cmd ci
npm.cmd run dev
```

Open the [app](http://127.0.0.1:5173/) or the [interactive API docs](http://127.0.0.1:8000/docs). A clean clone starts with an empty database and applies the schema on startup. On macOS or Linux, use `cd`, `.venv/bin/python`, and `npm` in place of their Windows equivalents.

### Try the workflow

1. Choose an **Accounts Payable** demo user. Open **Register → Log invoice** and enter a fictional invoice above £10,000 with a PDF original.
2. Switch to the assigned approver and open **My approvals**. Select **Review** to see the original and approval route, or **Approve** to complete the current step directly.
3. Switch to each additional approver on the route. After final sign-off, check the invoice status, audit history, and dashboard. The external auditor role can read the original and audit history.

The identity switcher is designed for local demonstrations. Keep the app bound to loopback when using it.

### Import an existing register

From `backend`, supply your own CSV using the [importer's 15-column schema](backend/app/import_csv.py).

```powershell
.\.venv\Scripts\python.exe -m app.import_csv 'C:\path\to\your\invoice-export.csv'
```

The repository contains source and configuration. Invoice CSVs, SQLite databases and uploaded originals are stored locally.

| Setting | Use |
| --- | --- |
| `VEDIT_DB_PATH` | Set the backend or importer's SQLite location. The default is `backend/data/vedit.sqlite3`. |
| `VEDIT_REPORT_DATE` | Set the business and reporting date to `today` or `YYYY-MM-DD`. The default demo date is `2026-10-30`. Audit timestamps use actual UTC time. |
| `VEDIT_API_TARGET` | Set the URL used by Vite's `/api` proxy. The default is `http://127.0.0.1:8000`. |

## Check the build

From `frontend`, run `npm.cmd run typecheck` and `npm.cmd run build`. To preview the production build locally, run `npm.cmd run preview`. The [API health endpoint](http://127.0.0.1:8000/api/health) returns `{"status":"ok"}` when FastAPI is running.
