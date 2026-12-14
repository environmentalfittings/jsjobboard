import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useToast } from './ToastNotification'
import { openPreviewWindow, showHtmlPreview } from '../lib/printHtml'
import { RFQ_OEMS } from '../lib/rfqOems'
import {
  BILLING_METHODS,
  JS_REPS,
  PAYMENT_METHODS,
  PAYMENT_TERMS,
  RFQ_AC_DC,
  RFQ_ACTUATOR_TYPES,
  RFQ_ASME,
  RFQ_BONNET,
  RFQ_CALIBRATION,
  RFQ_CLASSES,
  RFQ_DELIVERY,
  RFQ_END_TYPES,
  RFQ_FAIL_MODES,
  RFQ_JOB_TYPES,
  RFQ_MACHINING,
  RFQ_MANUAL_AUTO,
  RFQ_OLD_PARTS,
  RFQ_PARTS_BY,
  RFQ_PARTS_TYPES,
  RFQ_PREVISIT,
  RFQ_PRICING,
  RFQ_SCHEDULES,
  RFQ_SCREENING,
  RFQ_SERVICE_TYPES,
  RFQ_SIZES,
  RFQ_SPECIAL_EQUIPMENT,
  RFQ_SUBMITTERS,
  RFQ_SYSTEMS,
  RFQ_TAG_PIC,
  RFQ_TRIM_KIT,
  RFQ_TRIM_QUOTE,
  RFQ_VALVE_TYPES,
  RFQ_WORK_SCOPES,
  RFQ_YES_NO,
  TAX_STATUSES,
  US_STATES,
  addDaysIso,
  buildNewCustomerPrintHtml,
  buildRfqPrintHtml,
  emptyActuatorLine,
  emptyNewCustomerPayload,
  emptyPartLine,
  emptyQuoteValve,
  emptyRfqPayload,
  emptyValveLine,
  isFieldJobType,
  lastDayLabel,
  loadSalesCustomerNames,
  loadSalesForms,
  newCustomerTitle,
  rfqTitle,
  salesFormMissingTable,
  saveSalesForm,
  uploadSalesTaxCertificate,
  type NewCustomerPayload,
  type RfqActuatorLine,
  type RfqPartLine,
  type RfqPayload,
  type RfqQuoteValve,
  type RfqValveLine,
  type SalesFormKind,
  type SalesFormRow,
  type SalesFormStatus,
} from '../lib/salesForms'

type SalesFormsPanelProps = {
  canFill: boolean
  canEditAdmin: boolean
  actorName: string
  actorUserId: string | null
}

const RFQ_DRAFT_KEY = 'jsjb-sales-rfq-draft'
const CUSTOMER_DRAFT_KEY = 'jsjb-sales-customer-draft'

function readDraft<T>(key: string): T | null {
  try {
    const raw = window.localStorage.getItem(key)
    if (!raw) return null
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

function writeDraft(key: string, value: unknown) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Browser storage can be unavailable.
  }
}

function clearDraft(key: string) {
  try {
    window.localStorage.removeItem(key)
  } catch {
    // Ignore storage failures.
  }
}

function SelectField({
  label,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string
  value: string
  options: readonly string[]
  onChange: (value: string) => void
  disabled?: boolean
}) {
  const choices = value && !options.some((option) => option === value) ? [value, ...options] : options
  return (
    <label>
      <span>{label}</span>
      <select value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
        <option value="">Select</option>
        {choices.map((option) => (
          <option key={option} value={option}>{option}</option>
        ))}
      </select>
    </label>
  )
}

function LineCard({
  title,
  canRemove,
  onRemove,
  children,
}: {
  title: string
  canRemove: boolean
  onRemove: () => void
  children: ReactNode
}) {
  return (
    <article className="sales-line-card">
      <header>
        <strong>{title}</strong>
        {canRemove ? (
          <button type="button" className="sales-remove" onClick={onRemove}>Remove</button>
        ) : null}
      </header>
      <div className="sales-form-grid">{children}</div>
    </article>
  )
}

function TextField({
  label,
  value,
  onChange,
  type = 'text',
  disabled,
  list,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  type?: string
  disabled?: boolean
  list?: string
}) {
  return (
    <label>
      <span>{label}</span>
      <input
        type={type}
        value={value}
        list={list}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  )
}

