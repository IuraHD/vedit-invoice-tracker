import { useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { api, ApiError, errorMessage } from './api'
import type { DemoUser, Invoice, Options } from './api'
import { invoicePath, Link, LoadMessage, navigate, PageTitle, useData } from './common'

const fields = {
  invoice_number: 'Invoice number',
  invoice_date: 'Invoice date',
  supplier: 'Supplier',
  gross_amount: 'Gross amount (£)',
  po_number: 'Purchase order number',
  site: 'Site',
  spend_category: 'Spend category',
  original: 'Original invoice',
}

type FieldName = keyof typeof fields
const moneyPattern = /^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/
const localProcess = 'For invoices of £10,000 or less, use the standard local process.'

function Field({ name, error, children }: { name: FieldName; error?: string; children: (description: string | undefined) => ReactNode }) {
  const errorId = error ? `${name}-error` : undefined
  return <div className="field">
    <label htmlFor={name}>{fields[name]}</label>
    {children(errorId)}
    {error && <p className="field-error" id={errorId}>{error}</p>}
  </div>
}

export function Intake({ user }: { user: DemoUser }) {
  const { data: options, error: optionsError } = useData<Options>('/options', user.id)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [submitError, setSubmitError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const form = event.currentTarget
    const body = new FormData(form)
    const errors: Record<string, string> = {}
    setSubmitError('')

    for (const name of Object.keys(fields) as FieldName[]) {
      const value = body.get(name)
      if (typeof value === 'string' ? value.trim() === '' : !value?.name || value.size === 0) {
        errors[name] = `${fields[name]} is required.`
      }
    }
    const gross = String(body.get('gross_amount') ?? '').trim()
    if (gross && !moneyPattern.test(gross)) {
      errors.gross_amount = 'Enter a valid GBP amount with up to two decimal places.'
    } else if (gross && Number(gross.replaceAll(',', '')) <= 10000) {
      errors.gross_amount = localProcess
    }
    if (Object.keys(errors).length) {
      setFieldErrors(errors)
      const first = form.elements.namedItem(Object.keys(errors)[0])
      if (first instanceof HTMLElement) first.focus()
      return
    }
    body.set('gross_amount', gross.replaceAll(',', ''))
    setFieldErrors({})
    setBusy(true)
    try {
      const invoice = await api<Invoice>('/invoices', user.id, { method: 'POST', body })
      navigate(invoicePath(invoice.invoice_id, '/register'), true)
    } catch (error) {
      if (error instanceof ApiError && Object.keys(error.fields).length) {
        setFieldErrors(error.fields)
        const first = form.elements.namedItem(Object.keys(error.fields)[0])
        if (first instanceof HTMLElement) first.focus()
      } else {
        setSubmitError(errorMessage(error))
      }
    } finally {
      setBusy(false)
    }
  }

  const props = (name: FieldName, description: string | undefined) => ({
    id: name, name, required: true, 'aria-invalid': Boolean(description), 'aria-describedby': description,
  })
  const textField = (name: FieldName, extra: { placeholder?: string; type?: string; inputMode?: 'decimal'; list?: string } = {}) =>
    <Field name={name} error={fieldErrors[name]}>{description => <input {...props(name, description)} {...extra} />}</Field>
  const selectField = (name: FieldName, values: string[]) =>
    <Field name={name} error={fieldErrors[name]}>{description => <select {...props(name, description)} defaultValue="">
      <option value="">Select {name === 'site' ? 'a site' : 'a spend category'}</option>
      {values.map(value => <option key={value}>{value}</option>)}
    </select>}</Field>

  return <>
    <PageTitle title="Log an invoice" subtitle="Accounts Payable logs supplier invoices above £10,000. All eight fields are required." />
    {user.role !== 'ap' ? <>
      <p className="notice">Switch to Priya Chandra or Ben Osei to log an invoice.</p>
      <Link className="button secondary" to="/register">Back to register</Link>
    </> : !options ? <LoadMessage error={optionsError} /> : <form noValidate onSubmit={submit}>
      <div className="intake-grid">
        {textField('invoice_number', { placeholder: 'Enter invoice number' })}
        {textField('invoice_date', { type: 'date' })}
        {textField('supplier', { placeholder: 'Enter supplier name', list: 'supplier-list' })}
        <datalist id="supplier-list">{options.suppliers.map(supplier => <option key={supplier} value={supplier} />)}</datalist>
        {textField('gross_amount', { type: 'text', inputMode: 'decimal', placeholder: '0.00' })}
        {textField('po_number', { placeholder: 'Enter purchase order number' })}
        {selectField('site', options.sites)}
        {selectField('spend_category', options.spend_categories)}
        <Field name="original" error={fieldErrors.original}>{description => <input {...props('original', description)} type="file" />}</Field>
      </div>
      <div className="form-help"><strong>Approval threshold</strong><p>{localProcess}</p></div>
      {submitError && <p className="notice error" role="alert">{submitError}</p>}
      <div className="form-actions">
        <button className="button primary" disabled={busy}>{busy ? 'Submitting…' : 'Submit invoice'}</button>
        <Link className="button secondary" to="/register">Cancel</Link>
      </div>
    </form>}
  </>
}
