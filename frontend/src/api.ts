export type DemoUser = { id: string; name: string; role: 'ap' | 'approver' | 'viewer' }
export type Action = 'approve' | 'query' | 'reject' | 'respond'
export type Invoice = {
  invoice_id: string
  invoice_number: string
  invoice_date: string | null
  supplier: string
  site: string
  spend_category: string
  amount_pence: number
  po_number: string | null
  date_received: string
  date_sent_for_approval: string | null
  status: string
  date_decision: string | null
  working_days_to_decision: number | null
  current_owner: string | null
  current_owner_id: string | null
  days_waiting: number | null
  reason: string | null
  original_filename: string | null
  allowed_actions: Action[]
  version: number
  priority: string | null
  can_attach_original: boolean
  source: 'csv' | 'application'
}

export type InvoiceDetail = Invoice & {
  current_step: number | null
  route: { position: number; approver: string; approver_id: string | null; state: string; decision_at: string | null }[]
  audit: {
    id: number
    actor: string | null
    actor_id: string | null
    occurred_at: string | null
    action: string
    reason: string | null
    from_status: string | null
    to_status: string | null
    from_stage: string | null
    to_stage: string | null
    source: 'csv' | 'application'
    time_precision: 'day' | 'timestamp' | 'unknown'
  }[]
}

export type DashboardData = {
  as_of: string
  approved_this_month: number
  under_query: number
  overdue: number
  average_approval_days: number | null
  target_days: number
  baseline_days: number
  on_target: boolean | null
  trend: { month: string; average_approval_days: number | null }[]
  site_averages: { site: string; average_approval_days: number | null }[]
  recent: Invoice[]
}

export type Options = { suppliers: string[]; sites: string[]; spend_categories: string[]; statuses: string[] }

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly fields: Record<string, string>,
  ) {
    super(message)
  }
}

type FieldIssue = { loc?: (string | number)[]; msg?: string }

async function request(path: string, user: string | null, init: RequestInit = {}) {
  const headers = new Headers(init.headers)
  if (user) headers.set('X-Demo-User', user)
  const response = await fetch(`/api${path}`, { ...init, headers, cache: 'no-store' })
  if (response.ok) return response

  const body = await response.json().catch(() => null) as { detail?: string | FieldIssue[] } | null
  const issues = body?.detail
  const fields: Record<string, string> = {}
  if (Array.isArray(issues)) {
    for (const issue of issues) {
      const field = issue.loc?.at(-1)
      if (typeof field === 'string' && issue.msg) fields[field] = issue.msg
    }
  }
  const message = typeof issues === 'string' ? issues
    : Array.isArray(issues) ? 'Check the highlighted fields and try again.'
    : response.status >= 500 ? 'The tracker could not reach the invoice service. Check that FastAPI is running.'
    : `The invoice service returned an error (${response.status}).`
  throw new ApiError(message, response.status, fields)
}

export async function api<T>(path: string, user: string | null, init?: RequestInit): Promise<T> {
  const response = await request(path, user, init)
  return response.json() as Promise<T>
}

export function recordDecision(invoice: Invoice, user: string, action: Action, reason: string | null = null) {
  return api<InvoiceDetail>(`/invoices/${encodeURIComponent(invoice.invoice_id)}/actions`, user, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, reason, expected_version: invoice.version }),
  })
}

export async function originalFile(path: string, user: string, signal: AbortSignal) {
  return (await request(path, user, { signal })).blob()
}

export function errorMessage(error: unknown) {
  if (error instanceof ApiError) return error.message
  if (error instanceof TypeError) return 'The tracker could not reach the invoice service. Check that FastAPI is running.'
  return error instanceof Error ? error.message : 'Something went wrong. Try again.'
}
