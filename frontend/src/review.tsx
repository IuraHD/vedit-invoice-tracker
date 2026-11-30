import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { api, ApiError, errorMessage, originalFile, recordDecision } from './api'
import type { Action, InvoiceDetail } from './api'
import { amount, date, dateTime, invoicePath, label, Link, LoadMessage, PageTitle, Status, Table, useData } from './common'
import type { Column } from './common'

const actionTitles: Record<Action, string> = { approve: 'Approve', query: 'Query', reject: 'Reject', respond: 'Return to approver' }
const timelineNames: Record<string, string> = { original_attached: 'Original attached', query_answered: 'Query answered' }
const allowedImageTypes = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']

function fromLabel(from: string) {
  if (from === '/approvals') return 'Back to my approvals'
  if (from === '/') return 'Back to dashboard'
  return 'Back to register'
}

function AuditHistory({ audit }: { audit: InvoiceDetail['audit'] }) {
  const cols: Column<InvoiceDetail['audit'][number]>[] = [
    { title: 'Date / time', className: 'nowrap', cell: row => <>
      {dateTime(row.occurred_at)}
      {row.time_precision === 'day' && <span className="detail-muted">Date only</span>}
    </> },
    { title: 'User / ID', cell: row => <>{row.actor ?? 'Unknown'}{row.actor_id && <span className="detail-muted">{row.actor_id}</span>}</> },
    { title: 'Action', cell: row => <>
      {timelineNames[row.action] ?? label(row.action)}
      {row.source === 'csv' && <span className="detail-muted">CSV import</span>}
    </> },
    { title: 'Previous → new status', cell: row => <>
      {row.from_status || row.to_status ? `${row.from_status ?? 'Unknown'} → ${row.to_status ?? 'Unknown'}` : '—'}
      {(row.from_stage || row.to_stage) && <span className="detail-muted">{row.from_stage ?? '—'} → {row.to_stage ?? '—'}</span>}
    </> },
    { title: 'Comment', className: 'audit-comment', cell: row => row.reason ?? '—' },
  ]
  return <section className="audit-section" aria-labelledby="audit-title">
    <div className="section-heading"><h2 id="audit-title">Audit history</h2><span className="muted">Read only <span className="separator">/</span> Oldest first</span></div>
    {audit.length ? <Table rows={audit} columns={cols} rowKey={row => row.id} caption="Invoice audit history" compact />
      : <p className="notice">No audit events are available.</p>}
  </section>
}

