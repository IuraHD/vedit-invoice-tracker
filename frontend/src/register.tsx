import { useState } from 'react'
import { ApiError, errorMessage, recordDecision } from './api'
import type { DemoUser, Invoice, Options } from './api'
import { amount, date, invoicePath, Link, LoadMessage, month, navigate, PageTitle, Status, Table, useData, waiting } from './common'
import type { Column } from './common'

const views: Record<string, string> = {
  approved_this_month: 'Approved this month',
  under_query: 'Under query',
  overdue: 'Overdue · more than 2 working days',
  approval_time: 'Approvals measured this month',
}

function owner(row: Invoice) {
  if (row.status === 'Queried') return 'AP response'
  if (row.status === 'Approved') return 'Complete'
  return row.current_owner ?? 'Unknown'
}

function SelectFilter({ name, label, options, value, onChange }: {
  name: string; label: string; options: string[]; value: string; onChange: (name: string, value: string) => void
}) {
  return <select className={value ? 'filter active-filter' : 'filter'} aria-label={label}
    value={value} onChange={event => onChange(name, event.target.value)}>
    <option value="">{label}</option>
    {options.map(option => <option key={option}>{option}</option>)}
  </select>
}

export function Register({ location, user, asOf }: { location: string; user: DemoUser; asOf?: string }) {
  const filters = new URLSearchParams(location.split('?')[1])
  const view = filters.get('view') ?? ''
  const query = filters.toString()
  const { data: rows, error } = useData<Invoice[]>(`/invoices${query ? `?${query}` : ''}`, user.id)
  const { data: options, error: optionsError } = useData<Options>('/options', user.id)
  const update = (name: string, value: string) => {
    if (value) filters.set(name, value)
    else filters.delete(name)
    const next = filters.toString()
    navigate(next ? `/register?${next}` : '/register', true, false)
  }
  const cols: Column<Invoice>[] = [
    { title: 'Invoice', className: 'nowrap', cell: row => <Link className="invoice-link" to={invoicePath(row.invoice_id, location)}>{row.invoice_number}</Link> },
    { title: 'Supplier', cell: row => row.supplier },
    { title: 'Site', className: 'nowrap', cell: row => row.site },
    { title: 'Status', className: 'nowrap', cell: row => <Status status={row.status} /> },
    { title: 'Stage / owner', className: 'nowrap', cell: owner },
    { title: 'Waiting', className: 'nowrap', cell: row => waiting(row.days_waiting) },
  ]
  const selectFields = options ? [
    { name: 'supplier', label: 'Supplier', options: options.suppliers },
    { name: 'status', label: 'Status', options: options.statuses },
    { name: 'site', label: 'Site', options: options.sites },
    { name: 'spend_category', label: 'Spend category', options: options.spend_categories },
  ] : []
  const receivedFrom = filters.get('received_from') ?? ''
  const receivedTo = filters.get('received_to') ?? ''
  const dateError = receivedFrom && receivedTo && receivedFrom > receivedTo
  const invalidDate = dateError ? 'Received from must be on or before received to.' : ''
  const title = view === 'approved_this_month' && asOf
    ? `Approved in ${month(asOf).split(' ')[0]}`
    : views[view] ?? (query ? 'Matching invoices' : 'All invoices')

  return <>
    <PageTitle title="Invoice register" subtitle="Find an invoice and see its status, current stage and waiting time.">
      {view && <>
        <Link className="button secondary" to="/register">All invoices</Link>
        <Link className="button secondary" to="/">Dashboard</Link>
      </>}
      {user.role === 'ap' && <Link className="button primary" to="/register/log">Log invoice</Link>}
    </PageTitle>
    <section className="register-filters" aria-label="Invoice filters">
      <label htmlFor="register-search">Search invoices</label>
      <input type="search" id="register-search" aria-describedby="search-help"
        value={filters.get('search') ?? ''} placeholder="Supplier name or invoice number"
        onChange={event => update('search', event.target.value)} />
      <p className="field-hint" id="search-help">Search matches update as you type. Filters can be combined.</p>
      <div className="filter-row">
        {selectFields.map(field => <SelectFilter key={field.name} {...field}
          value={filters.get(field.name) ?? ''} onChange={update} />)}
        <details className="date-filter">
          <summary className={receivedFrom || receivedTo ? 'active-filter' : ''}>Date range</summary>
          <div className="date-fields">
            <label>Received from<input type="date" value={receivedFrom} onChange={event => update('received_from', event.target.value)} /></label>
            <label>Received to<input type="date" value={receivedTo} onChange={event => update('received_to', event.target.value)} /></label>
          </div>
        </details>
        <Link className="button secondary reset" to="/register">Reset</Link>
      </div>
      {optionsError && <p className="notice error" role="alert">{optionsError}</p>}
    </section>
    <section aria-labelledby="results-title">
      <div className="section-heading">
        <h2 id="results-title">{title}</h2>
        {!invalidDate && rows && <span className="muted" role="status">{rows.length} {rows.length === 1 ? 'invoice' : 'invoices'}</span>}
      </div>
      {invalidDate ? <p className="notice error" role="alert">{invalidDate}</p>
        : !rows ? <LoadMessage error={error} />
        : rows.length ? <Table rows={rows} columns={cols} rowKey={row => row.invoice_id} caption={title} />
        : <p className="notice">No invoices match these filters. Change a filter or reset to all invoices.</p>}
    </section>
  </>
}

