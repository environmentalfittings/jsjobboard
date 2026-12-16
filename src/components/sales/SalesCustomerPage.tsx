import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import logo from '../../assets/js-logo.png'
import { useSalesAccess } from '../../lib/salesAccess'
import { customerByName, emptyCustomerDetails, findCustomerIdByName, insertCustomer, loadSalesCustomers, saveCustomerDetails } from '../../lib/rfqCustomers'
import { useEmployees } from '../../hooks/useEmployees'
import { useCustomerCompany } from '../../hooks/useCustomerCompany'
import { listLegacyCertificates, signedFileUrl, uploadCustomerCertificate } from '../../lib/rfqFiles'
import { formatWhen, shipToNotice } from '../../lib/rfqForm'
import {
  BILLING_METHODS, PAYMENT_METHODS, PAYMENT_TERMS, TAX_STATUSES, US_STATES,
  buildNewCustomerPrintHtml, emptyNewCustomerPayload, loadSalesForm, newCustomerTitle,
  saveSalesForm, type NewCustomerPayload, type SalesFormStatus,
} from '../../lib/salesForms'
import { openPreviewWindow, showHtmlPreview } from '../../lib/printHtml'
import { Field, SalesBackLink, Seg } from './rfqUi'
import '../../styles/rfq.css'

function normalizeCustomer(raw: unknown): NewCustomerPayload {
  return { ...emptyNewCustomerPayload(), ...(raw && typeof raw === 'object' ? raw as Partial<NewCustomerPayload> : {}) }
}

