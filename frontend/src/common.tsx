import { useEffect, useState, useSyncExternalStore } from 'react'
import type { AnchorHTMLAttributes, ReactNode } from 'react'
import { api, errorMessage } from './api'

const dateFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/London' })
const shortDate = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'Europe/London' })
const monthFormat = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'Europe/London' })
const shortMonth = new Intl.DateTimeFormat('en-GB', { month: 'short', timeZone: 'Europe/London' })
const timeFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' })
const gbp = new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP' })

export const amount = (pence: number) => gbp.format(pence / 100)
export const date = (value: string | null, short = false) => value ? (short ? shortDate : dateFormat).format(new Date(value)) : 'Unknown'
export const month = (value: string, short = false) => (short ? shortMonth : monthFormat).format(new Date(value.length === 7 ? `${value}-01` : value))
export const dateTime = (value: string | null) => value ? (value.length === 10 ? date(value) : timeFormat.format(new Date(value))) : 'Unknown'
export const waiting = (days: number | null) => days === null ? '—' : `${days} ${days === 1 ? 'day' : 'days'}`
export const mean = (days: number | null) => days === null ? '—' : days.toFixed(1)
export const label = (value: string) => value.replace(/[_-]/g, ' ').replace(/^./, character => character.toUpperCase())

export function invoicePath(id: string, from?: string, original = false) {
  const path = `/invoices/${encodeURIComponent(id)}${original ? '/original' : ''}`
  return from ? `${path}?${new URLSearchParams({ from })}` : path
}

const locationKey = () => window.location.pathname + window.location.search
function subscribe(listener: () => void) {
  window.addEventListener('popstate', listener)
  return () => window.removeEventListener('popstate', listener)
}

export const useLocation = () => useSyncExternalStore(subscribe, locationKey)

export function navigate(to: string, replace = false, scroll = true) {
  if (to === locationKey()) return
  window.history[replace ? 'replaceState' : 'pushState'](null, '', to)
  window.dispatchEvent(new PopStateEvent('popstate'))
  if (scroll) window.scrollTo(0, 0)
}

export function Link({ to, onClick, ...props }: Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'> & { to: string }) {
  return <a {...props} href={to} onClick={event => {
    onClick?.(event)
    if (!event.defaultPrevented && event.button === 0 && !event.metaKey && !event.ctrlKey
      && !event.altKey && !event.shiftKey && (!props.target || props.target === '_self')) {
      event.preventDefault()
      navigate(to)
    }
  }} />
}

type LoadState<T> = { key: string; data?: T; error?: string }

export function useData<T>(path: string, user: string | null, revision = 0): Omit<LoadState<T>, 'key'> {
  const key = JSON.stringify([path, user, revision])
  const [state, setState] = useState<LoadState<T>>()
  useEffect(() => {
    const controller = new AbortController()
    api<T>(path, user, { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setState({ key, data })
    }, error => {
      if (!controller.signal.aborted) setState({ key, error: errorMessage(error) })
    })
    return () => controller.abort()
  }, [key, path, user])
  return state?.key === key ? state : {}
}

export function PageTitle({ title, subtitle, children }: { title: string; subtitle?: ReactNode; children?: ReactNode }) {
  return <div className="page-heading">
    <div><h1>{title}</h1>{subtitle && <p>{subtitle}</p>}</div>
    {children && <div className="page-actions">{children}</div>}
  </div>
}

export function LoadMessage({ error }: { error?: string }) {
  return error ? <p className="notice error" role="alert">{error}</p>
    : <p className="notice" role="status">Loading…</p>
}

export function Status({ status }: { status: string }) {
  return <span className={`invoice-status status-${status.toLowerCase().replaceAll(' ', '-')}`}>{status}</span>
}

export type Column<T> = { title: string; cell: (row: T) => ReactNode; className?: string }

export function Table<T>({ rows, columns, rowKey, caption, compact = false }: {
  rows: T[]; columns: Column<T>[]; rowKey: (row: T) => string | number; caption: string; compact?: boolean
}) {
  return <div className={`table-wrap${compact ? ' compact' : ''}`} tabIndex={0} role="region" aria-label={caption}>
    <table>
      <caption className="sr-only">{caption}</caption>
      <thead><tr>{columns.map(column => <th key={column.title} className={column.className} scope="col">{column.title}</th>)}</tr></thead>
      <tbody>{rows.map(row => <tr key={rowKey(row)}>
        {columns.map(column => <td key={column.title} className={column.className}>{column.cell(row)}</td>)}
      </tr>)}</tbody>
    </table>
  </div>
}