export function Approvals({ user, asOf }: { user: DemoUser; asOf?: string }) {
  const [revision, setRevision] = useState(0)
  const [pendingId, setPendingId] = useState<string>()
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string }>()
  const { data: rows, error } = useData<Invoice[]>('/my-approvals', user.id, revision)

  async function approve(row: Invoice) {
    if (pendingId || !row.allowed_actions.includes('approve')) return
    setPendingId(row.invoice_id)
    setFeedback(undefined)
    try {
      const invoice = await recordDecision(row, user.id, 'approve')
      const outcome = invoice.current_owner ? `Sent to ${invoice.current_owner}.` : 'Final approval recorded.'
      setFeedback({ type: 'success', message: `${invoice.invoice_number}: ${outcome}` })
      setRevision(value => value + 1)
    } catch (failure) {
      setFeedback({ type: 'error', message: errorMessage(failure) })
      if (failure instanceof ApiError && [403, 409].includes(failure.status)) setRevision(value => value + 1)
    } finally {
      setPendingId(undefined)
    }
  }

  const cols: Column<Invoice>[] = [
    { title: 'Invoice', className: 'nowrap', cell: row => <Link className="invoice-link" to={invoicePath(row.invoice_id, '/approvals')}>{row.invoice_number}</Link> },
    { title: 'Supplier', cell: row => row.supplier },
    { title: 'Amount', className: 'nowrap', cell: row => amount(row.amount_pence) },
    { title: 'Site', className: 'nowrap', cell: row => row.site },
    { title: 'Waiting', className: 'nowrap', cell: row => waiting(row.days_waiting) },
    { title: 'Priority', className: 'nowrap', cell: row => <span className={row.priority === 'Overdue' ? 'overdue-text' : ''}>{row.priority === 'On track' ? 'On time' : row.priority ?? 'Unknown'}</span> },
    { title: 'Actions', cell: row => {
      const missingOriginal = !row.original_filename
      const reasonId = `approval-original-${row.invoice_id}`
      return <>
        <div className="queue-actions">
          <Link className="button secondary small" aria-label={`Review ${row.invoice_number}`} to={invoicePath(row.invoice_id, '/approvals')}>Review</Link>
          <button type="button" className="button primary small" onClick={() => approve(row)}
            disabled={Boolean(pendingId) || !row.allowed_actions.includes('approve')}
            aria-label={`${pendingId === row.invoice_id ? 'Approving' : 'Approve'} ${row.invoice_number}`}
            aria-describedby={missingOriginal ? reasonId : undefined}>
            {pendingId === row.invoice_id ? 'Approving…' : 'Approve'}
          </button>
        </div>
        {missingOriginal && <span className="detail-muted" id={reasonId}>Original required</span>}
      </>
    } },
  ]
  return <>
    <PageTitle title="My approvals" subtitle={<>Assigned to {user.name}{asOf && <><span className="separator">·</span>{date(asOf)}</>}</>} />
    <div className="section-heading queue-heading"><h2>Waiting for my decision</h2><span className="muted">Oldest first</span></div>
    {feedback && <p className={`notice ${feedback.type}`} role={feedback.type === 'error' ? 'alert' : 'status'}>{feedback.message}</p>}
    {!rows ? <LoadMessage error={error} /> : rows.length
      ? <Table rows={rows} columns={cols} rowKey={row => row.invoice_id} caption="Waiting for my decision" />
      : <p className="notice">{user.role === 'approver'
        ? 'There are no invoices waiting for your decision.'
        : 'This demo user has no approval queue. Use the register to find invoices.'}</p>}
    <p className="muted queue-note">Overdue starts after two working days.</p>
  </>
}