function ReviewContent({ initial, user, from, reload }: {
  initial: InvoiceDetail; user: string; from: string; reload: () => void
}) {
  const [invoice, setInvoice] = useState(initial)
  const [comment, setComment] = useState('')
  const [decisionError, setDecisionError] = useState('')
  const [commentError, setCommentError] = useState('')
  const [attachmentError, setAttachmentError] = useState('')
  const [active, setActive] = useState<Action | 'original'>()
  const [result, setResult] = useState('')
  const [stale, setStale] = useState(false)
  const url = `/invoices/${encodeURIComponent(invoice.invoice_id)}`

  async function decide(action: Action) {
    if (active || stale) return
    setDecisionError('')
    setCommentError('')
    setResult('')
    if (action !== 'approve' && !comment.trim()) {
      setCommentError(action === 'respond' ? 'Enter a response for the approver.' : 'Enter a reason for this decision.')
      document.getElementById('decision-comment')?.focus()
      return
    }
    setActive(action)
    try {
      setInvoice(await recordDecision(invoice, user, action, comment.trim() || null))
      setResult(action === 'respond' ? 'Response saved. Invoice returned to the approver.' : 'Decision saved.')
      setComment('')
    } catch (error) {
      if (error instanceof ApiError) {
        if (error.fields.reason) setCommentError(error.fields.reason)
        else setDecisionError(error.message)
        if (error.status === 409) setStale(true)
      } else setDecisionError(errorMessage(error))
    } finally {
      setActive(undefined)
    }
  }

  async function attach(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (active || stale) return
    setAttachmentError('')
    setResult('')
    const body = new FormData(event.currentTarget)
    const original = body.get('original')
    if (!(original instanceof File) || !original.name || !original.size) {
      setAttachmentError('Choose the original invoice file.')
      return
    }
    body.set('expected_version', String(invoice.version))
    setActive('original')
    try {
      setInvoice(await api<InvoiceDetail>(`${url}/original`, user, { method: 'POST', body }))
      setResult('Original invoice attached.')
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) setStale(true)
      setAttachmentError((error instanceof ApiError && error.fields.original) || errorMessage(error))
    } finally {
      setActive(undefined)
    }
  }

  const responding = invoice.allowed_actions.includes('respond')
  const detail = [
    ['Gross amount', amount(invoice.amount_pence)],
    ['Site / spend', `${invoice.site} / ${invoice.spend_category}`],
    ['PO number', invoice.po_number ?? 'Unknown'],
    ['Status', <Status status={invoice.status} />],
  ] as const

  return <>
    <PageTitle title="Review invoice" subtitle={<>{invoice.invoice_number} <span className="separator">/</span> {invoice.supplier}</>}>
      <Link className="button secondary" to={from}>{fromLabel(from)}</Link>
    </PageTitle>
    <dl className="invoice-facts">{detail.map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}</dl>
    <p className="invoice-dates">Invoice date <strong>{date(invoice.invoice_date)}</strong><span className="separator">·</span>Received <strong>{date(invoice.date_received)}</strong></p>
    {invoice.original_filename
      ? <Link className="text-link original-link" to={invoicePath(invoice.invoice_id, from, true)}>View original: {invoice.original_filename}</Link>
      : <p className="no-original">Original invoice unavailable. <Link className="text-link" to={invoicePath(invoice.invoice_id, from, true)}>View imported summary</Link></p>}
    {invoice.can_attach_original && <form className="attachment-form" onSubmit={attach} noValidate>
      <label htmlFor="replacement-original">Add original invoice</label>
      <div className="attachment-fields">
        <input type="file" name="original" id="replacement-original" aria-invalid={Boolean(attachmentError)} aria-describedby={attachmentError ? 'attachment-error' : undefined} />
        <button className="button secondary" disabled={Boolean(active) || stale}>{active === 'original' ? 'Attaching…' : 'Attach original'}</button>
      </div>
      {attachmentError && <p className="field-error" id="attachment-error" role="alert">{attachmentError}</p>}
    </form>}
    <section className="approval-route" aria-labelledby="route-title">
      <h2 id="route-title">Approval route</h2>
      <p>Current: <strong>{invoice.current_owner ?? (invoice.status === 'Approved' ? 'Complete' : 'Unknown')}</strong></p>
      {invoice.route.length ? <ol className="route-steps">
        {invoice.route.map(step => <li key={step.position} aria-current={step.position === invoice.current_step ? 'step' : undefined}>
          <span>{step.approver}</span>
          {step.position === invoice.current_step && <span className="step-state">Current step</span>}
          {step.state !== 'pending' && <span className="step-state">{step.state === 'unknown' ? 'Decision unknown' : label(step.state)}{step.decision_at ? ` · ${dateTime(step.decision_at)}` : ''}</span>}
        </li>)}
      </ol> : <p className="muted">No approval route was recorded.</p>}
    </section>
    {(result || stale) && <div className={stale ? 'notice error status-with-action' : 'notice success'} role={stale ? 'alert' : 'status'}>
      {stale ? <><span>This invoice changed. Refresh its details before trying again.</span><button className="button secondary small" onClick={reload}>Refresh details</button></> : result}
    </div>}
    {invoice.allowed_actions.length > 0 && <section className="decision" aria-labelledby="decision-title">
      <h2 id="decision-title">{responding ? 'Answer query' : 'Decision'}</h2>
      {responding && invoice.reason && <p className="query-reason"><strong>Query reason</strong> {invoice.reason}</p>}
      {!responding && !invoice.original_filename && <p className="muted">Accounts Payable must attach the original before approval.</p>}
      <p className="muted" id="decision-help">{responding ? 'Record your response to return this invoice to the same approver.'
        : 'Comment optional for approval. Add a reason for a query or rejection.'}</p>
      <div className="decision-controls">
        <label className="sr-only" htmlFor="decision-comment">{responding ? 'Query response' : 'Comment or reason'}</label>
        <textarea id="decision-comment" value={comment} onChange={event => setComment(event.target.value)}
          rows={1} placeholder={responding ? 'Enter your response' : 'Add a comment or reason'}
          aria-invalid={Boolean(commentError)} aria-describedby={commentError ? 'decision-comment-error' : 'decision-help'} />
        {invoice.allowed_actions.map(action => <button type="button" key={action}
          className={`button ${action === 'approve' || action === 'respond' ? 'primary' : 'secondary'}`}
          disabled={Boolean(active) || stale} onClick={() => decide(action)}>
          {active === action ? 'Saving…' : actionTitles[action]}
        </button>)}
      </div>
      {commentError && <p id="decision-comment-error" className="field-error" role="alert">{commentError}</p>}
      {decisionError && !stale && <p className="field-error" role="alert">{decisionError}</p>}
    </section>}
    <AuditHistory audit={invoice.audit} />
  </>
}