export function SalesFormsPanel({ canFill, canEditAdmin, actorName, actorUserId }: SalesFormsPanelProps) {
  const { showToast } = useToast()
  const [view, setView] = useState<'home' | SalesFormKind>('home')
  const [rows, setRows] = useState<SalesFormRow[]>([])
  const [loading, setLoading] = useState(true)
  const [tableMissing, setTableMissing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [editingId, setEditingId] = useState<number | null>(null)
  const [customerNames, setCustomerNames] = useState<string[]>([])
  const [rfq, setRfq] = useState<RfqPayload>(() => emptyRfqPayload(actorName))
  const [customer, setCustomer] = useState<NewCustomerPayload>(() => emptyNewCustomerPayload())
  const [restoredDraft, setRestoredDraft] = useState('')

  const submitterOptions = useMemo(() => {
    const names = [...RFQ_SUBMITTERS]
    if (actorName && !names.some((name) => name.toLowerCase() === actorName.toLowerCase())) {
      names.unshift(actorName)
    }
    return names
  }, [actorName])

  const refresh = async () => {
    setLoading(true)
    const result = await loadSalesForms()
    setLoading(false)
    if (result.error) {
      setTableMissing(salesFormMissingTable(result.error))
      if (!salesFormMissingTable(result.error)) showToast(`Could not load saved sales forms: ${result.error}`)
      setRows([])
      return
    }
    setTableMissing(false)
    setRows(result.rows)
  }

  useEffect(() => {
    void refresh()
    void loadSalesCustomerNames().then(setCustomerNames)
  }, [])

  useEffect(() => {
    if (view !== 'rfq' || editingId) return
    writeDraft(RFQ_DRAFT_KEY, rfq)
  }, [rfq, view, editingId])

  useEffect(() => {
    if (view !== 'new_customer' || editingId) return
    writeDraft(CUSTOMER_DRAFT_KEY, customer)
  }, [customer, view, editingId])

  const openNew = (kind: SalesFormKind) => {
    setEditingId(null)
    setRestoredDraft('')
    if (kind === 'rfq') {
      const draft = readDraft<RfqPayload>(RFQ_DRAFT_KEY)
      if (draft?.customerName || draft?.siteName || draft?.jobType) {
        setRfq({ ...emptyRfqPayload(actorName), ...draft })
        setRestoredDraft('Restored the unsaved RFQ draft from this browser.')
      } else {
        setRfq(emptyRfqPayload(actorName))
      }
    } else {
      const draft = readDraft<NewCustomerPayload>(CUSTOMER_DRAFT_KEY)
      if (draft?.billingCompany || draft?.jobName || draft?.contactName) {
        setCustomer({ ...emptyNewCustomerPayload(), ...draft })
        setRestoredDraft('Restored the unsaved new customer draft from this browser.')
      } else {
        setCustomer(emptyNewCustomerPayload())
      }
    }
    setView(kind)
  }

  const openSaved = (row: SalesFormRow) => {
    setEditingId(row.id)
    setRestoredDraft('')
    if (row.form_kind === 'rfq') {
      setRfq({ ...emptyRfqPayload(actorName), ...(row.payload as RfqPayload) })
    } else {
      setCustomer({ ...emptyNewCustomerPayload(), ...(row.payload as NewCustomerPayload) })
    }
    setView(row.form_kind)
  }

  const setRfqField = <K extends keyof RfqPayload>(key: K, value: RfqPayload[K]) => {
    setRfq((current) => {
      const next = { ...current, [key]: value }
      if (key === 'jobType' && typeof value === 'string' && !isFieldJobType(value) && value) {
        if (!next.billing) next.billing = 'Fixed'
        if (!next.safetyHours) next.safetyHours = '0'
        if (!next.screening) next.screening = 'NONE'
        if (!next.preVisit) next.preVisit = 'N/A'
        if (!next.specialEquipment) next.specialEquipment = 'N/A'
        if (!next.crane) next.crane = 'N/A'
        if (!next.scaffold) next.scaffold = 'N/A'
        if (!next.rigPoints) next.rigPoints = 'N/A'
        if (!next.machining && value === 'Shop Repair') next.machining = 'JS shop'
        if (!next.calibrations) next.calibrations = 'N/A'
      }
      if (key === 'dateSubmitted' && typeof value === 'string' && !current.requiredQuoteDate) {
        next.requiredQuoteDate = addDaysIso(value, 7)
      }
      if (key === 'rep' && typeof value === 'string' && !current.partsRep) next.partsRep = value
      if (key === 'competitivePricing' && typeof value === 'string' && !current.partsCompetitive) {
        next.partsCompetitive = value
      }
      if (key === 'lastDay' && typeof value === 'string' && !current.partsRequestedDelivery) {
        next.partsRequestedDelivery = value
      }
      return next
    })
  }

  const updateValve = (index: number, key: keyof RfqValveLine, value: string) => {
    setRfq((current) => ({
      ...current,
      valves: current.valves.map((line, lineIndex) => (lineIndex === index ? { ...line, [key]: value } : line)),
    }))
  }

  const updateQuoteValve = (index: number, key: keyof RfqQuoteValve, value: string) => {
    setRfq((current) => ({
      ...current,
      quoteValves: current.quoteValves.map((line, lineIndex) => (lineIndex === index ? { ...line, [key]: value } : line)),
    }))
  }

  const updateActuator = (index: number, key: keyof RfqActuatorLine, value: string) => {
    setRfq((current) => ({
      ...current,
      actuators: current.actuators.map((line, lineIndex) => (lineIndex === index ? { ...line, [key]: value } : line)),
    }))
  }

  const updatePart = (index: number, key: keyof RfqPartLine, value: string) => {
    setRfq((current) => ({
      ...current,
      parts: current.parts.map((line, lineIndex) => (lineIndex === index ? { ...line, [key]: value } : line)),
    }))
  }

  const printCurrent = () => {
    const preview = openPreviewWindow()
    const html = view === 'rfq' ? buildRfqPrintHtml(rfq) : buildNewCustomerPrintHtml(customer)
    showHtmlPreview(html, preview)
  }

  const saveCurrent = async (status: SalesFormStatus) => {
    if (!canFill) {
      showToast('This login can view sales forms. Saving is for sales and shop staff.')
      return
    }
    const kind = view === 'rfq' ? 'rfq' : 'new_customer'
    const title = kind === 'rfq' ? rfqTitle(rfq) : newCustomerTitle(customer)
    if (kind === 'rfq' && !rfq.customerName.trim() && !rfq.siteName.trim()) {
      showToast('Enter the customer billing name or site name before saving the RFQ.')
      return
    }
    if (kind === 'new_customer' && !customer.billingCompany.trim() && !customer.jobName.trim()) {
      showToast('Enter the billing company or job name before saving the new customer form.')
      return
    }
    setSaving(true)
    const result = await saveSalesForm({
      id: editingId,
      kind,
      title,
      status,
      payload: kind === 'rfq' ? rfq : customer,
      actorName,
      actorUserId,
    })
    setSaving(false)
    if (result.error) {
      if (salesFormMissingTable(result.error)) {
        setTableMissing(true)
        showToast('The form is still filled in. Run the sales forms SQL, then save again.')
      } else {
        showToast(`Could not save: ${result.error}`)
      }
      return
    }
    if (result.row) setEditingId(result.row.id)
    clearDraft(kind === 'rfq' ? RFQ_DRAFT_KEY : CUSTOMER_DRAFT_KEY)
    showToast(status === 'submitted' ? 'Sales form submitted.' : 'Sales form saved.')
    void refresh()
  }

  const onTaxFile = async (file: File | null) => {
    if (!file || !canFill) return
    setCustomer((current) => ({ ...current, taxCertificateName: file.name }))
    const uploaded = await uploadSalesTaxCertificate(file)
    if (uploaded.error) {
      showToast(`Certificate name saved. File upload did not finish: ${uploaded.error}`)
      return
    }
    setCustomer((current) => ({ ...current, taxCertificateName: file.name, taxCertificatePath: uploaded.path }))
  }

  if (view === 'home') {
    return (
      <section className="dashboard-panel resources-panel">
        <div className="resources-module-header">
          <div>
            <h3 className="resources-module-title">Sales</h3>
            <p className="placeholder-copy resources-hint">
              Two forms for salespeople: the service and parts RFQ, and the new customer form.
            </p>
          </div>
        </div>
        {tableMissing ? (
          <p className="placeholder-copy">
            Saved copies need the sales forms table. You can still fill and print both forms now.
          </p>
        ) : null}
        <div className="sales-form-cards">
          <button type="button" className="sales-form-card" onClick={() => openNew('rfq')}>
            <strong>RFQ</strong>
            <span>F-0001 Service RFQ and F-0110 Parts RFQ. Customer, job, valves, parts, and quote notes.</span>
          </button>
          <button type="button" className="sales-form-card" onClick={() => openNew('new_customer')}>
            <strong>New Customer Form</strong>
            <span>Job contact, billing, accounts payable, tax, ship-to, and JS admin lines.</span>
          </button>
        </div>
        <h4 className="sales-saved-title">Saved forms</h4>
        {loading ? <p className="placeholder-copy">Loading saved forms…</p> : null}
        {!loading && rows.length === 0 ? (
          <p className="placeholder-copy">No saved sales forms yet.</p>
        ) : null}
        <div className="sales-saved-list">
          {rows.map((row) => (
            <button key={row.id} type="button" className="sales-saved-row" onClick={() => openSaved(row)}>
              <strong>{row.title || (row.form_kind === 'rfq' ? 'RFQ' : 'New Customer Form')}</strong>
              <span>
                {row.form_kind === 'rfq' ? 'RFQ' : 'New Customer Form'} · {row.status} · {row.updated_by_name || row.created_by_name || 'Unknown'} · {new Date(row.updated_at).toLocaleString()}
              </span>
            </button>
          ))}
        </div>
      </section>
    )
  }

  return (
    <section className="dashboard-panel resources-panel sales-form-panel">
      <div className="resources-module-header">
        <div>
          <h3 className="resources-module-title">{view === 'rfq' ? 'RFQ' : 'New Customer Form'}</h3>
          <p className="placeholder-copy resources-hint">
            {view === 'rfq'
              ? 'F-0001 Service RFQ, version 8.1, plus the F-0110 parts page.'
              : 'New customer setup. The scanned draft left some lines unlabeled, so those lines follow the headings on the form.'}
          </p>
        </div>
        <button type="button" className="button-secondary" onClick={() => setView('home')}>
          Back to Sales
        </button>
      </div>
      {restoredDraft ? <p className="placeholder-copy">{restoredDraft}</p> : null}
      {!canFill ? <p className="placeholder-copy">This login can review and print. Filling and saving are for sales and shop staff.</p> : null}

      {view === 'rfq' ? (
        <form className="sales-form" onSubmit={(event) => event.preventDefault()}>
          <h4>Request for Service Quote (Service RFQ) · F-0001 · Version 8.1</h4>
          <div className="sales-form-grid">
            <TextField label="First possible day of work?" type="date" value={rfq.firstDay} disabled={!canFill} onChange={(value) => setRfqField('firstDay', value)} />
            <TextField label="Time (if applicable)" type="time" value={rfq.firstTime} disabled={!canFill} onChange={(value) => setRfqField('firstTime', value)} />
            <TextField label={lastDayLabel(rfq.jobType)} type="date" value={rfq.lastDay} disabled={!canFill} onChange={(value) => setRfqField('lastDay', value)} />
            <TextField label="Time (if applicable)" type="time" value={rfq.lastTime} disabled={!canFill} onChange={(value) => setRfqField('lastTime', value)} />
            <TextField label="Required Quote Date" type="date" value={rfq.requiredQuoteDate} disabled={!canFill} onChange={(value) => setRfqField('requiredQuoteDate', value)} />
            <TextField label="Site outage start date" type="date" value={rfq.outageStart} disabled={!canFill} onChange={(value) => setRfqField('outageStart', value)} />
            <TextField label="Outage stop date" type="date" value={rfq.outageStop} disabled={!canFill} onChange={(value) => setRfqField('outageStop', value)} />
            <SelectField label="Old Parts" value={rfq.oldParts} options={RFQ_OLD_PARTS} disabled={!canFill} onChange={(value) => setRfqField('oldParts', value)} />
            <SelectField label="JS Rep" value={rfq.rep} options={JS_REPS} disabled={!canFill} onChange={(value) => setRfqField('rep', value)} />
            <SelectField label="Competitive Pricing" value={rfq.competitivePricing} options={RFQ_PRICING} disabled={!canFill} onChange={(value) => setRfqField('competitivePricing', value)} />
            <SelectField label="Billing" value={rfq.billing} options={RFQ_PRICING} disabled={!canFill} onChange={(value) => setRfqField('billing', value)} />
            {customerNames.length > 0 ? (
              <SelectField label="Customer Billing Info" value={rfq.customerName} options={customerNames} disabled={!canFill} onChange={(value) => setRfqField('customerName', value)} />
            ) : (
              <TextField label="Customer Billing Info" value={rfq.customerName} disabled={!canFill} onChange={(value) => setRfqField('customerName', value)} />
            )}
            <TextField label="Acc Mgr" value={rfq.accountManager} disabled={!canFill} onChange={(value) => setRfqField('accountManager', value)} />
            <TextField label="Site Name (Shipping)" value={rfq.siteName} disabled={!canFill} onChange={(value) => setRfqField('siteName', value)} />
            <TextField label="Street (Shipping)" value={rfq.street} disabled={!canFill} onChange={(value) => setRfqField('street', value)} />
            <TextField label="City" value={rfq.city} disabled={!canFill} onChange={(value) => setRfqField('city', value)} />
            <SelectField label="State" value={rfq.state} options={US_STATES} disabled={!canFill} onChange={(value) => setRfqField('state', value)} />
            <TextField label="Zip" value={rfq.zip} disabled={!canFill} onChange={(value) => setRfqField('zip', value)} />
            <TextField label="Customer Contact Name" value={rfq.contactName} disabled={!canFill} onChange={(value) => setRfqField('contactName', value)} />
            <TextField label="Contact's Job Title" value={rfq.jobTitle} disabled={!canFill} onChange={(value) => setRfqField('jobTitle', value)} />
            <TextField label="Email" type="email" value={rfq.email} disabled={!canFill} onChange={(value) => setRfqField('email', value)} />
            <TextField label="Phone" value={rfq.phone} disabled={!canFill} onChange={(value) => setRfqField('phone', value)} />
            <SelectField label="Parts Delivery" value={rfq.partsDelivery} options={RFQ_DELIVERY} disabled={!canFill} onChange={(value) => setRfqField('partsDelivery', value)} />
          </div>

          <h4>Job Details / Everything must be filled in for quote</h4>
          <div className="sales-form-grid">
            <SelectField label="Job Type" value={rfq.jobType} options={RFQ_JOB_TYPES} disabled={!canFill} onChange={(value) => setRfqField('jobType', value)} />
            <TextField label="Est HRS Safety Training" value={rfq.safetyHours} disabled={!canFill} onChange={(value) => setRfqField('safetyHours', value)} />
            <SelectField label="Reqd Screening?" value={rfq.screening} options={RFQ_SCREENING} disabled={!canFill} onChange={(value) => setRfqField('screening', value)} />
            <SelectField label="Misc Pre-Visit requirements" value={rfq.preVisit} options={[...RFQ_PREVISIT, 'N/A']} disabled={!canFill} onChange={(value) => setRfqField('preVisit', value)} />
            <SelectField label="Special Equipment" value={rfq.specialEquipment} options={[...RFQ_SPECIAL_EQUIPMENT, 'N/A']} disabled={!canFill} onChange={(value) => setRfqField('specialEquipment', value)} />
            <SelectField label="Crane" value={rfq.crane} options={[...RFQ_YES_NO, 'N/A']} disabled={!canFill} onChange={(value) => setRfqField('crane', value)} />
            <SelectField label="Scaffold" value={rfq.scaffold} options={[...RFQ_YES_NO, 'N/A']} disabled={!canFill} onChange={(value) => setRfqField('scaffold', value)} />
            <SelectField label="Rig Points" value={rfq.rigPoints} options={[...RFQ_YES_NO, 'N/A']} disabled={!canFill} onChange={(value) => setRfqField('rigPoints', value)} />
            <SelectField label="Available Machining" value={rfq.machining} options={RFQ_MACHINING} disabled={!canFill} onChange={(value) => setRfqField('machining', value)} />
            <SelectField label="Calibrations" value={rfq.calibrations} options={RFQ_CALIBRATION} disabled={!canFill} onChange={(value) => setRfqField('calibrations', value)} />
          </div>

          <div className="sales-line-head">
            <h4>Valves</h4>
            {canFill ? <button type="button" className="button-secondary" onClick={() => setRfq((current) => ({ ...current, valves: [...current.valves, emptyValveLine()] }))}>Add valve</button> : null}
          </div>
          {rfq.valves.length === 0 ? <p className="placeholder-copy">No valves yet.</p> : null}
          <div className="sales-line-list">
            {rfq.valves.map((line, index) => (
              <LineCard
                key={`valve-${index}`}
                title={`Valve ${index + 1}${line.plantId ? ` · ${line.plantId}` : ''}`}
                canRemove={canFill}
                onRemove={() => setRfq((current) => ({ ...current, valves: current.valves.filter((_, lineIndex) => lineIndex !== index) }))}
              >
                <TextField label="Plant ID (Tag #)" value={line.plantId} disabled={!canFill} onChange={(value) => updateValve(index, 'plantId', value)} />
                <SelectField label="Valve Size" value={line.size} options={RFQ_SIZES} disabled={!canFill} onChange={(value) => updateValve(index, 'size', value)} />
                <SelectField label="Valve Class" value={line.valveClass} options={RFQ_CLASSES} disabled={!canFill} onChange={(value) => updateValve(index, 'valveClass', value)} />
                <SelectField label="Type" value={line.type} options={RFQ_VALVE_TYPES} disabled={!canFill} onChange={(value) => updateValve(index, 'type', value)} />
                <SelectField label="OEM" value={line.oem} options={RFQ_OEMS} disabled={!canFill} onChange={(value) => updateValve(index, 'oem', value)} />
                <TextField label="Model" value={line.model} disabled={!canFill} onChange={(value) => updateValve(index, 'model', value)} />
                <TextField label="OEM SN" value={line.serial} disabled={!canFill} onChange={(value) => updateValve(index, 'serial', value)} />
                <TextField label="Valve APPLICATION" value={line.application} disabled={!canFill} onChange={(value) => updateValve(index, 'application', value)} />
                <SelectField label="System" value={line.system} options={RFQ_SYSTEMS} disabled={!canFill} onChange={(value) => updateValve(index, 'system', value)} />
                <TextField label="Unit" value={line.unit} disabled={!canFill} onChange={(value) => updateValve(index, 'unit', value)} />
                <SelectField label="Parts by" value={line.partsBy} options={RFQ_PARTS_BY} disabled={!canFill} onChange={(value) => updateValve(index, 'partsBy', value)} />
                <SelectField label="Work Scope" value={line.workScope} options={RFQ_WORK_SCOPES} disabled={!canFill} onChange={(value) => updateValve(index, 'workScope', value)} />
                <SelectField label="Bonnet Type" value={line.bonnetType} options={RFQ_BONNET} disabled={!canFill} onChange={(value) => updateValve(index, 'bonnetType', value)} />
                <TextField label="Body Matl/Ends" value={line.bodyMaterial} disabled={!canFill} onChange={(value) => updateValve(index, 'bodyMaterial', value)} />
                <TextField label="Set Pressure" value={line.setPressure} disabled={!canFill} onChange={(value) => updateValve(index, 'setPressure', value)} />
                <TextField label="Capacity" value={line.capacity} disabled={!canFill} onChange={(value) => updateValve(index, 'capacity', value)} />
                <SelectField label="ASME Stamp" value={line.asmeStamp} options={RFQ_ASME} disabled={!canFill} onChange={(value) => updateValve(index, 'asmeStamp', value)} />
                <TextField label="Spring#" value={line.springNumber} disabled={!canFill} onChange={(value) => updateValve(index, 'springNumber', value)} />
                <TextField label="Spring Range" value={line.springRange} disabled={!canFill} onChange={(value) => updateValve(index, 'springRange', value)} />
                <SelectField label="Act OEM" value={line.actOem} options={RFQ_OEMS} disabled={!canFill} onChange={(value) => updateValve(index, 'actOem', value)} />
                <TextField label="Act Model" value={line.actModel} disabled={!canFill} onChange={(value) => updateValve(index, 'actModel', value)} />
                <TextField label="Act Size" value={line.actSize} disabled={!canFill} onChange={(value) => updateValve(index, 'actSize', value)} />
                <TextField label="Act Serial" value={line.actSerial} disabled={!canFill} onChange={(value) => updateValve(index, 'actSerial', value)} />
              </LineCard>
            ))}
          </div>

          <p className="placeholder-copy">Bonnet, spring, and actuator fields on each valve are the extra PID details. Existing PIDs cannot be edited from an RFQ.</p>

          <label className="sales-wide-label">
            Comments / Special Instructions (will print to tech&apos;s sheet)
            <textarea value={rfq.comments} disabled={!canFill} rows={3} onChange={(event) => setRfqField('comments', event.target.value)} />
          </label>
          <label className="sales-wide-label">
            Notes for quoting
            <textarea value={rfq.quoteNotes} disabled={!canFill} rows={3} onChange={(event) => setRfqField('quoteNotes', event.target.value)} />
          </label>

          <h4>Request for Whole Equipment or Parts Quote (Parts RFQ) · F-0110 · Page 2 of 2</h4>
          <div className="sales-form-grid">
            <TextField label="Requested Delivery" type="date" value={rfq.partsRequestedDelivery} disabled={!canFill} onChange={(value) => setRfqField('partsRequestedDelivery', value)} />
            <SelectField label="JS Rep" value={rfq.partsRep} options={JS_REPS} disabled={!canFill} onChange={(value) => setRfqField('partsRep', value)} />
            <SelectField label="Competitive Pricing?" value={rfq.partsCompetitive} options={RFQ_PRICING} disabled={!canFill} onChange={(value) => setRfqField('partsCompetitive', value)} />
            <TextField label="Need Quote by" type="date" value={rfq.needQuoteBy} disabled={!canFill} onChange={(value) => setRfqField('needQuoteBy', value)} />
            <SelectField label="Quote trim" value={rfq.quoteTrim} options={RFQ_TRIM_QUOTE} disabled={!canFill} onChange={(value) => setRfqField('quoteTrim', value)} />
            <SelectField label="Quote JS Trim Kit (in case)" value={rfq.quoteTrimKit} options={RFQ_TRIM_KIT} disabled={!canFill} onChange={(value) => setRfqField('quoteTrimKit', value)} />
          </div>

          <div className="sales-line-head">
            <h4>Valves to quote</h4>
            {canFill ? <button type="button" className="button-secondary" onClick={() => setRfq((current) => ({ ...current, quoteValves: [...current.quoteValves, emptyQuoteValve()] }))}>Add valve</button> : null}
          </div>
          <p className="placeholder-copy">If we are quoting an actuator we need the valve info also.</p>
          {rfq.quoteValves.length === 0 ? <p className="placeholder-copy">No quote valves yet.</p> : null}
          <div className="sales-line-list">
            {rfq.quoteValves.map((line, index) => (
              <LineCard
                key={`qv-${index}`}
                title={`Quote valve ${index + 1}${line.plantId ? ` · ${line.plantId}` : ''}`}
                canRemove={canFill}
                onRemove={() => setRfq((current) => ({ ...current, quoteValves: current.quoteValves.filter((_, lineIndex) => lineIndex !== index) }))}
              >
                <TextField label="Plant ID (Tag #)" value={line.plantId} disabled={!canFill} onChange={(value) => updateQuoteValve(index, 'plantId', value)} />
                <TextField label="QTY" value={line.qty} disabled={!canFill} onChange={(value) => updateQuoteValve(index, 'qty', value)} />
                <SelectField label="Got Tag Pic?" value={line.tagPic} options={RFQ_TAG_PIC} disabled={!canFill} onChange={(value) => updateQuoteValve(index, 'tagPic', value)} />
                <SelectField label="OEM" value={line.oem} options={RFQ_OEMS} disabled={!canFill} onChange={(value) => updateQuoteValve(index, 'oem', value)} />
                <SelectField label="Preferred Brand" value={line.preferredBrand} options={RFQ_OEMS} disabled={!canFill} onChange={(value) => updateQuoteValve(index, 'preferredBrand', value)} />
                <SelectField label="Size" value={line.size} options={RFQ_SIZES} disabled={!canFill} onChange={(value) => updateQuoteValve(index, 'size', value)} />
                <SelectField label="Class" value={line.valveClass} options={RFQ_CLASSES} disabled={!canFill} onChange={(value) => updateQuoteValve(index, 'valveClass', value)} />
                <SelectField label="Type" value={line.type} options={RFQ_PARTS_TYPES} disabled={!canFill} onChange={(value) => updateQuoteValve(index, 'type', value)} />
                <SelectField label="End Type" value={line.endType} options={RFQ_END_TYPES} disabled={!canFill} onChange={(value) => updateQuoteValve(index, 'endType', value)} />
                <SelectField label="Schedule" value={line.schedule} options={RFQ_SCHEDULES} disabled={!canFill} onChange={(value) => updateQuoteValve(index, 'schedule', value)} />
                <SelectField label="Manual / Auto" value={line.manualAuto} options={RFQ_MANUAL_AUTO} disabled={!canFill} onChange={(value) => updateQuoteValve(index, 'manualAuto', value)} />
                <TextField label="SN / Misc Details" value={line.details} disabled={!canFill} onChange={(value) => updateQuoteValve(index, 'details', value)} />
                <SelectField label="Service Type" value={line.serviceType} options={RFQ_SERVICE_TYPES} disabled={!canFill} onChange={(value) => updateQuoteValve(index, 'serviceType', value)} />
              </LineCard>
            ))}
          </div>

          <div className="sales-line-head">
            <h4>Actuators</h4>
            {canFill ? <button type="button" className="button-secondary" onClick={() => setRfq((current) => ({ ...current, actuators: [...current.actuators, emptyActuatorLine()] }))}>Add actuator</button> : null}
          </div>
          <p className="placeholder-copy">If we are quoting a valve we need the actuator info also.</p>
          {rfq.actuators.length === 0 ? <p className="placeholder-copy">No actuators yet.</p> : null}
          <div className="sales-line-list">
            {rfq.actuators.map((line, index) => (
              <LineCard
                key={`act-${index}`}
                title={`Actuator ${index + 1}${line.plantId ? ` · ${line.plantId}` : ''}`}
                canRemove={canFill}
                onRemove={() => setRfq((current) => ({ ...current, actuators: current.actuators.filter((_, lineIndex) => lineIndex !== index) }))}
              >
                <TextField label="Plant ID (Tag #)" value={line.plantId} disabled={!canFill} onChange={(value) => updateActuator(index, 'plantId', value)} />
                <TextField label="QTY" value={line.qty} disabled={!canFill} onChange={(value) => updateActuator(index, 'qty', value)} />
                <SelectField label="Got Tag Pic?" value={line.tagPic} options={RFQ_TAG_PIC} disabled={!canFill} onChange={(value) => updateActuator(index, 'tagPic', value)} />
                <SelectField label="OEM" value={line.oem} options={RFQ_OEMS} disabled={!canFill} onChange={(value) => updateActuator(index, 'oem', value)} />
                <SelectField label="Preferred Brand" value={line.preferredBrand} options={RFQ_OEMS} disabled={!canFill} onChange={(value) => updateActuator(index, 'preferredBrand', value)} />
                <TextField label="Size / Model#" value={line.sizeModel} disabled={!canFill} onChange={(value) => updateActuator(index, 'sizeModel', value)} />
                <SelectField label="Type" value={line.type} options={RFQ_ACTUATOR_TYPES} disabled={!canFill} onChange={(value) => updateActuator(index, 'type', value)} />
                <SelectField label="AC DC" value={line.acDc} options={RFQ_AC_DC} disabled={!canFill} onChange={(value) => updateActuator(index, 'acDc', value)} />
                <TextField label="System Temp" value={line.systemTemp} disabled={!canFill} onChange={(value) => updateActuator(index, 'systemTemp', value)} />
                <TextField label="System Pres" value={line.systemPres} disabled={!canFill} onChange={(value) => updateActuator(index, 'systemPres', value)} />
                <TextField label="Feedback" value={line.feedback} disabled={!canFill} onChange={(value) => updateActuator(index, 'feedback', value)} />
                <SelectField label="Fail Mode" value={line.failMode} options={RFQ_FAIL_MODES} disabled={!canFill} onChange={(value) => updateActuator(index, 'failMode', value)} />
                <TextField label="Seconds to Stroke" value={line.seconds} disabled={!canFill} onChange={(value) => updateActuator(index, 'seconds', value)} />
                <TextField label="Stem Diameter, Pitch, Lead" value={line.stem} disabled={!canFill} onChange={(value) => updateActuator(index, 'stem', value)} />
              </LineCard>
            ))}
          </div>

          <div className="sales-line-head">
            <h4>Parts</h4>
            {canFill ? <button type="button" className="button-secondary" onClick={() => setRfq((current) => ({ ...current, parts: [...current.parts, emptyPartLine()] }))}>Add part</button> : null}
          </div>
          <p className="placeholder-copy">Must be submitted for parts quotes and RMA for parts.</p>
          {rfq.parts.length === 0 ? <p className="placeholder-copy">No parts yet.</p> : null}
          <div className="sales-line-list">
            {rfq.parts.map((line, index) => (
              <LineCard
                key={`part-${index}`}
                title={`Part ${index + 1}${line.description ? ` · ${line.description}` : ''}`}
                canRemove={canFill}
                onRemove={() => setRfq((current) => ({ ...current, parts: current.parts.filter((_, lineIndex) => lineIndex !== index) }))}
              >
                <TextField label="Plant ID (Tag #)" value={line.plantId} disabled={!canFill} onChange={(value) => updatePart(index, 'plantId', value)} />
                <TextField label="QTY" value={line.qty} disabled={!canFill} onChange={(value) => updatePart(index, 'qty', value)} />
                <SelectField label="Got Tag Pic?" value={line.tagPic} options={RFQ_TAG_PIC} disabled={!canFill} onChange={(value) => updatePart(index, 'tagPic', value)} />
                <SelectField label="OEM" value={line.oem} options={RFQ_OEMS} disabled={!canFill} onChange={(value) => updatePart(index, 'oem', value)} />
                <SelectField label="Preferred Brand" value={line.preferredBrand} options={RFQ_OEMS} disabled={!canFill} onChange={(value) => updatePart(index, 'preferredBrand', value)} />
                <TextField label="Part Description" value={line.description} disabled={!canFill} onChange={(value) => updatePart(index, 'description', value)} />
                <SelectField label="Size" value={line.size} options={RFQ_SIZES} disabled={!canFill} onChange={(value) => updatePart(index, 'size', value)} />
                <TextField label="OEM Part #" value={line.oemPartNumber} disabled={!canFill} onChange={(value) => updatePart(index, 'oemPartNumber', value)} />
                <TextField label="SN / Model / Appl" value={line.details} disabled={!canFill} onChange={(value) => updatePart(index, 'details', value)} />
                <TextField label="CUSTOMER P/N" value={line.customerPartNumber} disabled={!canFill} onChange={(value) => updatePart(index, 'customerPartNumber', value)} />
                <TextField label="RMA#" value={line.rma} disabled={!canFill} onChange={(value) => updatePart(index, 'rma', value)} />
              </LineCard>
            ))}
          </div>

          <label className="sales-wide-label">
            Detail Any Known Issues with Existing Equipment
            <textarea value={rfq.knownIssues} disabled={!canFill} rows={3} onChange={(event) => setRfqField('knownIssues', event.target.value)} />
          </label>
          <label className="sales-wide-label">
            Comments / Special Instructions / Competitive Pricing Notes
            <textarea value={rfq.partsComments} disabled={!canFill} rows={3} onChange={(event) => setRfqField('partsComments', event.target.value)} />
          </label>
          <div className="sales-form-grid">
            <SelectField label="Submitted by" value={rfq.submittedBy} options={submitterOptions} disabled={!canFill} onChange={(value) => setRfqField('submittedBy', value)} />
            <TextField label="Date Submitted" type="date" value={rfq.dateSubmitted} disabled={!canFill} onChange={(value) => setRfqField('dateSubmitted', value)} />
          </div>
        </form>
      ) : (
        <form className="sales-form" onSubmit={(event) => event.preventDefault()}>
          <h4>Job Information / Contact Information</h4>
          <div className="sales-form-grid">
            <TextField label="Job Name" value={customer.jobName} disabled={!canFill} onChange={(value) => setCustomer((current) => ({ ...current, jobName: value }))} />
            <TextField label="Job Location" value={customer.jobLocation} disabled={!canFill} onChange={(value) => setCustomer((current) => ({ ...current, jobLocation: value }))} />
            <TextField label="Contact Name" value={customer.contactName} disabled={!canFill} onChange={(value) => setCustomer((current) => ({ ...current, contactName: value }))} />
            <TextField label="Phone" value={customer.phone} disabled={!canFill} onChange={(value) => setCustomer((current) => ({ ...current, phone: value }))} />
            <TextField label="Email" type="email" value={customer.email} disabled={!canFill} onChange={(value) => setCustomer((current) => ({ ...current, email: value }))} />
            <TextField label="Date" type="date" value={customer.date} disabled={!canFill} onChange={(value) => setCustomer((current) => ({ ...current, date: value }))} />
          </div>

          <h4>Billing Information</h4>
          <div className="sales-form-grid">
            <TextField label="Company Name" value={customer.billingCompany} disabled={!canFill} onChange={(value) => setCustomer((current) => ({ ...current, billingCompany: value }))} />
            <TextField label="Address" value={customer.billingAddress} disabled={!canFill} onChange={(value) => setCustomer((current) => ({ ...current, billingAddress: value }))} />
            <TextField label="City" value={customer.billingCity} disabled={!canFill} onChange={(value) => setCustomer((current) => ({ ...current, billingCity: value }))} />
            <SelectField label="State" value={customer.billingState} options={US_STATES} disabled={!canFill} onChange={(value) => setCustomer((current) => ({ ...current, billingState: value }))} />
            <TextField label="Zip Code" value={customer.billingZip} disabled={!canFill} onChange={(value) => setCustomer((current) => ({ ...current, billingZip: value }))} />
          </div>

          <h4>Accounts Payable Contact Information</h4>
          <div className="sales-form-grid">
            <TextField label="Contact Name" value={customer.apContactName} disabled={!canFill} onChange={(value) => setCustomer((current) => ({ ...current, apContactName: value }))} />
            <TextField label="Phone Number" value={customer.apPhone} disabled={!canFill} onChange={(value) => setCustomer((current) => ({ ...current, apPhone: value }))} />
            <TextField label="Email Address" type="email" value={customer.apEmail} disabled={!canFill} onChange={(value) => setCustomer((current) => ({ ...current, apEmail: value }))} />
          </div>
          <div className="sales-form-grid">
            <SelectField label="Preferred Billing Method" value={customer.billingMethod} options={BILLING_METHODS} disabled={!canFill} onChange={(value) => setCustomer((current) => ({ ...current, billingMethod: value }))} />
            <SelectField label="Preferred Payment Method" value={customer.paymentMethod} options={PAYMENT_METHODS} disabled={!canFill} onChange={(value) => setCustomer((current) => ({ ...current, paymentMethod: value }))} />
            <SelectField label="Payment Terms" value={customer.paymentTerms} options={PAYMENT_TERMS} disabled={!canFill} onChange={(value) => setCustomer((current) => ({ ...current, paymentTerms: value }))} />
          </div>

          <h4>Tax Information</h4>
          <p className="placeholder-copy">If Exempt or Resale, MUST attach certification.</p>
          <div className="sales-form-grid">
            <SelectField label="Tax status" value={customer.taxStatus} options={TAX_STATUSES} disabled={!canFill} onChange={(value) => setCustomer((current) => ({ ...current, taxStatus: value }))} />
            <label>
              Certification
              <input type="file" disabled={!canFill} onChange={(event) => void onTaxFile(event.target.files?.[0] ?? null)} />
            </label>
          </div>
          {customer.taxCertificateName ? <p className="placeholder-copy">Attached: {customer.taxCertificateName}</p> : null}

          <h4>Ship to Address Information</h4>
          <label className="sales-check">
            <input
              type="checkbox"
              checked={customer.shipSameAsBilling}
              disabled={!canFill}
              onChange={(event) => setCustomer((current) => ({ ...current, shipSameAsBilling: event.target.checked }))}
            />
            Same as billing
          </label>
          <div className="sales-form-grid">
            <TextField label="Company Name" value={customer.shipSameAsBilling ? customer.billingCompany : customer.shipCompany} disabled={!canFill || customer.shipSameAsBilling} onChange={(value) => setCustomer((current) => ({ ...current, shipCompany: value }))} />
            <TextField label="Address" value={customer.shipSameAsBilling ? customer.billingAddress : customer.shipAddress} disabled={!canFill || customer.shipSameAsBilling} onChange={(value) => setCustomer((current) => ({ ...current, shipAddress: value }))} />
            <TextField label="City" value={customer.shipSameAsBilling ? customer.billingCity : customer.shipCity} disabled={!canFill || customer.shipSameAsBilling} onChange={(value) => setCustomer((current) => ({ ...current, shipCity: value }))} />
            <SelectField label="State" value={customer.shipSameAsBilling ? customer.billingState : customer.shipState} options={US_STATES} disabled={!canFill || customer.shipSameAsBilling} onChange={(value) => setCustomer((current) => ({ ...current, shipState: value }))} />
            <TextField label="Zip Code" value={customer.shipSameAsBilling ? customer.billingZip : customer.shipZip} disabled={!canFill || customer.shipSameAsBilling} onChange={(value) => setCustomer((current) => ({ ...current, shipZip: value }))} />
          </div>

          <h4>This Section is for JS Administrative use only</h4>
          <p className="placeholder-copy">Check one. The scanned draft does not show the choices, so type the selection.</p>
          <div className="sales-form-grid">
            <TextField label="Check one" value={customer.adminCheck} disabled={!canEditAdmin} onChange={(value) => setCustomer((current) => ({ ...current, adminCheck: value }))} />
            <TextField label="Admin notes" value={customer.adminNotes} disabled={!canEditAdmin} onChange={(value) => setCustomer((current) => ({ ...current, adminNotes: value }))} />
          </div>
        </form>
      )}

      <div className="sales-form-actions">
        <button type="button" className="button-secondary" onClick={printCurrent}>Print</button>
        {canFill ? (
          <>
            <button type="button" className="button-secondary" disabled={saving} onClick={() => void saveCurrent('draft')}>
              {saving ? 'Saving…' : 'Save draft'}
            </button>
            <button type="button" className="button-primary" disabled={saving} onClick={() => void saveCurrent('submitted')}>
              {saving ? 'Saving…' : 'Submit'}
            </button>
          </>
        ) : null}
      </div>
    </section>
  )
}
