from sqlite3 import Connection


def add_event(
    connection: Connection,
    invoice_id: str,
    action: str,
    occurred_at: str | None,
    *,
    actor_id: str | None = None,
    reason: str | None = None,
    from_status: str | None = None,
    to_status: str | None = None,
    from_stage: str | None = None,
    to_stage: str | None = None,
    source: str = "application",
) -> None:
    precision = "timestamp" if source == "application" else "day" if occurred_at else "unknown"
    connection.execute(
        """INSERT INTO audit_events
           (invoice_id, actor_id, occurred_at, action, reason, from_status, to_status,
            from_stage, to_stage, source, time_precision)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (invoice_id, actor_id, occurred_at, action, reason, from_status, to_status,
         from_stage, to_stage, source, precision),
    )