export function SalesCustomerPage() {
  const { id } = useParams()
  const navigate = useNavigate()
  const access = useSalesAccess()
  const { employees } = useEmployees()
  const customerCompany = useCustomerCompany()
  const [payload, setPayload] = useState<NewCustomerPayload>(() => emptyNewCustomerPayload())
  const [status, setStatus] = useState<SalesFormStatus>('draft')
  const [formId, setFormId] = useState<number | null>(id ? Number(id) : null)
  const [updatedAt, setUpdatedAt] = useState<string | null>(null)
  const [savedAt, setSavedAt] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [legacy, setLegacy] = useState<string[]>([])
  const disabled = !access.canFill
  const showLegacy = Boolean(payload.jobName || payload.jobLocation || payload.adminCheck)

  useEffect(() => {
    if (!id) return
    void loadSalesForm(Number(id)).then((result) => {
      if (!result.row) return
      setPayload(normalizeCustomer(result.row.payload))
      setStatus(result.row.status)
      setFormId(result.row.id)
      setUpdatedAt(result.row.updated_at)
      setSavedAt(result.row.updated_at)
    })
  }, [id])

  useEffect(() => { void listLegacyCertificates().then(setLegacy) }, [])

  function setField<K extends keyof NewCustomerPayload>(key: K, value: NewCustomerPayload[K]) {
    setPayload((current) => ({ ...current, [key]: value }))
  }

  async function save(nextStatus: SalesFormStatus) {
    const result = await saveSalesForm({
      id: formId,
      kind: 'new_customer',
      title: newCustomerTitle(payload),
      status: nextStatus,
      payload,
      actorName: access.actorName,
      actorUserId: access.userId,
      expectedUpdatedAt: updatedAt,
    })
    if (result.conflict) {
      setError('Someone else changed this form. Reload before saving.')
      return null
    }
    if (result.error || !result.row) {
      setError(result.error ?? 'Could not save.')
      return null
    }
    setFormId(result.row.id)
    setStatus(result.row.status)
    setUpdatedAt(result.row.updated_at)
    setSavedAt(result.row.updated_at)
    if (!id) navigate(`/resources/sales/customer/${result.row.id}`, { replace: true })
    return result.row
  }

  async function submit() {
    if (!payload.billingCompany.trim() || !payload.contactName.trim()) {
      setError('Company name and contact name are required.')
      return
    }
    const tax = payload.taxStatus.toLowerCase()
    if ((tax.includes('exempt') || tax.includes('resale')) && !payload.taxCertificatePath) {
      setError('Exempt and resale need a certificate attached before submit.')
      return
    }
    setError(null)
    await save('submitted')
  }

  async function createCustomer() {
    const names = [payload.billingCompany, ...payload.previousNames.split(/\r?\n/)].map((name) => name.trim()).filter(Boolean)
    const reps = new Map(employees.map((employee) => [employee.id, employee.full_name]))
    const loaded = await loadSalesCustomers(reps)
    for (const name of names) {
      const existing = customerByName(loaded.customers, name)
      if (existing) {
        setError(`${name} is already a customer${existing.name === name ? '' : ` (${existing.name})`}.`)
        return
      }
      if (await findCustomerIdByName(name)) {
        setError(`${name} is already a customer.`)
        return
      }
    }
    const rep = employees.find((employee) => employee.full_name === payload.jsRep)
    const created = await insertCustomer(payload.billingCompany.trim(), rep?.id ?? null, customerCompany.companyId)
    if (!created.id) {
      setError(created.error ?? 'Could not add the customer.')
      return
    }
    const details = emptyCustomerDetails(created.id)
    details.bill_street = payload.billingAddress
    details.bill_suite = payload.billingSuite
    details.bill_city = payload.billingCity
    details.bill_state = payload.billingState
    details.bill_zip = payload.billingZip
    details.ship_street = payload.shipSameAsBilling ? payload.billingAddress : payload.shipAddress
    details.ship_suite = payload.shipSameAsBilling ? payload.billingSuite : payload.shipSuite
    details.ship_city = payload.shipSameAsBilling ? payload.billingCity : payload.shipCity
    details.ship_state = payload.shipSameAsBilling ? payload.billingState : payload.shipState
    details.ship_zip = payload.shipSameAsBilling ? payload.billingZip : payload.shipZip
    details.phone = payload.phone
    details.email = payload.email
    details.attention = payload.contactName
    details.previous_names = payload.previousNames.split(/\r?\n/).map((name) => name.trim()).filter(Boolean)
    details.tax_status = payload.taxStatus
    details.tax_number = payload.taxNumber
    details.rep_employee_id = rep?.id ?? null
    details.contacts = [{ name: payload.contactName, jobTitle: payload.contactTitle, email: payload.email, phone: payload.phone }]
    if (payload.apContactName.trim()) {
      details.contacts.push({ name: payload.apContactName, jobTitle: 'Accounts payable', email: payload.apEmail, phone: payload.apPhone })
    }
    const detailError = await saveCustomerDetails(details, access.actorName, true)
    if (detailError) {
      setError(detailError)
      return
    }
    const next = { ...payload, customerRecordId: created.id }
    setPayload(next)
    await saveSalesForm({
      id: formId,
      kind: 'new_customer',
      title: newCustomerTitle(next),
      status: 'done',
      payload: next,
      actorName: access.actorName,
      actorUserId: access.userId,
      expectedUpdatedAt: updatedAt,
    })
    setStatus('done')
  }

  const ship = payload.shipSameAsBilling
  const shipNotice = shipToNotice(
    { street: payload.billingAddress, city: payload.billingCity, state: payload.billingState, zip: payload.billingZip },
    { street: payload.shipAddress, city: payload.shipCity, state: payload.shipState, zip: payload.shipZip },
    payload.shipSameAsBilling,
  )
  return (
    <div className="rfq">
      <div className="main" style={{ maxWidth: 900, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div className="spread">
          <div>
            <SalesBackLink onSave={async () => Boolean(await save(status))} />
            <div className="row"><h1>New customer</h1><span className="chip">{status}</span></div>
          </div>
          <div className="row">
            <span className="mut">{savedAt ? `Saved ${formatWhen(savedAt)}` : ''}</span>
            <button type="button" className="btn" onClick={() => {
              const preview = openPreviewWindow()
              const html = buildNewCustomerPrintHtml(payload).replace('<h1>New Customer Form</h1>', `<img src="${logo}" alt="J-S Valve" style="height:48px"><h1>New Customer Form</h1>`)
              showHtmlPreview(html, preview)
            }}>Print</button>
            <button type="button" className="btn" disabled={disabled} onClick={() => void save(status)}>Save draft</button>
            <button type="button" className="btn p" disabled={disabled} onClick={() => void submit()}>Submit</button>
          </div>
        </div>
        {error ? <p className="banner bad">{error}</p> : null}
        <section className="card">
          <h2>Who are they</h2>
          <div className="grid">
            <Field id="co" label="Company name" value={payload.billingCompany} disabled={disabled} onChange={(value) => setField('billingCompany', value)} />
            <Field id="contact" label="Contact name" value={payload.contactName} disabled={disabled} onChange={(value) => setField('contactName', value)} />
            <Field id="title" label="Contact title" value={payload.contactTitle} disabled={disabled} onChange={(value) => setField('contactTitle', value)} />
            <Field id="phone" label="Phone" value={payload.phone} disabled={disabled} onChange={(value) => setField('phone', value)} />
            <Field id="email" label="Email" value={payload.email} disabled={disabled} onChange={(value) => setField('email', value)} />
            <Field id="date" label="Date" type="date" need={false} value={payload.date} disabled={disabled} onChange={(value) => setField('date', value)} />
            <Field id="previous" label="Other names used in previous years" textarea wide value={payload.previousNames} disabled={disabled} need={false} onChange={(value) => setField('previousNames', value)} />
          </div>
        </section>
        <section className="card">
          <h2>Billing</h2>
          <div className="grid">
            <Field id="street" label="Street" wide value={payload.billingAddress} disabled={disabled} onChange={(value) => setField('billingAddress', value)} />
            <Field id="suite" label="Suite, unit, building, or floor" value={payload.billingSuite} disabled={disabled} need={false} onChange={(value) => setField('billingSuite', value)} />
            <Field id="city" label="City" value={payload.billingCity} disabled={disabled} onChange={(value) => setField('billingCity', value)} />
            <Field id="state" label="State" value={payload.billingState} options={[...US_STATES]} disabled={disabled} onChange={(value) => setField('billingState', value)} />
            <Field id="zip" label="ZIP" value={payload.billingZip} disabled={disabled} onChange={(value) => setField('billingZip', value)} />
            <Field id="ap" label="Accounts payable contact" value={payload.apContactName} disabled={disabled} need={false} onChange={(value) => setField('apContactName', value)} />
            <Field id="apPhone" label="AP phone" value={payload.apPhone} disabled={disabled} need={false} onChange={(value) => setField('apPhone', value)} />
            <Field id="apEmail" label="AP email" value={payload.apEmail} disabled={disabled} need={false} onChange={(value) => setField('apEmail', value)} />
            <Field id="billMethod" label="Preferred billing method" value={payload.billingMethod} options={BILLING_METHODS} disabled={disabled} need={false} onChange={(value) => setField('billingMethod', value)} />
            <Field id="payMethod" label="Preferred payment method" value={payload.paymentMethod} options={PAYMENT_METHODS} disabled={disabled} need={false} onChange={(value) => setField('paymentMethod', value)} />
            <Field id="terms" label="Payment terms" value={payload.paymentTerms} options={PAYMENT_TERMS} disabled={disabled} need={false} onChange={(value) => setField('paymentTerms', value)} />
          </div>
        </section>
        <section className="card">
          <h2>Tax</h2>
          <Seg name="tax" label="Tax status" value={payload.taxStatus} options={TAX_STATUSES} disabled={disabled} onChange={(value) => setField('taxStatus', value)} />
          <Field id="taxNo" label="Tax number" value={payload.taxNumber} disabled={disabled} need={false} onChange={(value) => setField('taxNumber', value)} />
          <p className="mut">Exempt and resale need a certificate before submit.</p>
          <input type="file" disabled={disabled || !formId} onChange={(event) => {
            const file = event.target.files?.[0]
            if (!file || !formId) return
            void uploadCustomerCertificate(formId, file).then((result) => {
              if (result.error) setError(result.error)
              else setPayload((current) => ({ ...current, taxCertificateName: file.name, taxCertificatePath: result.path }))
            })
          }} />
          {!formId ? <p className="mut">Save the draft once, then attach the certificate.</p> : null}
          {payload.taxCertificatePath ? <button type="button" className="btn" onClick={() => void signedFileUrl(payload.taxCertificatePath).then((url) => { if (url) window.open(url, '_blank', 'noopener') })}>{payload.taxCertificateName || 'Open certificate'}</button> : null}
          {legacy.length ? <p className="mut">Certificates already in the old folder: {legacy.join(', ')}. They stay there. Attach a new copy here to move one.</p> : null}
        </section>
        <section className="card">
          <h2>Ship to</h2>
          {shipNotice === 'different' ? <p className="banner">Shipping address is different</p> : null}
          {shipNotice === 'incomplete' ? <p className="banner">Address incomplete</p> : null}
          <label className="row"><input type="checkbox" checked={payload.shipSameAsBilling} disabled={disabled} onChange={(event) => setField('shipSameAsBilling', event.target.checked)} /> Same as the billing address</label>
          {ship ? null : (
            <div className="grid">
              <Field id="shipStreet" label="Street" wide value={payload.shipAddress} disabled={disabled} onChange={(value) => setField('shipAddress', value)} />
              <Field id="shipSuite" label="Suite, unit, building, or floor" value={payload.shipSuite} disabled={disabled} need={false} onChange={(value) => setField('shipSuite', value)} />
              <Field id="shipCity" label="City" value={payload.shipCity} disabled={disabled} onChange={(value) => setField('shipCity', value)} />
              <Field id="shipState" label="State" value={payload.shipState} options={[...US_STATES]} disabled={disabled} onChange={(value) => setField('shipState', value)} />
              <Field id="shipZip" label="ZIP" value={payload.shipZip} disabled={disabled} onChange={(value) => setField('shipZip', value)} />
            </div>
          )}
        </section>
        {showLegacy ? (
          <section className="card">
            <h2>Older form fields</h2>
            <Field id="jobName" label="Job name" need={false} value={payload.jobName} disabled={disabled} onChange={(value) => setField('jobName', value)} />
            <Field id="jobLocation" label="Job location" need={false} value={payload.jobLocation} disabled={disabled} onChange={(value) => setField('jobLocation', value)} />
            <Field id="adminCheck" label="Check one" need={false} value={payload.adminCheck} disabled={disabled} onChange={(value) => setField('adminCheck', value)} />
          </section>
        ) : null}
        {access.canCreateCustomer ? (
          <section className="card">
            <h2>JS office use</h2>
            <Field id="jsRep" label="JS rep" value={payload.jsRep} options={access.reps} disabled={disabled} need={false} onChange={(value) => setField('jsRep', value)} />
            <Field id="adminNotes" label="Notes" textarea need={false} value={payload.adminNotes} disabled={disabled} onChange={(value) => setField('adminNotes', value)} />
            {status === 'submitted' && !payload.customerRecordId ? <button type="button" className="btn p" onClick={() => void createCustomer()}>Create customer</button> : null}
            {payload.customerRecordId ? <p className="chip ok">Customer created</p> : null}
          </section>
        ) : null}
      </div>
    </div>
  )
}