function Original({ invoice, user, from }: { invoice: InvoiceDetail; user: string; from: string }) {
  const [file, setFile] = useState<{ url: string; type: string }>()
  const [error, setError] = useState('')
  useEffect(() => {
    if (!invoice.original_filename) return
    const controller = new AbortController()
    let objectUrl: string | undefined
    originalFile(`/invoices/${encodeURIComponent(invoice.invoice_id)}/original`, user, controller.signal).then(blob => {
      if (controller.signal.aborted) return
      objectUrl = URL.createObjectURL(blob)
      setFile({ url: objectUrl, type: blob.type })
    }, failure => {
      if (!controller.signal.aborted) setError(errorMessage(failure))
    })
    return () => {
      controller.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [invoice.invoice_id, invoice.original_filename, user])

  const back = <Link className="button secondary" to={invoicePath(invoice.invoice_id, from)}>Back to invoice</Link>
  return <>
    <PageTitle title={invoice.original_filename ? 'Original invoice' : 'Imported invoice summary'} subtitle={invoice.original_filename}>{back}</PageTitle>
    <section className="original-summary" aria-labelledby="original-supplier">
      <h2 id="original-supplier">{invoice.supplier}</h2>
      <p>Invoice {invoice.invoice_number} <span className="separator">/</span> {invoice.po_number ?? 'PO unknown'}</p>
      <p>{invoice.site} <span className="separator">·</span> {invoice.spend_category}</p>
      <div className="original-amount">Gross amount <strong>{amount(invoice.amount_pence)}</strong></div>
    </section>
    {!invoice.original_filename ? <p className="notice">The original file and any unrecorded details are unknown.</p>
      : !file ? <LoadMessage error={error} /> : <div className="original-viewer">
        <a className="button primary" href={file.url} download={invoice.original_filename}>Download original</a>
        {file.type === 'application/pdf' && <iframe src={file.url} title={`Original invoice ${invoice.invoice_number}`} />}
        {allowedImageTypes.includes(file.type) && <img src={file.url} alt={`Original invoice ${invoice.invoice_number}`} />}
      </div>}
  </>
}

export function Review({ id, user, from, original }: { id: string; user: string; from: string; original: boolean }) {
  const [revision, setRevision] = useState(0)
  const { data, error } = useData<InvoiceDetail>(`/invoices/${encodeURIComponent(id)}`, user, revision)
  if (!data) return <>
    <PageTitle title={original ? 'Original invoice' : 'Review invoice'}>
      <Link className="button secondary" to={original ? invoicePath(id, from) : from}>{original ? 'Back to invoice' : fromLabel(from)}</Link>
    </PageTitle>
    <LoadMessage error={error} />
  </>
  return original ? <Original invoice={data} user={user} from={from} />
    : <ReviewContent initial={data} user={user} from={from} reload={() => setRevision(value => value + 1)} />
}
