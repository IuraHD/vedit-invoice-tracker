CREATE TABLE invoices (
    invoice_id TEXT PRIMARY KEY COLLATE NOCASE,
    invoice_number TEXT NOT NULL UNIQUE COLLATE NOCASE,
    invoice_date TEXT,
    supplier TEXT NOT NULL,
    site TEXT NOT NULL CHECK (site IN ('Head Office', 'Warehouse')),
    spend_category TEXT NOT NULL CHECK (spend_category IN ('Operations', 'Facilities', 'IT')),
    amount_pence INTEGER NOT NULL CHECK (amount_pence > 0),
    po_number TEXT,
    date_received TEXT NOT NULL,
    date_sent_for_approval TEXT,
    status TEXT NOT NULL CHECK (status IN ('Awaiting approval', 'Queried', 'Approved', 'Rejected')),
    date_decision TEXT,
    working_days_to_decision INTEGER,
    current_step INTEGER CHECK (current_step > 0),
    reason TEXT,
    logged_by TEXT,
    version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
    source TEXT NOT NULL CHECK (source IN ('csv', 'application'))
);

CREATE TABLE invoice_imports (
    invoice_id TEXT PRIMARY KEY REFERENCES invoices (invoice_id),
    supplier TEXT NOT NULL,
    site TEXT NOT NULL,
    spend_category TEXT NOT NULL,
    amount_pence INTEGER NOT NULL,
    po_number TEXT,
    date_received TEXT NOT NULL,
    date_sent_for_approval TEXT,
    first_approver TEXT,
    second_approver TEXT,
    status TEXT NOT NULL,
    date_decision TEXT,
    working_days_to_decision INTEGER,
    working_days_waiting_at_30_oct INTEGER,
    query_or_rejection_reason TEXT
);

CREATE TABLE invoice_routes (
    invoice_id TEXT NOT NULL REFERENCES invoices (invoice_id),
    position INTEGER NOT NULL CHECK (position > 0),
    approver_id TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('pending', 'approved', 'rejected', 'unknown')),
    decision_at TEXT,
    PRIMARY KEY (invoice_id, position)
);

CREATE TABLE invoice_originals (
    invoice_id TEXT PRIMARY KEY REFERENCES invoices (invoice_id),
    filename TEXT NOT NULL,
    media_type TEXT NOT NULL,
    content BLOB NOT NULL
);

CREATE TABLE audit_events (
    id INTEGER PRIMARY KEY,
    invoice_id TEXT NOT NULL REFERENCES invoices (invoice_id),
    actor_id TEXT,
    occurred_at TEXT,
    action TEXT NOT NULL,
    reason TEXT,
    from_status TEXT,
    to_status TEXT,
    from_stage TEXT,
    to_stage TEXT,
    source TEXT NOT NULL CHECK (source IN ('csv', 'application')),
    time_precision TEXT NOT NULL CHECK (time_precision IN ('timestamp', 'day', 'unknown'))
);

CREATE INDEX invoices_receipt_order ON invoices (date_received DESC, invoice_id DESC);
CREATE INDEX invoices_decision_date ON invoices (status, date_decision);
CREATE INDEX audit_invoice ON audit_events (invoice_id, id);

CREATE TRIGGER audit_disallow_update BEFORE UPDATE ON audit_events
BEGIN
    SELECT RAISE(ABORT, 'Audit history is append-only');
END;

CREATE TRIGGER audit_disallow_delete BEFORE DELETE ON audit_events
BEGIN
    SELECT RAISE(ABORT, 'Audit history is append-only');
END;
