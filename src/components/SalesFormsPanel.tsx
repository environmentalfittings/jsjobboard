import { useEffect, useMemo, useState } from 'react'
import { useToast } from './ToastNotification'
import { openPreviewWindow, showHtmlPreview } from '../lib/printHtml'
import {
  MPS_REPS,
  RFQ_ASME,
  RFQ_BONNET,
  RFQ_CALIBRATION,
  RFQ_CLASSES,
  RFQ_JOB_TYPES,
  RFQ_MACHINING,
  RFQ_OLD_PARTS,
  RFQ_PARTS_BY,
  RFQ_PREVISIT,
  RFQ_PRICING,
  RFQ_SCREENING,
  RFQ_SIZES,
  RFQ_SPECIAL_EQUIPMENT,
  RFQ_SUBMITTERS,
  RFQ_SYSTEMS,
  RFQ_VALVE_TYPES,
  RFQ_YES_NO,
  TAX_STATUSES,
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
  return (
    <label>
      {label}
      <select value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
        <option value="">Select</option>
        {options.map((option) => (
          <option key={option} value={option}>{option}</option>
        ))}
      </select>
    </label>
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
      {label}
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
        if (!next.machining && value === 'Shop Repair') next.machining = 'MPS shop'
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
            <span>Job contact, billing, accounts payable, tax, ship-to, and MPS admin lines.</span>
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
          <datalist id="sales-customer-names">
            {customerNames.map((name) => <option key={name} value={name} />)}
          </datalist>
          <datalist id="sales-valve-types">
            {RFQ_VALVE_TYPES.map((name) => <option key={name} value={name} />)}
          </datalist>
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
            <SelectField label="Rep" value={rfq.rep} options={MPS_REPS} disabled={!canFill} onChange={(value) => setRfqField('rep', value)} />
            <SelectField label="Competitive Pricing" value={rfq.competitivePricing} options={RFQ_PRICING} disabled={!canFill} onChange={(value) => setRfqField('competitivePricing', value)} />
            <SelectField label="Billing" value={rfq.billing} options={RFQ_PRICING} disabled={!canFill} onChange={(value) => setRfqField('billing', value)} />
            <TextField label="Customer Billing Info" value={rfq.customerName} list="sales-customer-names" disabled={!canFill} onChange={(value) => setRfqField('customerName', value)} />
            <TextField label="Acc Mgr" value={rfq.accountManager} disabled={!canFill} onChange={(value) => setRfqField('accountManager', value)} />
            <TextField label="Site Name (Shipping)" value={rfq.siteName} disabled={!canFill} onChange={(value) => setRfqField('siteName', value)} />
            <TextField label="Street (Shipping)" value={rfq.street} disabled={!canFill} onChange={(value) => setRfqField('street', value)} />
            <TextField label="City" value={rfq.city} disabled={!canFill} onChange={(value) => setRfqField('city', value)} />
            <TextField label="State" value={rfq.state} disabled={!canFill} onChange={(value) => setRfqField('state', value)} />
            <TextField label="Zip" value={rfq.zip} disabled={!canFill} onChange={(value) => setRfqField('zip', value)} />
            <TextField label="Customer Contact Name" value={rfq.contactName} disabled={!canFill} onChange={(value) => setRfqField('contactName', value)} />
            <TextField label="Contact's Job Title" value={rfq.jobTitle} disabled={!canFill} onChange={(value) => setRfqField('jobTitle', value)} />
            <TextField label="Email" type="email" value={rfq.email} disabled={!canFill} onChange={(value) => setRfqField('email', value)} />
            <TextField label="Phone" value={rfq.phone} disabled={!canFill} onChange={(value) => setRfqField('phone', value)} />
            <TextField label="Parts Delivery" value={rfq.partsDelivery} disabled={!canFill} onChange={(value) => setRfqField('partsDelivery', value)} />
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
          <div className="sales-line-table-wrap">
            <table className="sales-line-table">
              <thead>
                <tr>
                  <th>Plant ID (Tag #)</th><th>Valve Size</th><th>Valve Class</th><th>Type</th><th>OEM</th>
                  <th>Model</th><th>OEM SN</th><th>Valve APPLICATION</th><th>System</th><th>Unit</th>
                  <th>Parts by</th><th>Work Scope</th>
                </tr>
              </thead>
              <tbody>
                {rfq.valves.map((line, index) => (
                  <tr key={`valve-${index}`}>
                    <td><input value={line.plantId} disabled={!canFill} onChange={(event) => updateValve(index, 'plantId', event.target.value)} /></td>
                    <td><input list="sales-sizes" value={line.size} disabled={!canFill} onChange={(event) => updateValve(index, 'size', event.target.value)} /></td>
                    <td><input list="sales-classes" value={line.valveClass} disabled={!canFill} onChange={(event) => updateValve(index, 'valveClass', event.target.value)} /></td>
                    <td><input list="sales-valve-types" value={line.type} disabled={!canFill} onChange={(event) => updateValve(index, 'type', event.target.value)} /></td>
                    <td><input value={line.oem} disabled={!canFill} onChange={(event) => updateValve(index, 'oem', event.target.value)} /></td>
                    <td><input value={line.model} disabled={!canFill} onChange={(event) => updateValve(index, 'model', event.target.value)} /></td>
                    <td><input value={line.serial} disabled={!canFill} onChange={(event) => updateValve(index, 'serial', event.target.value)} /></td>
                    <td><input value={line.application} disabled={!canFill} onChange={(event) => updateValve(index, 'application', event.target.value)} /></td>
                    <td><input list="sales-systems" value={line.system} disabled={!canFill} onChange={(event) => updateValve(index, 'system', event.target.value)} /></td>
                    <td><input value={line.unit} disabled={!canFill} onChange={(event) => updateValve(index, 'unit', event.target.value)} /></td>
                    <td>
                      <select value={line.partsBy} disabled={!canFill} onChange={(event) => updateValve(index, 'partsBy', event.target.value)}>
                        <option value="">Select</option>
                        {RFQ_PARTS_BY.map((option) => <option key={option} value={option}>{option}</option>)}
                      </select>
                    </td>
                    <td><input value={line.workScope} disabled={!canFill} onChange={(event) => updateValve(index, 'workScope', event.target.value)} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <datalist id="sales-sizes">{RFQ_SIZES.map((size) => <option key={size} value={size} />)}</datalist>
          <datalist id="sales-classes">{RFQ_CLASSES.map((item) => <option key={item} value={item} />)}</datalist>
          <datalist id="sales-systems">{RFQ_SYSTEMS.map((item) => <option key={item} value={item} />)}</datalist>

          <h4>Additional PID Info</h4>
          <p className="placeholder-copy">Use this for new PID details. Existing PIDs cannot be edited from an RFQ.</p>
          <div className="sales-line-table-wrap">
            <table className="sales-line-table">
              <thead>
                <tr>
                  <th>Plant ID</th><th>Bonnet Type</th><th>Body Matl/Ends</th><th>Set Pressure</th><th>Capacity</th>
                  <th>ASME Stamp</th><th>Spring#</th><th>Spring Range</th><th>Act OEM</th><th>Act Model</th>
                  <th>Act Size</th><th>Act Serial</th>
                </tr>
              </thead>
              <tbody>
                {rfq.valves.map((line, index) => (
                  <tr key={`pid-${index}`}>
                    <td>{line.plantId || '—'}</td>
                    <td>
                      <select value={line.bonnetType} disabled={!canFill} onChange={(event) => updateValve(index, 'bonnetType', event.target.value)}>
                        <option value="">Select</option>
                        {RFQ_BONNET.map((option) => <option key={option} value={option}>{option}</option>)}
                      </select>
                    </td>
                    <td><input value={line.bodyMaterial} disabled={!canFill} onChange={(event) => updateValve(index, 'bodyMaterial', event.target.value)} /></td>
                    <td><input value={line.setPressure} disabled={!canFill} onChange={(event) => updateValve(index, 'setPressure', event.target.value)} /></td>
                    <td><input value={line.capacity} disabled={!canFill} onChange={(event) => updateValve(index, 'capacity', event.target.value)} /></td>
                    <td>
                      <select value={line.asmeStamp} disabled={!canFill} onChange={(event) => updateValve(index, 'asmeStamp', event.target.value)}>
                        <option value="">Select</option>
                        {RFQ_ASME.map((option) => <option key={option} value={option}>{option}</option>)}
                      </select>
                    </td>
                    <td><input value={line.springNumber} disabled={!canFill} onChange={(event) => updateValve(index, 'springNumber', event.target.value)} /></td>
                    <td><input value={line.springRange} disabled={!canFill} onChange={(event) => updateValve(index, 'springRange', event.target.value)} /></td>
                    <td><input value={line.actOem} disabled={!canFill} onChange={(event) => updateValve(index, 'actOem', event.target.value)} /></td>
                    <td><input value={line.actModel} disabled={!canFill} onChange={(event) => updateValve(index, 'actModel', event.target.value)} /></td>
                    <td><input value={line.actSize} disabled={!canFill} onChange={(event) => updateValve(index, 'actSize', event.target.value)} /></td>
                    <td><input value={line.actSerial} disabled={!canFill} onChange={(event) => updateValve(index, 'actSerial', event.target.value)} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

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
            <SelectField label="MPS Rep" value={rfq.partsRep} options={MPS_REPS} disabled={!canFill} onChange={(value) => setRfqField('partsRep', value)} />
            <SelectField label="Competitive Pricing?" value={rfq.partsCompetitive} options={RFQ_PRICING} disabled={!canFill} onChange={(value) => setRfqField('partsCompetitive', value)} />
            <TextField label="Need Quote by" type="date" value={rfq.needQuoteBy} disabled={!canFill} onChange={(value) => setRfqField('needQuoteBy', value)} />
            <SelectField label="Quote trim" value={rfq.quoteTrim} options={RFQ_YES_NO} disabled={!canFill} onChange={(value) => setRfqField('quoteTrim', value)} />
            <SelectField label="Quote MPS Trim Kit (in case)" value={rfq.quoteTrimKit} options={RFQ_YES_NO} disabled={!canFill} onChange={(value) => setRfqField('quoteTrimKit', value)} />
          </div>

          <div className="sales-line-head">
            <h4>Valves</h4>
            {canFill ? <button type="button" className="button-secondary" onClick={() => setRfq((current) => ({ ...current, quoteValves: [...current.quoteValves, emptyQuoteValve()] }))}>Add valve</button> : null}
          </div>
          <p className="placeholder-copy">Everything must be filled in. If we are quoting an actuator we need the valve info also.</p>
          <div className="sales-line-table-wrap">
            <table className="sales-line-table">
              <thead>
                <tr>
                  <th>Plant ID (Tag #)</th><th>QTY</th><th>Got Tag Pic?</th><th>OEM</th><th>Preferred Brand</th>
                  <th>Size</th><th>Class</th><th>Type</th><th>End Type</th><th>Schedule</th>
                  <th>Manual / Auto</th><th>SN / Misc Details</th><th>Service Type</th>
                </tr>
              </thead>
              <tbody>
                {rfq.quoteValves.map((line, index) => (
                  <tr key={`qv-${index}`}>
                    <td><input value={line.plantId} disabled={!canFill} onChange={(event) => updateQuoteValve(index, 'plantId', event.target.value)} /></td>
                    <td><input value={line.qty} disabled={!canFill} onChange={(event) => updateQuoteValve(index, 'qty', event.target.value)} /></td>
                    <td>
                      <select value={line.tagPic} disabled={!canFill} onChange={(event) => updateQuoteValve(index, 'tagPic', event.target.value)}>
                        <option value="">Select</option>
                        {RFQ_YES_NO.map((option) => <option key={option} value={option}>{option}</option>)}
                      </select>
                    </td>
                    <td><input value={line.oem} disabled={!canFill} onChange={(event) => updateQuoteValve(index, 'oem', event.target.value)} /></td>
                    <td><input value={line.preferredBrand} disabled={!canFill} onChange={(event) => updateQuoteValve(index, 'preferredBrand', event.target.value)} /></td>
                    <td><input list="sales-sizes" value={line.size} disabled={!canFill} onChange={(event) => updateQuoteValve(index, 'size', event.target.value)} /></td>
                    <td><input list="sales-classes" value={line.valveClass} disabled={!canFill} onChange={(event) => updateQuoteValve(index, 'valveClass', event.target.value)} /></td>
                    <td><input list="sales-valve-types" value={line.type} disabled={!canFill} onChange={(event) => updateQuoteValve(index, 'type', event.target.value)} /></td>
                    <td><input value={line.endType} disabled={!canFill} onChange={(event) => updateQuoteValve(index, 'endType', event.target.value)} /></td>
                    <td><input value={line.schedule} disabled={!canFill} onChange={(event) => updateQuoteValve(index, 'schedule', event.target.value)} /></td>
                    <td><input value={line.manualAuto} disabled={!canFill} onChange={(event) => updateQuoteValve(index, 'manualAuto', event.target.value)} /></td>
                    <td><input value={line.details} disabled={!canFill} onChange={(event) => updateQuoteValve(index, 'details', event.target.value)} /></td>
                    <td><input value={line.serviceType} disabled={!canFill} onChange={(event) => updateQuoteValve(index, 'serviceType', event.target.value)} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="sales-line-head">
            <h4>Actuators</h4>
            {canFill ? <button type="button" className="button-secondary" onClick={() => setRfq((current) => ({ ...current, actuators: [...current.actuators, emptyActuatorLine()] }))}>Add actuator</button> : null}
          </div>
          <p className="placeholder-copy">Everything must be filled in. If we are quoting a valve we need the actuator info also.</p>
          <div className="sales-line-table-wrap">
            <table className="sales-line-table">
              <thead>
                <tr>
                  <th>Plant ID (Tag #)</th><th>QTY</th><th>Got Tag Pic?</th><th>OEM</th><th>Preferred Brand</th>
                  <th>Size / Model#</th><th>Type</th><th>AC DC</th><th>System Temp</th><th>System Pres</th>
                  <th>Feedback</th><th>Fail Mode</th><th>Seconds to Stroke</th><th>Stem Diameter, Pitch, Lead</th>
                </tr>
              </thead>
              <tbody>
                {rfq.actuators.map((line, index) => (
                  <tr key={`act-${index}`}>
                    <td><input value={line.plantId} disabled={!canFill} onChange={(event) => updateActuator(index, 'plantId', event.target.value)} /></td>
                    <td><input value={line.qty} disabled={!canFill} onChange={(event) => updateActuator(index, 'qty', event.target.value)} /></td>
                    <td>
                      <select value={line.tagPic} disabled={!canFill} onChange={(event) => updateActuator(index, 'tagPic', event.target.value)}>
                        <option value="">Select</option>
                        {RFQ_YES_NO.map((option) => <option key={option} value={option}>{option}</option>)}
                      </select>
                    </td>
                    <td><input value={line.oem} disabled={!canFill} onChange={(event) => updateActuator(index, 'oem', event.target.value)} /></td>
                    <td><input value={line.preferredBrand} disabled={!canFill} onChange={(event) => updateActuator(index, 'preferredBrand', event.target.value)} /></td>
                    <td><input value={line.sizeModel} disabled={!canFill} onChange={(event) => updateActuator(index, 'sizeModel', event.target.value)} /></td>
                    <td><input value={line.type} disabled={!canFill} onChange={(event) => updateActuator(index, 'type', event.target.value)} /></td>
                    <td><input value={line.acDc} disabled={!canFill} onChange={(event) => updateActuator(index, 'acDc', event.target.value)} /></td>
                    <td><input value={line.systemTemp} disabled={!canFill} onChange={(event) => updateActuator(index, 'systemTemp', event.target.value)} /></td>
                    <td><input value={line.systemPres} disabled={!canFill} onChange={(event) => updateActuator(index, 'systemPres', event.target.value)} /></td>
                    <td><input value={line.feedback} disabled={!canFill} onChange={(event) => updateActuator(index, 'feedback', event.target.value)} /></td>
                    <td><input value={line.failMode} disabled={!canFill} onChange={(event) => updateActuator(index, 'failMode', event.target.value)} /></td>
                    <td><input value={line.seconds} disabled={!canFill} onChange={(event) => updateActuator(index, 'seconds', event.target.value)} /></td>
                    <td><input value={line.stem} disabled={!canFill} onChange={(event) => updateActuator(index, 'stem', event.target.value)} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="sales-line-head">
            <h4>Parts</h4>
            {canFill ? <button type="button" className="button-secondary" onClick={() => setRfq((current) => ({ ...current, parts: [...current.parts, emptyPartLine()] }))}>Add part</button> : null}
          </div>
          <p className="placeholder-copy">Must be submitted for parts quotes and RMA for parts.</p>
          <div className="sales-line-table-wrap">
            <table className="sales-line-table">
              <thead>
                <tr>
                  <th>Plant ID (Tag #)</th><th>QTY</th><th>Got Tag Pic?</th><th>OEM</th><th>Preferred Brand</th>
                  <th>Part Description</th><th>Size</th><th>OEM Part #</th><th>SN / Model / Appl</th>
                  <th>CUSTOMER P/N</th><th>RMA#</th>
                </tr>
              </thead>
              <tbody>
                {rfq.parts.map((line, index) => (
                  <tr key={`part-${index}`}>
                    <td><input value={line.plantId} disabled={!canFill} onChange={(event) => updatePart(index, 'plantId', event.target.value)} /></td>
                    <td><input value={line.qty} disabled={!canFill} onChange={(event) => updatePart(index, 'qty', event.target.value)} /></td>
                    <td>
                      <select value={line.tagPic} disabled={!canFill} onChange={(event) => updatePart(index, 'tagPic', event.target.value)}>
                        <option value="">Select</option>
                        {RFQ_YES_NO.map((option) => <option key={option} value={option}>{option}</option>)}
                      </select>
                    </td>
                    <td><input value={line.oem} disabled={!canFill} onChange={(event) => updatePart(index, 'oem', event.target.value)} /></td>
                    <td><input value={line.preferredBrand} disabled={!canFill} onChange={(event) => updatePart(index, 'preferredBrand', event.target.value)} /></td>
                    <td><input value={line.description} disabled={!canFill} onChange={(event) => updatePart(index, 'description', event.target.value)} /></td>
                    <td><input value={line.size} disabled={!canFill} onChange={(event) => updatePart(index, 'size', event.target.value)} /></td>
                    <td><input value={line.oemPartNumber} disabled={!canFill} onChange={(event) => updatePart(index, 'oemPartNumber', event.target.value)} /></td>
                    <td><input value={line.details} disabled={!canFill} onChange={(event) => updatePart(index, 'details', event.target.value)} /></td>
                    <td><input value={line.customerPartNumber} disabled={!canFill} onChange={(event) => updatePart(index, 'customerPartNumber', event.target.value)} /></td>
                    <td><input value={line.rma} disabled={!canFill} onChange={(event) => updatePart(index, 'rma', event.target.value)} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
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
            <TextField label="State" value={customer.billingState} disabled={!canFill} onChange={(value) => setCustomer((current) => ({ ...current, billingState: value }))} />
            <TextField label="Zip Code" value={customer.billingZip} disabled={!canFill} onChange={(value) => setCustomer((current) => ({ ...current, billingZip: value }))} />
          </div>

          <h4>Accounts Payable Contact Information</h4>
          <div className="sales-form-grid">
            <TextField label="Contact Name" value={customer.apContactName} disabled={!canFill} onChange={(value) => setCustomer((current) => ({ ...current, apContactName: value }))} />
            <TextField label="Phone Number" value={customer.apPhone} disabled={!canFill} onChange={(value) => setCustomer((current) => ({ ...current, apPhone: value }))} />
            <TextField label="Email Address" type="email" value={customer.apEmail} disabled={!canFill} onChange={(value) => setCustomer((current) => ({ ...current, apEmail: value }))} />
          </div>
          <div className="sales-form-grid">
            <TextField label="Preferred Billing Method" value={customer.billingMethod} disabled={!canFill} onChange={(value) => setCustomer((current) => ({ ...current, billingMethod: value }))} />
            <TextField label="Preferred Payment Method" value={customer.paymentMethod} disabled={!canFill} onChange={(value) => setCustomer((current) => ({ ...current, paymentMethod: value }))} />
            <TextField label="Payment Terms" value={customer.paymentTerms} disabled={!canFill} onChange={(value) => setCustomer((current) => ({ ...current, paymentTerms: value }))} />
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
            <TextField label="State" value={customer.shipSameAsBilling ? customer.billingState : customer.shipState} disabled={!canFill || customer.shipSameAsBilling} onChange={(value) => setCustomer((current) => ({ ...current, shipState: value }))} />
            <TextField label="Zip Code" value={customer.shipSameAsBilling ? customer.billingZip : customer.shipZip} disabled={!canFill || customer.shipSameAsBilling} onChange={(value) => setCustomer((current) => ({ ...current, shipZip: value }))} />
          </div>

          <h4>This Section is for MPS Administrative use only</h4>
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
