import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { useSalesAccess } from '../../lib/salesAccess'
import { useEmployees } from '../../hooks/useEmployees'
import { useCustomerCompany } from '../../hooks/useCustomerCompany'
import { filterCustomersForCompany, sharedCompanyNote } from '../../lib/customerCompanies'
import { saveNewAssetsFromRfq, findCustomerValves, type FoundValve } from '../../lib/rfqAssets'
import { contactChoices, customerByName, loadSalesCustomers, siteChoices, type SalesCustomer } from '../../lib/rfqCustomers'
import {
  ADDRESS_LOCK_KEYS, RFQ_HELP, VALVE_CAP, addPastedValves, copyValveLine,
  copyValvesOntoRfq, crewShortHours, fillFromServiceValve, formatWhen, isValveBlank, jobBlanks, markTagPhotos,
  normalizeRfqPayload, parseValvePaste, partsRequestCount, partsRequestNote, refillContact, refillCustomer, refillSite,
  rfqListSummary, rfqValueErrors, safetyHoursError, setActuatorField, setPartField, setPayloadField, setQuoteField, shipToNote, shipToNotice,
  submitBlockers, unlockAddress,
  valveBlankCount, valveSummary,
} from '../../lib/rfqForm'
import {
  defaultFileType, deleteSalesFile, fileRefusal, loadSalesFiles, moveFilesToJob, signedFileUrl,
  updateSalesFile, uploadSalesFile, type SalesFileRow, type SalesFileType,
} from '../../lib/rfqFiles'
import { loadOemOptions, loadRfqLists, type RfqLists } from '../../lib/rfqLookups'
import { fallbackLists } from '../../lib/rfqLookups'
import {
  RFQ_JOB_NOTES, RFQ_JOB_TYPES, RFQ_SIZES, RFQ_CLASSES, RFQ_VALVE_TYPE_OPTIONS,
  buildRfqPrintHtml, emptyActuatorLine, emptyPartLine, emptyQuoteValve, emptyRfqPayload,
  emptyValveLine, fieldArrivalNote, lastDayLabel, loadSalesForm, rfqTitle, salesFormMissingTable, US_STATES,
  saveSalesForm, type RfqPayload, type SalesFormStatus,
} from '../../lib/salesForms'
import { createSaveLane, keptFormStatus, nonNegativeError, quantityError } from '../../lib/rfqSave'
import { jobFieldApplies } from '../../lib/rfqShared'
import {
  blocksBlankOverwrite, clearBrowserDraft, customerPickNeedsConfirm, finishSuccessfulSave,
  openRfqDraft, planDraftWrite, readStoredRfqDraft, rfqDraftKey, writeBrowserDraft,
} from '../../lib/rfqDraft'
import { openPreviewWindow, showHtmlPreview } from '../../lib/printHtml'
import { sendRfqToHubspot } from '../../lib/rfqHubspot'
import { RfqEstimateSection } from './RfqEstimateSection'
import { RfqHubspotPanel } from './RfqHubspotPanel'
import { BlankList, Card, Combo, Field, SalesBackLink, Seg } from './rfqUi'
import '../../styles/rfq.css'

const SECTIONS = ['job', 'valves', 'parts', 'files', 'estimate', 'send'] as const
const NAV_SECTIONS = SECTIONS.filter((item) => item !== 'send')
type Section = typeof SECTIONS[number]
function readNewDraft(): RfqPayload | null {
  return readStoredRfqDraft(localStorage.getItem(rfqDraftKey(null)))?.payload ?? null
}

export function SalesRfqPage() {
  const params = useParams()
  const navigate = useNavigate()
  const access = useSalesAccess()
  const { employees } = useEmployees()
  const customerCompany = useCustomerCompany()
  const section = (SECTIONS.includes(params.section as Section) ? params.section : 'job') as Section
  const routeId = params.id ? Number(params.id) : null
  const [payload, setPayloadState] = useState<RfqPayload>(() => (routeId ? emptyRfqPayload(access.actorName) : readNewDraft() ?? emptyRfqPayload(access.actorName)))
  const [formId, setFormId] = useState<number | null>(routeId)
  const [number, setNumber] = useState<string | null>(null)
  const [status, setStatus] = useState<SalesFormStatus>('draft')
  const [origin, setOrigin] = useState<{ source: string; filesExpected: number; submittedAt: string | null; receivedAt: string | null }>({
    source: 'job_board', filesExpected: 0, submittedAt: null, receivedAt: null,
  })
  const [savedAt, setSavedAt] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [conflict, setConflict] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [lists, setLists] = useState<RfqLists>(() => fallbackLists())
  const [oems, setOems] = useState<string[]>([])
  const [customers, setCustomers] = useState<SalesCustomer[]>([])
  const [customersReady, setCustomersReady] = useState(false)
  const [files, setFiles] = useState<SalesFileRow[]>([])
  const [openValve, setOpenValve] = useState<number | null>(null)
  const [openPart, setOpenPart] = useState<string | null>(null)
  const [finding, setFinding] = useState(false)
  const [pasteOpen, setPasteOpen] = useState(false)
  const [pasteText, setPasteText] = useState('')
  const [valveQuery, setValveQuery] = useState('')
  const [blanksOnly, setBlanksOnly] = useState(false)
  const [shown, setShown] = useState(24)
  const [addressOpen, setAddressOpen] = useState(false)
  const [restoreOffer, setRestoreOffer] = useState(false)
  const [loaded, setLoaded] = useState(!routeId)
  const [hubspotTick, setHubspotTick] = useState(0)
  const updatedAt = useRef<string | null>(null)
  const payloadRef = useRef(payload)
  const skipLoad = useRef<number | null>(null)
  const baseline = useRef<string | null>(routeId ? null : JSON.stringify(payload))
  const serverPayload = useRef<RfqPayload | null>(null)
  const userEdited = useRef(false)
  const restoreHold = useRef(false)
  const loadedRef = useRef(!routeId)
  const persistRef = useRef<(nextStatus?: SalesFormStatus) => Promise<boolean>>(async () => false)
  const formIdRef = useRef<number | null>(routeId)
  const statusRef = useRef<SalesFormStatus>('draft')
  const routeIdRef = useRef(routeId)
  const sectionRef = useRef(section)
  const accessRef = useRef(access)
  const listedCustomers = useMemo(() => {
    const columnReady = customers.length > 0 && customers.every((row) => row.organizationIds != null)
    return filterCustomersForCompany(customers, customerCompany.loading ? null : customerCompany.companyId, { columnReady })
  }, [customerCompany.companyId, customerCompany.loading, customers])
  const customersRef = useRef(listedCustomers)
  const conflictRef = useRef(false)
  const lane = useRef(createSaveLane())
  payloadRef.current = payload
  formIdRef.current = formId
  statusRef.current = status
  routeIdRef.current = routeId
  sectionRef.current = section
  accessRef.current = access
  customersRef.current = listedCustomers
  conflictRef.current = conflict
  const disabled = !access.canFill

  const setPayload = useCallback((next: RfqPayload | ((current: RfqPayload) => RfqPayload)) => {
    userEdited.current = true
    restoreHold.current = false
    setRestoreOffer(false)
    setPayloadState((current) => typeof next === 'function' ? next(current) : next)
  }, [])

  const setField = useCallback((key: keyof RfqPayload, value: string) => {
    setPayload((current) => setPayloadField(current, key, value))
  }, [setPayload])

  useEffect(() => {
    void loadRfqLists().then(setLists)
    void loadOemOptions().then(setOems)
  }, [])

  useEffect(() => {
    const reps = new Map(employees.map((employee) => [employee.id, employee.full_name]))
    void loadSalesCustomers(reps).then((result) => {
      if (result.error) return
      setCustomers(result.customers)
      setCustomersReady(true)
    })
  }, [employees])

  useEffect(() => {
    if (!routeId || skipLoad.current === routeId) return
    void loadSalesForm(routeId).then((result) => {
      if (result.error) {
        setError(salesFormMissingTable(result.error) ? 'Run the Sales RFQ SQL in Supabase, then reload.' : result.error)
        return
      }
      if (!result.row || result.row.form_kind !== 'rfq') return
      const normalized = normalizeRfqPayload(result.row.payload)
      const opened = openRfqDraft(localStorage, result.row.id, normalized, result.row.updated_at)
      serverPayload.current = normalized
      userEdited.current = false
      restoreHold.current = opened.restore
      setRestoreOffer(opened.restore)
      setPayloadState(opened.payload)
      setFormId(result.row.id)
      setNumber(result.row.rfq_number ?? null)
      setStatus(result.row.status)
      setOrigin({
        source: result.row.source ?? 'job_board',
        filesExpected: result.row.files_expected ?? 0,
        submittedAt: result.row.submitted_at ?? null,
        receivedAt: result.row.received_at ?? null,
      })
      setSavedAt(result.row.updated_at)
      updatedAt.current = result.row.updated_at
      baseline.current = JSON.stringify(opened.payload)
      loadedRef.current = true
      setLoaded(true)
    })
  }, [routeId, setPayload])

  useEffect(() => {
    if (!formId) return
    void loadSalesFiles(formId).then((result) => setFiles(result.rows))
  }, [formId])

  const persist = useCallback(async (nextStatus?: SalesFormStatus): Promise<boolean> => {
    return lane.current(async () => {
      const accessNow = accessRef.current
      if (!accessNow.canFill || conflictRef.current || !loadedRef.current) return false
      let requested = nextStatus
      let passes = 0
      let ok = false
      for (;;) {
        passes += 1
        if (passes > 4) return ok
        const current = payloadRef.current
        if (serverPayload.current && blocksBlankOverwrite(serverPayload.current, current, userEdited.current)) {
          setError('This blank form was not saved over the RFQ.')
          return false
        }
        const numberProblems = rfqValueErrors(current)
        if (numberProblems.length) {
          setError(numberProblems[0])
          return false
        }
        const savedJson = JSON.stringify(current)
        const currentStatus = statusRef.current
        const statusToSave = keptFormStatus(currentStatus, requested) as SalesFormStatus
        setSaving(true)
        const result = await saveSalesForm({
          id: formIdRef.current,
          kind: 'rfq',
          title: rfqTitle(current),
          status: statusToSave,
          payload: current,
          actorName: accessNow.actorName,
          actorUserId: accessNow.userId,
          expectedUpdatedAt: formIdRef.current ? updatedAt.current : null,
        })
        setSaving(false)
        if (result.conflict) {
          conflictRef.current = true
          setConflict(true)
          setError('Someone else changed this RFQ. Copy what you need, then reload.')
          return false
        }
        if (result.error || !result.row) {
          setError(result.error ?? 'This was not saved.')
          return false
        }
        formIdRef.current = result.row.id
        statusRef.current = result.row.status
        setFormId(result.row.id)
        setNumber(result.row.rfq_number ?? null)
        setStatus(result.row.status)
        setSavedAt(result.row.updated_at)
        updatedAt.current = result.row.updated_at
        baseline.current = savedJson
        serverPayload.current = current
        userEdited.current = false
        restoreHold.current = false
        setRestoreOffer(false)
        finishSuccessfulSave(localStorage, result.row.id, current, result.row.updated_at)
        setError(null)
        ok = true
        if (!routeIdRef.current) {
          skipLoad.current = result.row.id
          navigate(`/resources/sales/rfq/${result.row.id}/${sectionRef.current}`, { replace: true })
        }
        if (statusToSave === 'submitted' && currentStatus !== 'submitted') {
          const customer = customerByName(customersRef.current, current.customerName)
          if (customer) {
            const assetError = await saveNewAssetsFromRfq(customer.id, current.valves)
            if (assetError) setError(assetError)
          }
        }
        if (statusToSave !== 'draft' && currentStatus !== statusToSave) {
          // Not waited on, so HubSpot can never hold up or undo a submit. The schedule retries a failed send.
          void sendRfqToHubspot(result.row.id).then(() => setHubspotTick((value) => value + 1))
        }
        requested = undefined
        if (JSON.stringify(payloadRef.current) === savedJson) return true
      }
    })
  }, [navigate])

  persistRef.current = persist

  useEffect(() => {
    if (!access.canFill || conflict) return
    const plan = planDraftWrite({
      loaded: loadedRef.current && loaded,
      restoreHold: restoreHold.current,
      payloadJson: JSON.stringify(payload),
      baselineJson: baseline.current,
    })
    if (!plan.write) return
    writeBrowserDraft(localStorage, formId, payload, updatedAt.current)
    if (!plan.save) return
    const timer = window.setTimeout(() => { void persistRef.current() }, 1800)
    return () => window.clearTimeout(timer)
  }, [payload, access.canFill, conflict, formId, loaded, restoreOffer])

  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
      const anchor = (event.target as Element | null)?.closest?.('a[href]')
      if (!anchor) return
      const href = anchor.getAttribute('href')
      if (!href || href.startsWith('http') || href.startsWith('mailto:') || anchor.getAttribute('target') === '_blank') return
      if (JSON.stringify(payloadRef.current) === baseline.current) return
      event.preventDefault()
      event.stopPropagation()
      void persistRef.current().then((ok) => { if (ok) navigate(href) })
    }
    const onLeave = (event: BeforeUnloadEvent) => {
      if (JSON.stringify(payloadRef.current) !== baseline.current) {
        event.preventDefault()
        event.returnValue = ''
      }
    }
    document.addEventListener('click', onClick, true)
    window.addEventListener('beforeunload', onLeave)
    return () => {
      document.removeEventListener('click', onClick, true)
      window.removeEventListener('beforeunload', onLeave)
    }
  }, [navigate])

  function customerRecord(name: string) {
    const customer = customerByName(customers, name)
    if (!customer) return null
    const site = siteChoices(customer)[0]
    const contact = contactChoices(customer)[0]
    return {
      accountManager: customer.salesRepName,
      street: site?.street,
      city: site?.city,
      state: site?.state,
      zip: site?.zip,
      hoursToSite: site?.hours,
      milesToSite: site?.miles,
      contactName: contact?.name || customer.details?.attention,
      jobTitle: contact?.jobTitle,
      email: contact?.email || customer.details?.email,
      phone: contact?.phone || customer.details?.phone,
    }
  }

  function discardBrowserDraft() {
    clearBrowserDraft(localStorage, formId)
    const server = serverPayload.current
    restoreHold.current = false
    setRestoreOffer(false)
    if (!server) return
    setPayloadState(server)
    baseline.current = JSON.stringify(server)
  }

  function keepBrowserDraft() {
    restoreHold.current = false
    userEdited.current = true
    setRestoreOffer(false)
    baseline.current = null
    void persist()
  }

  function chooseCustomer(name: string) {
    const known = listedCustomers.map((item) => item.name)
    const locked = ADDRESS_LOCK_KEYS.some((key) => (payload.locked ?? []).includes(key))
    let base = payload
    if (customerPickNeedsConfirm(name, payload.customerName, known, locked)) {
      const replace = window.confirm('Replace the address and contact you already typed with this customer’s record?')
      if (!replace) {
        setPayload(setPayloadField(payload, 'customerName', name))
        return
      }
      base = unlockAddress(payload)
    }
    const named = setPayloadField(base, 'customerName', name)
    const record = customerRecord(name)
    setPayload(record ? refillCustomer(named, record) : named)
  }

  function chooseSite(name: string) {
    const customer = customerByName(customers, payload.customerName)
    const site = customer ? siteChoices(customer).find((item) => item.label === name) : undefined
    const named = setPayloadField(payload, 'siteName', name)
    setPayload(site ? refillSite(named, site) : named)
  }

  function chooseContact(name: string) {
    const customer = customerByName(customers, payload.customerName)
    const contact = customer ? contactChoices(customer).find((item) => item.name === name) : undefined
    const named = setPayloadField(payload, 'contactName', name)
    setPayload(contact ? refillContact(named, contact) : named)
  }

  async function submit() {
    const blockers = submitBlockers(payload)
    if (blockers.length) {
      setError(`Cannot submit. ${blockers.join('. ')}.`)
      return
    }
    const numbers = rfqValueErrors(payload)
    if (numbers.length) {
      setError(numbers[0])
      return
    }
    const short = crewShortHours(payload)
    if (short > 0 && !window.confirm(`Crew hours are short by ${Math.round(short)}. Submit anyway?`)) return
    const minimum = new Set(blockers)
    const blanks = [
      ...jobBlanks(payload).map((item) => item.label).filter((label) => !minimum.has(label)),
      ...payload.valves.filter((line) => !isValveBlank(line) && valveBlankCount(line) > 0).map((line) => `${valveSummary(line)} has blanks`),
    ]
    if (blanks.length && !window.confirm(`These are still blank:\n\n${blanks.slice(0, 20).join('\n')}\n\nSubmit anyway?`)) return
    const saved = await persist('submitted')
    if (saved) setNotice('Submitted.')
    else setError((current) => current ? `This was not submitted. ${current}` : 'This was not submitted. Nothing was lost.')
  }

  async function markDone() {
    const short = crewShortHours(payload)
    if (short > 0 && !window.confirm(`Crew hours are short by ${Math.round(short)}. Mark this RFQ done anyway?`)) return
    const saved = await persist('done')
    if (saved) setNotice('Marked done.')
    else setError((current) => current ? `This was not marked done. ${current}` : 'This was not marked done.')
  }

  function printForm() {
    const preview = openPreviewWindow()
    showHtmlPreview(buildRfqPrintHtml(payload, number ?? ''), preview)
  }

  const customer = customerByName(customers, payload.customerName)
  const bill = customer?.details
  const addressNote = customer ? shipToNote(shipToNotice(
    {
      street: bill?.ship_street || bill?.bill_street || '',
      city: bill?.ship_city || bill?.bill_city || '',
      state: bill?.ship_state || bill?.bill_state || '',
      zip: bill?.ship_zip || bill?.bill_zip || '',
    },
    { street: payload.street, city: payload.city, state: payload.state, zip: payload.zip },
  )) : null
  const partCount = partsRequestCount(payload)
  const partsNote = partsRequestNote(partCount)
  const sites = customer ? siteChoices(customer) : []
  const contacts = customer ? contactChoices(customer) : []
  const visibleValves = payload.valves
    .map((line, index) => ({ line, index }))
    .filter(({ line }) => {
      if (blanksOnly && valveBlankCount(line) === 0) return false
      const hay = `${line.plantId} ${line.oem} ${line.type} ${line.serial}`.toLowerCase()
      return !valveQuery.trim() || hay.includes(valveQuery.trim().toLowerCase())
    })
    .slice(0, shown)
  const fileCount = files.length
  const goto = (next: Section) => navigate(formId ? `/resources/sales/rfq/${formId}/${next}` : `/resources/sales/rfq/new/${next}`)

  return (
    <div className="rfq">
      <div className="main" style={{ maxWidth: 1240, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div className="spread topbar">
          <div>
            <SalesBackLink />
            <div className="row">
              <h1>{number || 'New RFQ'}</h1>
              {payload.opportunityTitle ? <span>{payload.opportunityTitle}</span> : null}
              <span className="mut">{payload.customerName || 'No customer yet'}</span>
              {sharedCompanyNote(customerByName(listedCustomers, payload.customerName)?.organizationIds, customerCompany.companies, customerCompany.companyId) ? <span className="mut">{sharedCompanyNote(customerByName(listedCustomers, payload.customerName)?.organizationIds, customerCompany.companies, customerCompany.companyId)}</span> : null}
              <span className="chip">{status === 'done' ? 'Done' : status === 'submitted' ? 'Submitted' : 'Draft'}</span>
              {origin.source === 'field' ? <span className="chip">From the field</span> : null}
              {origin.source === 'field' && origin.filesExpected > files.length ? <span className="chip w">{files.length} of {origin.filesExpected} files received</span> : null}
            </div>
          </div>
          <div className="row">
            <span className="mut">{saving ? 'Saving…' : savedAt ? `Saved ${formatWhen(savedAt)}` : 'Not saved yet'}</span>
            <button type="button" className="btn" onClick={printForm}>Print</button>
            {formId && access.canFill ? <button type="button" className="btn" disabled={conflict} onClick={() => void persist(status === 'draft' ? 'draft' : undefined)}>{status === 'draft' ? 'Save draft' : 'Save changes'}</button> : null}
            {status === 'submitted' && access.canFill ? <button type="button" className="btn" disabled={conflict} onClick={() => void markDone()}>Mark done</button> : null}
            {status === 'draft' && access.canFill ? <button type="button" className="btn p" disabled={disabled || conflict} onClick={() => void submit()}>Submit</button> : null}
          </div>
        </div>
        <nav className="tabs" aria-label="RFQ sections">
          {NAV_SECTIONS.map((item) => (
            <a key={item} className={section === item ? 'on' : ''} href={formId ? `/resources/sales/rfq/${formId}/${item}` : `/resources/sales/rfq/new/${item}`} onClick={(event) => { event.preventDefault(); goto(item) }}>
              {item === 'files' ? `Files${fileCount ? ` ${fileCount}` : ''}` : item === 'parts' ? `Parts${partCount ? ` ${partCount}` : ''}` : item[0].toUpperCase() + item.slice(1)}
            </a>
          ))}
        </nav>
        {fieldArrivalNote(origin.source === 'field' ? { source: 'field', submitted_at: origin.submittedAt, received_at: origin.receivedAt } : { source: 'job_board' }, formatWhen) ? (
          <p className="mut">{fieldArrivalNote({ source: 'field', submitted_at: origin.submittedAt, received_at: origin.receivedAt }, formatWhen)}</p>
        ) : null}
        {customersReady && payload.customerName.trim() && !customer ? (
          <div className="banner">
            <p>New customer. Match this name to a customer we already have. This does not create a customer.</p>
            <select aria-label="Match to a customer" defaultValue="" disabled={disabled} onChange={(event) => { if (event.target.value) chooseCustomer(event.target.value) }}>
              <option value="">Match to a customer</option>
              {listedCustomers.map((item) => <option key={item.id} value={item.name}>{item.name}</option>)}
            </select>
          </div>
        ) : null}
        {conflict ? <p className="banner bad">Someone else changed this RFQ. <button type="button" className="btn" onClick={() => window.location.reload()}>Reload</button></p> : null}
        {error ? <p className="banner bad">{error}</p> : null}
        {notice ? <p className="banner info">{notice}</p> : null}
        {restoreOffer ? (
          <p className="banner">Unsaved changes from this browser: <button type="button" className="btn" onClick={keepBrowserDraft}>Keep them</button> <button type="button" className="btn" onClick={discardBrowserDraft}>Discard</button></p>
        ) : null}

        {section === 'job' ? (
          <div className="layout">
            <div className="main">
              {partsNote ? <p className="note">{partsNote}</p> : null}
              <Card title="Customer">
                <div className="grid">
                  <Combo id="rfq-customerName" label="Customer" help={undefined} value={payload.customerName} options={listedCustomers.map((item) => item.name)} disabled={disabled} locked={(payload.locked ?? []).includes('customerName')} onChange={chooseCustomer} />
                  <Combo id="rfq-siteName" label="Site" value={payload.siteName} options={sites.map((item) => item.label)} disabled={disabled} locked={(payload.locked ?? []).includes('siteName')} onChange={chooseSite} />
                  <Combo id="rfq-contactName" label="Contact" value={payload.contactName} options={contacts.map((item) => item.name)} disabled={disabled} locked={(payload.locked ?? []).includes('contactName')} onChange={chooseContact} />
                  <Field id="rfq-accountManager" label="Account manager" value={payload.accountManager} disabled={disabled} locked={(payload.locked ?? []).includes('accountManager')} onChange={(value) => setField('accountManager', value)} />
                </div>
                <div className="row">
                  <button type="button" className="btn" onClick={() => setAddressOpen((value) => !value)}>{addressOpen ? 'Hide address' : 'Edit address'}</button>
                  {addressNote ? <p className="note">{addressNote}</p> : null}
                </div>
                {addressOpen ? (
                  <div className="grid">
                    <Field id="rfq-street" label="Street" wide value={payload.street} disabled={disabled} locked={(payload.locked ?? []).includes('street')} onChange={(value) => setField('street', value)} />
                    <Field id="rfq-city" label="City" value={payload.city} disabled={disabled} locked={(payload.locked ?? []).includes('city')} onChange={(value) => setField('city', value)} />
                    <Field id="rfq-state" label="State" value={payload.state} options={[...US_STATES]} disabled={disabled} locked={(payload.locked ?? []).includes('state')} onChange={(value) => setField('state', value)} />
                    <Field id="rfq-zip" label="ZIP" value={payload.zip} disabled={disabled} locked={(payload.locked ?? []).includes('zip')} onChange={(value) => setField('zip', value)} />
                    <Field id="rfq-jobTitle" label="Job title" value={payload.jobTitle} disabled={disabled} locked={(payload.locked ?? []).includes('jobTitle')} onChange={(value) => setField('jobTitle', value)} />
                    <Field id="rfq-email" label="Email" value={payload.email} disabled={disabled} locked={(payload.locked ?? []).includes('email')} onChange={(value) => setField('email', value)} />
                    <Field id="rfq-phone" label="Phone" value={payload.phone} disabled={disabled} locked={(payload.locked ?? []).includes('phone')} onChange={(value) => setField('phone', value)} />
                  <Field id="rfq-hoursToSite" label="Hours to site" error={nonNegativeError(payload.hoursToSite ?? '')} value={payload.hoursToSite ?? ''} disabled={disabled} locked={(payload.locked ?? []).includes('hoursToSite')} onChange={(value) => setField('hoursToSite', value)} />
                  <Field id="rfq-milesToSite" label="Miles to site" error={nonNegativeError(payload.milesToSite ?? '')} value={payload.milesToSite ?? ''} disabled={disabled} locked={(payload.locked ?? []).includes('milesToSite')} onChange={(value) => setField('milesToSite', value)} />
                  </div>
                ) : (
                  <p className="mut">{[payload.street, payload.city, payload.state, payload.zip].filter(Boolean).join(', ') || 'No address yet'} · {payload.phone || 'No phone'} · {payload.accountManager || 'No account manager'}</p>
                )}
              </Card>
              <Card title="Opportunity">
                <Field id="rfq-opportunity" label="Opportunity title" need={false} wide placeholder="ACME - Unit 7 December outage - gate valves" value={payload.opportunityTitle ?? ''} disabled={disabled} onChange={(value) => setField('opportunityTitle', value)} />
              </Card>
              <Card title="Job type">
                <div className="tiles">
                  {(lists.rfq_job_type ?? RFQ_JOB_TYPES).map((type) => (
                    <label key={type} className="tile">
                      <input type="radio" name="jobType" checked={payload.jobType === type} disabled={disabled} onChange={() => setField('jobType', type)} />
                      <strong>{type}</strong>
                      <small>{RFQ_JOB_NOTES[type] ?? ''}</small>
                    </label>
                  ))}
                </div>
              </Card>
              <Card title="Dates">
                <div className="grid">
                  {jobFieldApplies(payload.jobType, 'firstDay') ? <Field id="rfq-firstDay" label="First possible day of work" type="date" value={payload.firstDay} disabled={disabled} locked={(payload.locked ?? []).includes('firstDay')} onChange={(value) => setField('firstDay', value)} /> : null}
                  {jobFieldApplies(payload.jobType, 'firstDay') ? <Field id="rfq-firstTime" label="Time" type="time" need={false} value={payload.firstTime} disabled={disabled} onChange={(value) => setField('firstTime', value)} /> : null}
                  <Field id="rfq-lastDay" label={lastDayLabel(payload.jobType)} type="date" value={payload.lastDay} disabled={disabled} locked={(payload.locked ?? []).includes('lastDay')} onChange={(value) => setField('lastDay', value)} />
                  <Field id="rfq-lastTime" label="Time" type="time" need={false} value={payload.lastTime} disabled={disabled} onChange={(value) => setField('lastTime', value)} />
                  <Field id="rfq-requiredQuoteDate" label="Required quote date" type="date" value={payload.requiredQuoteDate} disabled={disabled} locked={(payload.locked ?? []).includes('requiredQuoteDate')} onChange={(value) => setField('requiredQuoteDate', value)} />
                  <Field id="rfq-dateSubmitted" label="Date submitted" type="date" value={payload.dateSubmitted} disabled={disabled} locked={(payload.locked ?? []).includes('dateSubmitted')} onChange={(value) => setField('dateSubmitted', value)} />
                  <Field id="rfq-outageStart" label="Outage start" type="date" need={false} value={payload.outageStart} disabled={disabled} onChange={(value) => setField('outageStart', value)} />
                  <Field id="rfq-outageStop" label="Outage stop" type="date" need={false} value={payload.outageStop} disabled={disabled} onChange={(value) => setField('outageStop', value)} />
                </div>
              </Card>
              <Card title="On site">
                <div className="grid">
                  <Seg name="billing" label="Billing" help={RFQ_HELP.billing} value={payload.billing} options={lists.rfq_billing ?? ['Fixed', 'T&M']} disabled={disabled} onChange={(value) => setField('billing', value)} />
                  {jobFieldApplies(payload.jobType, 'safetyHours') ? <Field id="rfq-safetyHours" label="Safety hours" bad={Boolean(safetyHoursError(payload.safetyHours))} error={safetyHoursError(payload.safetyHours)} value={payload.safetyHours} disabled={disabled} locked={(payload.locked ?? []).includes('safetyHours')} onChange={(value) => setField('safetyHours', value)} /> : null}
                  {jobFieldApplies(payload.jobType, 'screening') ? <Field id="rfq-screening" label="Screening" value={payload.screening} options={lists.rfq_screening} disabled={disabled} onChange={(value) => setField('screening', value)} /> : null}
                  {jobFieldApplies(payload.jobType, 'preVisit') ? <Field id="rfq-preVisit" label="Pre-visit" value={payload.preVisit} options={lists.rfq_previsit} disabled={disabled} onChange={(value) => setField('preVisit', value)} /> : null}
                  <Field id="rfq-specialEquipment" label="Special equipment" value={payload.specialEquipment} options={lists.rfq_special_equipment} disabled={disabled} onChange={(value) => setField('specialEquipment', value)} />
                  {jobFieldApplies(payload.jobType, 'crane') ? <Seg name="crane" label="Crane" help={RFQ_HELP.siteRole} value={payload.crane} options={lists.rfq_site_role ?? ['JS', 'Customer', 'Notes', 'N/A']} disabled={disabled} onChange={(value) => setField('crane', value)} /> : null}
                  {jobFieldApplies(payload.jobType, 'scaffold') ? <Seg name="scaffold" label="Scaffold" help={RFQ_HELP.siteRole} value={payload.scaffold} options={lists.rfq_site_role ?? ['JS', 'Customer', 'Notes', 'N/A']} disabled={disabled} onChange={(value) => setField('scaffold', value)} /> : null}
                  {jobFieldApplies(payload.jobType, 'rigPoints') ? <Seg name="rig" label="Rig points" help={RFQ_HELP.siteRole} value={payload.rigPoints} options={lists.rfq_site_role ?? ['JS', 'Customer', 'Notes', 'N/A']} disabled={disabled} onChange={(value) => setField('rigPoints', value)} /> : null}
                  {jobFieldApplies(payload.jobType, 'machining') ? <Field id="rfq-machining" label="Machining" value={payload.machining} options={lists.rfq_machining} disabled={disabled} onChange={(value) => setField('machining', value)} /> : null}
                  {jobFieldApplies(payload.jobType, 'calibrations') ? <Field id="rfq-calibrations" label="Calibrations" help={RFQ_HELP.calibrations} value={payload.calibrations} options={lists.rfq_calibration} disabled={disabled} onChange={(value) => setField('calibrations', value)} /> : null}
                </div>
              </Card>
              <Card title="Quote terms">
                <div className="grid">
                  <Field id="rfq-rep" label="JS rep" value={payload.rep} options={access.reps} disabled={disabled} onChange={(value) => setField('rep', value)} />
                  <Field id="rfq-submittedBy" label="Submitted by" value={payload.submittedBy} options={access.people} disabled={disabled} onChange={(value) => setField('submittedBy', value)} />
                  <Seg name="competitive" label="Competitive pricing" value={payload.competitivePricing} options={lists.rfq_competitive ?? ['YES', 'NO', 'Allied']} disabled={disabled} onChange={(value) => setField('competitivePricing', value)} />
                  {jobFieldApplies(payload.jobType, 'oldParts') ? <Field id="rfq-oldParts" label="Old parts" value={payload.oldParts} options={lists.rfq_old_parts} disabled={disabled} onChange={(value) => setField('oldParts', value)} /> : null}
                  {jobFieldApplies(payload.jobType, 'partsDelivery') ? <Field id="rfq-partsDelivery" label="Parts delivery" value={payload.partsDelivery} options={lists.rfq_parts_delivery} disabled={disabled} onChange={(value) => setField('partsDelivery', value)} /> : null}
                </div>
                <Field id="rfq-comments" label="Comments" textarea need={false} value={payload.comments} disabled={disabled} onChange={(value) => setField('comments', value)} />
                <Field id="rfq-quoteNotes" label="Notes for quoting" textarea need={false} value={payload.quoteNotes} disabled={disabled} onChange={(value) => setField('quoteNotes', value)} />
              </Card>
            </div>
            <aside className="side">
              <BlankList items={jobBlanks(payload)} />
              <section className="card">
                <h2>This RFQ</h2>
                <p>Quote due {payload.requiredQuoteDate || '—'}</p>
                <p>{rfqListSummary(payload)}</p>
              </section>
              {formId && status !== 'draft' ? (
                <RfqHubspotPanel key={formId} formId={formId} customerName={payload.customerName} tick={hubspotTick} canSend={access.canFill} canMatch={access.canEditSalesRecords} canSeeAmount={access.canReadCosts} />
              ) : null}
            </aside>
          </div>
        ) : null}

        {section === 'valves' && !finding ? (
          <ValveSection
            payload={payload}
            setPayload={setPayload}
            disabled={disabled}
            lists={lists}
            oems={oems}
            visible={visibleValves}
            openValve={openValve}
            setOpenValve={setOpenValve}
            valveQuery={valveQuery}
            setValveQuery={setValveQuery}
            blanksOnly={blanksOnly}
            setBlanksOnly={setBlanksOnly}
            shown={shown}
            setShown={setShown}
            pasteOpen={pasteOpen}
            setPasteOpen={setPasteOpen}
            pasteText={pasteText}
            setPasteText={setPasteText}
            canFind={Boolean(customer)}
            onFind={() => setFinding(true)}
            files={files}
            formId={formId}
            onUploaded={(row) => setFiles((current) => [...current.filter((item) => item.id !== row.id), row])}
            accessName={access.actorName}
            accessId={access.userId}
            onNeedSave={async () => (await persist(status === 'draft' ? 'draft' : undefined)) ? formIdRef.current : null}
          />
        ) : null}
        {section === 'valves' && finding && customer ? (
          <FindValves
            customer={customer}
            onBack={() => setFinding(false)}
            onCopy={(lines) => {
              const result = copyValvesOntoRfq(payload, lines)
              setPayload(result.payload)
              setNotice(`${result.added} added, ${result.skipped} already on the RFQ`)
              setFinding(false)
              setOpenValve(result.payload.valves.length - 1)
            }}
          />
        ) : null}
        {section === 'parts' ? (
          <PartsSection payload={payload} setPayload={setPayload} disabled={disabled} lists={lists} oems={oems} reps={access.reps} openPart={openPart} setOpenPart={setOpenPart} files={files} formId={formId} accessName={access.actorName} accessId={access.userId} onUploaded={(row) => setFiles((current) => [...current.filter((item) => item.id !== row.id), row])} onNeedSave={async () => (await persist(status === 'draft' ? 'draft' : undefined)) ? formIdRef.current : null} />
        ) : null}
        {section === 'files' ? (
          <FilesSection files={files} payload={payload} formId={formId} disabled={disabled} actorName={access.actorName} actorUserId={access.userId} canManage={access.isAdmin || access.isManager} onChange={setFiles} onNeedSave={async () => (await persist(status === 'draft' ? 'draft' : undefined)) ? formIdRef.current : null} onTag={(plantId) => setPayload((current) => markTagPhotos(current, plantId))} />
        ) : null}
        {section === 'estimate' ? (
          <>
            {partsNote ? <p className="note">{partsNote}</p> : null}
            <RfqEstimateSection payload={payload} setPayload={setPayload} formId={formId} canReadCosts={access.canReadCosts} actorName={access.actorName} disabled={disabled} status={status} />
          </>
        ) : null}
        {section === 'send' ? (
          <section className="card">
            <h2>Send</h2>
            <p>Email sending is not set up yet. Print or download the PDF instead.</p>
            <button type="button" className="btn" onClick={printForm}>Print</button>
          </section>
        ) : null}
        <div className="foot">
          <button type="button" className="btn" onClick={() => {
            const index = NAV_SECTIONS.indexOf(section as typeof NAV_SECTIONS[number])
            if (index <= 0) navigate('/resources/sales')
            else goto(NAV_SECTIONS[index - 1])
          }}>Back</button>
          {section !== 'estimate' && section !== 'send' ? <button type="button" className="btn" onClick={() => goto(NAV_SECTIONS[NAV_SECTIONS.indexOf(section as typeof NAV_SECTIONS[number]) + 1])}>Next</button> : null}
          {status === 'draft' && access.canFill ? <button type="button" className="btn p" disabled={disabled || conflict} onClick={() => void submit()}>Submit</button> : null}
        </div>
      </div>
    </div>
  )
}

function ValveSection(props: {
  payload: RfqPayload
  setPayload: (next: RfqPayload | ((current: RfqPayload) => RfqPayload)) => void
  disabled: boolean
  lists: RfqLists
  oems: string[]
  visible: Array<{ line: RfqPayload['valves'][number]; index: number }>
  openValve: number | null
  setOpenValve: (index: number | null) => void
  valveQuery: string
  setValveQuery: (value: string) => void
  blanksOnly: boolean
  setBlanksOnly: (value: boolean) => void
  shown: number
  setShown: (value: number) => void
  pasteOpen: boolean
  setPasteOpen: (value: boolean) => void
  pasteText: string
  setPasteText: (value: string) => void
  canFind: boolean
  onFind: () => void
  files: SalesFileRow[]
  formId: number | null
  onUploaded: (row: SalesFileRow) => void
  accessName: string
  accessId: string | null
  onNeedSave: () => Promise<number | null>
}) {
  const preview = useMemo(() => parseValvePaste(props.pasteText), [props.pasteText])
  const blanks = props.payload.valves.flatMap((line, index) => valveBlankCount(line) ? [{ id: `valve-${index}-plantId`, label: `${valveSummary(line)} has blanks` }] : [])
  return (
    <div className="layout">
      <div className="main">
        <div className="spread">
          <h2>Valves</h2>
          <div className="row">
            <button type="button" className="btn" disabled={!props.canFind} onClick={props.onFind}>Find customer valves</button>
            <button type="button" className="btn" disabled={props.disabled || props.payload.valves.length >= VALVE_CAP} onClick={() => {
              props.setPayload((current) => ({ ...current, valves: [...current.valves, emptyValveLine()] }))
              props.setOpenValve(props.payload.valves.length)
            }}>Add a valve</button>
            <button type="button" className="btn" onClick={() => props.setPasteOpen(true)}>Paste from Excel</button>
          </div>
        </div>
        <div className="grid">
          <label className="f"><span>Search</span><input value={props.valveQuery} onChange={(event) => props.setValveQuery(event.target.value)} /></label>
          <label className="row"><input type="checkbox" checked={props.blanksOnly} onChange={(event) => props.setBlanksOnly(event.target.checked)} /> Show only valves with blanks</label>
        </div>
        {props.pasteOpen ? (
          <section className="card">
            <h2>Paste from Excel</h2>
            <p className="mut">Columns, in order: Plant ID, Size, Class, Type, OEM, Model, SN, Application, System, Unit, Parts by, Work Scope.</p>
            <textarea value={props.pasteText} onChange={(event) => props.setPasteText(event.target.value)} />
            <p>{preview.length} rows read.</p>
            {preview.slice(0, 8).map((line) => <p key={line.id}>{valveSummary(line)}</p>)}
            <div className="row">
              <button type="button" className="btn p" disabled={!preview.length || props.disabled} onClick={() => { props.setPayload((current) => addPastedValves(current, preview)); props.setPasteOpen(false); props.setPasteText('') }}>Add these cards</button>
              <button type="button" className="btn" onClick={() => props.setPasteOpen(false)}>Cancel</button>
            </div>
          </section>
        ) : null}
        {props.visible.map(({ line, index }) => {
          const open = props.openValve === index
          return (
            <div key={line.id} className={`o${open ? ' open' : ''}`}>
              <button type="button" className="head" onClick={() => props.setOpenValve(open ? null : index)}>
                <strong>{valveSummary(line)}</strong>
                <span className="chip w">{valveBlankCount(line)} blank</span>
                <span>{open ? 'Close' : 'Open'}</span>
              </button>
              {open ? (
                <div className="body">
                  <div className="grp">
                    <h3>What is it</h3>
                    <div className="grid">
                      <Field id={`valve-${index}-plantId`} label="Plant ID" help={RFQ_HELP.plantId} value={line.plantId} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, valves: current.valves.map((item, itemIndex) => itemIndex === index ? { ...item, plantId: value } : item) }))} />
                      <Field id={`valve-${index}-size`} label="Size" help={RFQ_HELP.size} value={line.size} options={RFQ_SIZES} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, valves: current.valves.map((item, itemIndex) => itemIndex === index ? { ...item, size: value } : item) }))} />
                      <Field id={`valve-${index}-class`} label="Class" help={RFQ_HELP.unknown} value={line.valveClass} options={RFQ_CLASSES} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, valves: current.valves.map((item, itemIndex) => itemIndex === index ? { ...item, valveClass: value } : item) }))} />
                      <Field id={`valve-${index}-type`} label="Type" value={line.type} options={RFQ_VALVE_TYPE_OPTIONS} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, valves: current.valves.map((item, itemIndex) => itemIndex === index ? { ...item, type: value } : item) }))} />
                      <Combo id={`valve-${index}-oem`} label="OEM" help={RFQ_HELP.identity} value={line.oem} options={props.oems} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, valves: current.valves.map((item, itemIndex) => itemIndex === index ? { ...item, oem: value } : item) }))} />
                      <Field id={`valve-${index}-model`} label="Model" help={RFQ_HELP.identity} value={line.model} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, valves: current.valves.map((item, itemIndex) => itemIndex === index ? { ...item, model: value } : item) }))} />
                      <Field id={`valve-${index}-serial`} label="Serial" help={RFQ_HELP.identity} value={line.serial} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, valves: current.valves.map((item, itemIndex) => itemIndex === index ? { ...item, serial: value } : item) }))} />
                    </div>
                  </div>
                  <div className="grp">
                    <h3>Where does it sit</h3>
                    <div className="grid">
                      <Field id={`valve-${index}-application`} label="Application" value={line.application} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, valves: current.valves.map((item, itemIndex) => itemIndex === index ? { ...item, application: value } : item) }))} />
                      <Field id={`valve-${index}-system`} label="System" value={line.system} options={props.lists.rfq_system} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, valves: current.valves.map((item, itemIndex) => itemIndex === index ? { ...item, system: value } : item) }))} />
                      <Field id={`valve-${index}-unit`} label="Unit" help={RFQ_HELP.unit} value={line.unit} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, valves: current.valves.map((item, itemIndex) => itemIndex === index ? { ...item, unit: value } : item) }))} />
                    </div>
                  </div>
                  <div className="grp">
                    <h3>What are we doing</h3>
                    <Seg name={`parts-${index}`} label="Parts by" help={RFQ_HELP.partsBy} value={line.partsBy} options={props.lists.rfq_parts_by ?? ['JS', 'Cust', 'Notes', 'N/A']} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, valves: current.valves.map((item, itemIndex) => itemIndex === index ? { ...item, partsBy: value } : item) }))} />
                    <Combo id={`valve-${index}-scope`} label="Work scope" value={line.workScope} options={[...(props.lists.rfq_work_scope ?? []), 'any text [Basic Report]', 'any text [No Report]']} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, valves: current.valves.map((item, itemIndex) => itemIndex === index ? { ...item, workScope: value } : item) }))} />
                    <Field id={`valve-${index}-wo`} label="Shop work order" need={false} value={line.shopWo ?? ''} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, valves: current.valves.map((item, itemIndex) => itemIndex === index ? { ...item, shopWo: value } : item) }))} />
                  </div>
                  <details>
                    <summary>More details</summary>
                    <div className="grid">
                      <Field id={`valve-${index}-bonnet`} label="Bonnet" need={false} value={line.bonnetType} options={props.lists.rfq_bonnet} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, valves: current.valves.map((item, itemIndex) => itemIndex === index ? { ...item, bonnetType: value } : item) }))} />
                      <Field id={`valve-${index}-body`} label="Body material" need={false} value={line.bodyMaterial} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, valves: current.valves.map((item, itemIndex) => itemIndex === index ? { ...item, bodyMaterial: value } : item) }))} />
                      <Field id={`valve-${index}-set`} label="Set pressure" need={false} value={line.setPressure} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, valves: current.valves.map((item, itemIndex) => itemIndex === index ? { ...item, setPressure: value } : item) }))} />
                      <Field id={`valve-${index}-cap`} label="Capacity" need={false} value={line.capacity} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, valves: current.valves.map((item, itemIndex) => itemIndex === index ? { ...item, capacity: value } : item) }))} />
                      <Field id={`valve-${index}-asme`} label="ASME stamp" need={false} value={line.asmeStamp} options={props.lists.rfq_asme} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, valves: current.valves.map((item, itemIndex) => itemIndex === index ? { ...item, asmeStamp: value } : item) }))} />
                      <Field id={`valve-${index}-spring`} label="Spring #" need={false} value={line.springNumber} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, valves: current.valves.map((item, itemIndex) => itemIndex === index ? { ...item, springNumber: value } : item) }))} />
                      <Field id={`valve-${index}-range`} label="Spring range" need={false} value={line.springRange} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, valves: current.valves.map((item, itemIndex) => itemIndex === index ? { ...item, springRange: value } : item) }))} />
                      <Field id={`valve-${index}-actoem`} label="Actuator OEM" need={false} value={line.actOem} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, valves: current.valves.map((item, itemIndex) => itemIndex === index ? { ...item, actOem: value } : item) }))} />
                      <Field id={`valve-${index}-actmodel`} label="Actuator model" need={false} value={line.actModel} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, valves: current.valves.map((item, itemIndex) => itemIndex === index ? { ...item, actModel: value } : item) }))} />
                      <Field id={`valve-${index}-actsize`} label="Actuator size" need={false} value={line.actSize} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, valves: current.valves.map((item, itemIndex) => itemIndex === index ? { ...item, actSize: value } : item) }))} />
                      <Field id={`valve-${index}-actsn`} label="Actuator serial" need={false} value={line.actSerial} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, valves: current.valves.map((item, itemIndex) => itemIndex === index ? { ...item, actSerial: value } : item) }))} />
                    </div>
                  </details>
                  <PhotoStrip files={props.files.filter((file) => file.line_id === line.id)} formId={props.formId} lineKind="valve" lineId={line.id ?? ''} disabled={props.disabled} actorName={props.accessName} actorUserId={props.accessId} onUploaded={props.onUploaded} onNeedSave={props.onNeedSave} onTag={() => props.setPayload((current) => markTagPhotos(current, line.plantId))} />
                  <div className="row">
                    <button type="button" className="btn" disabled={props.disabled || props.payload.valves.length >= VALVE_CAP} onClick={() => {
                      const copy = copyValveLine(line)
                      props.setPayload((current) => ({ ...current, valves: [...current.valves.slice(0, index + 1), copy, ...current.valves.slice(index + 1)] }))
                      props.setOpenValve(index + 1)
                    }}>Make a copy</button>
                    <button type="button" className="btn danger" disabled={props.disabled} onClick={() => {
                      if (!window.confirm('Remove this valve? Its photos move to the whole job.')) return
                      if (line.id) void moveFilesToJob(line.id)
                      props.setPayload((current) => ({ ...current, valves: current.valves.filter((_, itemIndex) => itemIndex !== index) }))
                      props.setOpenValve(null)
                    }}>Remove</button>
                  </div>
                </div>
              ) : null}
            </div>
          )
        })}
        {props.shown < props.payload.valves.length ? <button type="button" className="btn" onClick={() => props.setShown(props.shown + 24)}>Load more</button> : null}
      </div>
      <aside className="side">
        {props.payload.valves.length === 0 ? (
          <section className="card"><h2>No valves yet. Add a valve.</h2></section>
        ) : (
          <BlankList items={blanks} />
        )}
      </aside>
    </div>
  )
}

function PartsSection(props: {
  payload: RfqPayload
  setPayload: (next: RfqPayload | ((current: RfqPayload) => RfqPayload)) => void
  disabled: boolean
  lists: RfqLists
  oems: string[]
  openPart: string | null
  setOpenPart: (id: string | null) => void
  reps: string[]
  files: SalesFileRow[]
  formId: number | null
  accessName: string
  accessId: string | null
  onUploaded: (row: SalesFileRow) => void
  onNeedSave: () => Promise<number | null>
}) {
  const [more, setMore] = useState<Record<string, boolean>>({})
  const plantIds = props.payload.valves.map((line) => line.plantId).filter((id) => id.trim())
  return (
    <div className="main">
      <Card title="Parts page">
        <div className="grid">
          <Field id="rfq-partsRequestedDelivery" label="Requested delivery" value={props.payload.partsRequestedDelivery} disabled={props.disabled} locked={(props.payload.locked ?? []).includes('partsRequestedDelivery')} onChange={(value) => props.setPayload((current) => setPayloadField(current, 'partsRequestedDelivery', value))} />
          <Field id="rfq-partsRep" label="JS rep" value={props.payload.partsRep} options={props.reps} disabled={props.disabled} onChange={(value) => props.setPayload((current) => setPayloadField(current, 'partsRep', value))} />
          <Seg name="partsCompetitive" label="Competitive pricing" value={props.payload.partsCompetitive} options={props.lists.rfq_competitive ?? ['YES', 'NO', 'Allied']} disabled={props.disabled} onChange={(value) => props.setPayload((current) => setPayloadField(current, 'partsCompetitive', value))} />
          <Field id="rfq-needQuoteBy" label="Need quote by" type="date" value={props.payload.needQuoteBy} disabled={props.disabled} onChange={(value) => props.setPayload((current) => setPayloadField(current, 'needQuoteBy', value))} />
          <Field id="rfq-quoteTrim" label="Quote trim" need={false} value={props.payload.quoteTrim} options={props.lists.rfq_trim_quote} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, quoteTrim: value }))} />
          <Field id="rfq-quoteTrimKit" label="Quote JS trim kit" need={false} value={props.payload.quoteTrimKit} options={props.lists.rfq_trim_kit} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, quoteTrimKit: value }))} />
        </div>
      </Card>
      <div className="spread"><h2>Quote valves</h2><button type="button" className="btn" disabled={props.disabled} onClick={() => { const line = emptyQuoteValve(); props.setPayload((current) => ({ ...current, quoteValves: [...current.quoteValves, line] })); props.setOpenPart(line.id ?? null) }}>Add a valve</button></div>
      {props.payload.quoteValves.map((line, index) => (
        <div key={line.id} className={`o${props.openPart === line.id ? ' open' : ''}`}>
          <button type="button" className="head" onClick={() => props.setOpenPart(props.openPart === line.id ? null : line.id ?? null)}><strong>{line.plantId || 'Quote valve'} · qty {line.qty || '—'}</strong><span>{props.openPart === line.id ? 'Close' : 'Open'}</span></button>
          {props.openPart === line.id ? (
            <div className="body grid">
              <Combo id={`q-${index}-pid`} label="Plant ID" value={line.plantId} options={plantIds} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, quoteValves: current.quoteValves.map((item, itemIndex) => itemIndex === index ? fillFromServiceValve(setQuoteField(item, 'plantId', value), current.valves.find((valve) => valve.plantId.trim().toLowerCase() === value.trim().toLowerCase()), 'quote') : item) }))} />
              <Field id={`q-${index}-qty`} label="Quantity" help={RFQ_HELP.qty} error={quantityError(line.qty, Boolean(line.oem.trim() || line.type.trim() || line.plantId.trim() || line.details.trim()))} value={line.qty} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, quoteValves: current.quoteValves.map((item, itemIndex) => itemIndex === index ? setQuoteField(item, 'qty', value) : item) }))} />
              <Field id={`q-${index}-oem`} label="OEM" value={line.oem} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, quoteValves: current.quoteValves.map((item, itemIndex) => itemIndex === index ? setQuoteField(item, 'oem', value) : item) }))} />
              <Field id={`q-${index}-brand`} label="Preferred brand" value={line.preferredBrand} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, quoteValves: current.quoteValves.map((item, itemIndex) => itemIndex === index ? setQuoteField(item, 'preferredBrand', value) : item) }))} />
              <Field id={`q-${index}-size`} label="Size" value={line.size} options={RFQ_SIZES} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, quoteValves: current.quoteValves.map((item, itemIndex) => itemIndex === index ? setQuoteField(item, 'size', value) : item) }))} />
              <Field id={`q-${index}-class`} label="Class" value={line.valveClass} options={RFQ_CLASSES} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, quoteValves: current.quoteValves.map((item, itemIndex) => itemIndex === index ? setQuoteField(item, 'valveClass', value) : item) }))} />
              <Field id={`q-${index}-type`} label="Type" value={line.type} options={RFQ_VALVE_TYPE_OPTIONS} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, quoteValves: current.quoteValves.map((item, itemIndex) => itemIndex === index ? setQuoteField(item, 'type', value) : item) }))} />
              <Field id={`q-${index}-details`} label="SN / misc details" value={line.details} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, quoteValves: current.quoteValves.map((item, itemIndex) => itemIndex === index ? setQuoteField(item, 'details', value) : item) }))} />
              <button type="button" className="btn" onClick={() => setMore((current) => ({ ...current, [line.id ?? '']: !current[line.id ?? ''] }))}>{more[line.id ?? ''] ? 'Hide details' : 'More details'}</button>
              {more[line.id ?? ''] ? (
                <>
                  <Field id={`q-${index}-tag`} label="Got tag pic?" need={false} value={line.tagPic} options={props.lists.rfq_tag_pic} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, quoteValves: current.quoteValves.map((item, itemIndex) => itemIndex === index ? setQuoteField(item, 'tagPic', value) : item) }))} />
                  <Field id={`q-${index}-end`} label="End type" need={false} value={line.endType} options={props.lists.rfq_end_type} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, quoteValves: current.quoteValves.map((item, itemIndex) => itemIndex === index ? setQuoteField(item, 'endType', value) : item) }))} />
                  <Field id={`q-${index}-sch`} label="Schedule" need={false} value={line.schedule} options={props.lists.rfq_schedule} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, quoteValves: current.quoteValves.map((item, itemIndex) => itemIndex === index ? setQuoteField(item, 'schedule', value) : item) }))} />
                  <Field id={`q-${index}-man`} label="Manual / auto" need={false} value={line.manualAuto} options={props.lists.rfq_manual_auto} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, quoteValves: current.quoteValves.map((item, itemIndex) => itemIndex === index ? setQuoteField(item, 'manualAuto', value) : item) }))} />
                  <Field id={`q-${index}-svc`} label="Service type" need={false} value={line.serviceType} options={props.lists.rfq_service_type} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, quoteValves: current.quoteValves.map((item, itemIndex) => itemIndex === index ? setQuoteField(item, 'serviceType', value) : item) }))} />
                </>
              ) : null}
              <button type="button" className="btn danger" disabled={props.disabled} onClick={() => props.setPayload((current) => ({ ...current, quoteValves: current.quoteValves.filter((_, itemIndex) => itemIndex !== index) }))}>Remove</button>
            </div>
          ) : null}
        </div>
      ))}
      <div className="spread"><h2>Actuators</h2><button type="button" className="btn" disabled={props.disabled} onClick={() => { const line = emptyActuatorLine(); props.setPayload((current) => ({ ...current, actuators: [...current.actuators, line] })); props.setOpenPart(line.id ?? null) }}>Add an actuator</button></div>
      {props.payload.actuators.map((line, index) => (
        <div key={line.id} className={`o${props.openPart === line.id ? ' open' : ''}`}>
          <button type="button" className="head" onClick={() => props.setOpenPart(props.openPart === line.id ? null : line.id ?? null)}><strong>{line.plantId || 'Actuator'} · qty {line.qty || '—'}</strong></button>
          {props.openPart === line.id ? (
            <div className="body grid">
              <Combo id={`a-${index}-pid`} label="Plant ID" value={line.plantId} options={plantIds} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, actuators: current.actuators.map((item, itemIndex) => itemIndex === index ? fillFromServiceValve(setActuatorField(item, 'plantId', value), current.valves.find((valve) => valve.plantId.trim().toLowerCase() === value.trim().toLowerCase()), 'actuator') : item) }))} />
              <Field id={`a-${index}-qty`} label="Quantity" help={RFQ_HELP.qty} error={quantityError(line.qty, Boolean(line.oem.trim() || line.type.trim() || line.plantId.trim() || line.sizeModel.trim()))} value={line.qty} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, actuators: current.actuators.map((item, itemIndex) => itemIndex === index ? setActuatorField(item, 'qty', value) : item) }))} />
              <Field id={`a-${index}-oem`} label="OEM" value={line.oem} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, actuators: current.actuators.map((item, itemIndex) => itemIndex === index ? setActuatorField(item, 'oem', value) : item) }))} />
              <Field id={`a-${index}-brand`} label="Preferred brand" value={line.preferredBrand} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, actuators: current.actuators.map((item, itemIndex) => itemIndex === index ? setActuatorField(item, 'preferredBrand', value) : item) }))} />
              <Field id={`a-${index}-size`} label="Size / model" value={line.sizeModel} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, actuators: current.actuators.map((item, itemIndex) => itemIndex === index ? setActuatorField(item, 'sizeModel', value) : item) }))} />
              <Field id={`a-${index}-type`} label="Type" value={line.type} options={props.lists.rfq_actuator_type} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, actuators: current.actuators.map((item, itemIndex) => itemIndex === index ? setActuatorField(item, 'type', value) : item) }))} />
              <button type="button" className="btn" onClick={() => setMore((current) => ({ ...current, [line.id ?? '']: !current[line.id ?? ''] }))}>{more[line.id ?? ''] ? 'Hide details' : 'More details'}</button>
              {more[line.id ?? ''] ? (
                <>
                  <Field id={`a-${index}-tag`} label="Got tag pic?" need={false} value={line.tagPic} options={props.lists.rfq_tag_pic} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, actuators: current.actuators.map((item, itemIndex) => itemIndex === index ? setActuatorField(item, 'tagPic', value) : item) }))} />
                  <Field id={`a-${index}-ac`} label="AC / DC" need={false} value={line.acDc} options={props.lists.rfq_actuator_type.length ? ['AC', 'DC'] : ['AC', 'DC']} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, actuators: current.actuators.map((item, itemIndex) => itemIndex === index ? setActuatorField(item, 'acDc', value) : item) }))} />
                  <Field id={`a-${index}-temp`} label="System temp" need={false} value={line.systemTemp} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, actuators: current.actuators.map((item, itemIndex) => itemIndex === index ? setActuatorField(item, 'systemTemp', value) : item) }))} />
                  <Field id={`a-${index}-pres`} label="System pressure" need={false} value={line.systemPres} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, actuators: current.actuators.map((item, itemIndex) => itemIndex === index ? setActuatorField(item, 'systemPres', value) : item) }))} />
                  <Field id={`a-${index}-fb`} label="Feedback" need={false} value={line.feedback} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, actuators: current.actuators.map((item, itemIndex) => itemIndex === index ? setActuatorField(item, 'feedback', value) : item) }))} />
                  <Field id={`a-${index}-fail`} label="Fail mode" need={false} value={line.failMode} options={props.lists.rfq_fail_mode} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, actuators: current.actuators.map((item, itemIndex) => itemIndex === index ? setActuatorField(item, 'failMode', value) : item) }))} />
                  <Field id={`a-${index}-sec`} label="Seconds to stroke" need={false} value={line.seconds} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, actuators: current.actuators.map((item, itemIndex) => itemIndex === index ? setActuatorField(item, 'seconds', value) : item) }))} />
                  <Field id={`a-${index}-stem`} label="Stem diameter / pitch / lead" need={false} value={line.stem} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, actuators: current.actuators.map((item, itemIndex) => itemIndex === index ? setActuatorField(item, 'stem', value) : item) }))} />
                </>
              ) : null}
              <button type="button" className="btn danger" disabled={props.disabled} onClick={() => props.setPayload((current) => ({ ...current, actuators: current.actuators.filter((_, itemIndex) => itemIndex !== index) }))}>Remove</button>
            </div>
          ) : null}
        </div>
      ))}
      <div className="spread"><h2>Parts</h2><button type="button" className="btn" disabled={props.disabled} onClick={() => { const line = emptyPartLine(); props.setPayload((current) => ({ ...current, parts: [...current.parts, line] })); props.setOpenPart(line.id ?? null) }}>Add a part</button></div>
      {props.payload.parts.map((line, index) => (
        <div key={line.id} className={`o${props.openPart === line.id ? ' open' : ''}`}>
          <button type="button" className="head" onClick={() => props.setOpenPart(props.openPart === line.id ? null : line.id ?? null)}><strong>{line.description || line.plantId || 'Part'} · qty {line.qty || '—'}</strong></button>
          {props.openPart === line.id ? (
            <div className="body grid">
              <Combo id={`p-${index}-pid`} label="Plant ID" value={line.plantId} options={plantIds} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, parts: current.parts.map((item, itemIndex) => itemIndex === index ? fillFromServiceValve(setPartField(item, 'plantId', value), current.valves.find((valve) => valve.plantId.trim().toLowerCase() === value.trim().toLowerCase()), 'part') : item) }))} />
              <Field id={`p-${index}-qty`} label="Quantity" help={RFQ_HELP.qty} error={quantityError(line.qty, Boolean(line.description.trim() || line.oem.trim() || line.plantId.trim() || line.oemPartNumber.trim()))} value={line.qty} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, parts: current.parts.map((item, itemIndex) => itemIndex === index ? setPartField(item, 'qty', value) : item) }))} />
              <Field id={`p-${index}-oem`} label="OEM" value={line.oem} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, parts: current.parts.map((item, itemIndex) => itemIndex === index ? setPartField(item, 'oem', value) : item) }))} />
              <Field id={`p-${index}-brand`} label="Preferred brand" value={line.preferredBrand} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, parts: current.parts.map((item, itemIndex) => itemIndex === index ? setPartField(item, 'preferredBrand', value) : item) }))} />
              <Field id={`p-${index}-size`} label="Size" value={line.size} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, parts: current.parts.map((item, itemIndex) => itemIndex === index ? setPartField(item, 'size', value) : item) }))} />
              <Field id={`p-${index}-desc`} label="Description" value={line.description} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, parts: current.parts.map((item, itemIndex) => itemIndex === index ? setPartField(item, 'description', value) : item) }))} />
              <Field id={`p-${index}-details`} label="SN / model / application" value={line.details} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, parts: current.parts.map((item, itemIndex) => itemIndex === index ? setPartField(item, 'details', value) : item) }))} />
              <Field id={`p-${index}-tag`} label="Got tag pic?" need={false} value={line.tagPic} options={props.lists.rfq_tag_pic} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, parts: current.parts.map((item, itemIndex) => itemIndex === index ? setPartField(item, 'tagPic', value) : item) }))} />
              <Field id={`p-${index}-oempn`} label="OEM part #" need={false} value={line.oemPartNumber} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, parts: current.parts.map((item, itemIndex) => itemIndex === index ? setPartField(item, 'oemPartNumber', value) : item) }))} />
              <Field id={`p-${index}-cpn`} label="Customer P/N" need={false} value={line.customerPartNumber} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, parts: current.parts.map((item, itemIndex) => itemIndex === index ? setPartField(item, 'customerPartNumber', value) : item) }))} />
              <Field id={`p-${index}-wo`} label="Shop work order" need={false} value={line.shopWo ?? ''} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, parts: current.parts.map((item, itemIndex) => itemIndex === index ? { ...item, shopWo: value } : item) }))} />
              <Field id={`p-${index}-rma`} label="RMA #" need={false} readOnly value={line.rma} />
              <PhotoStrip files={props.files.filter((file) => file.line_id === line.id)} formId={props.formId} lineKind="part" lineId={line.id ?? ''} disabled={props.disabled} actorName={props.accessName} actorUserId={props.accessId} onUploaded={props.onUploaded} onNeedSave={props.onNeedSave} />
              <button type="button" className="btn danger" disabled={props.disabled} onClick={() => props.setPayload((current) => ({ ...current, parts: current.parts.filter((_, itemIndex) => itemIndex !== index) }))}>Remove</button>
            </div>
          ) : null}
        </div>
      ))}
      <Field id="rfq-known" label="Known issues" textarea need={false} value={props.payload.knownIssues} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, knownIssues: value }))} />
      <Field id="rfq-partsComments" label="Parts comments" textarea need={false} value={props.payload.partsComments} disabled={props.disabled} onChange={(value) => props.setPayload((current) => ({ ...current, partsComments: value }))} />
    </div>
  )
}

function PhotoStrip(props: {
  files: SalesFileRow[]
  formId: number | null
  lineKind: 'job' | 'valve' | 'part'
  lineId: string
  disabled: boolean
  actorName: string
  actorUserId: string | null
  onUploaded: (row: SalesFileRow) => void
  onNeedSave: () => Promise<number | null>
  onTag?: () => void
}) {
  const camera = useRef<HTMLInputElement | null>(null)
  const [kind, setKind] = useState<SalesFileType>('photo')
  const [progress, setProgress] = useState<string | null>(null)
  const [failed, setFailed] = useState<{ file: File; fileType: SalesFileType; error: string } | null>(null)
  async function send(file: File, fileType: SalesFileType) {
    let formId = props.formId
    if (!formId) formId = await props.onNeedSave()
    if (!formId) {
      setFailed({ file, fileType, error: 'The RFQ was not saved, so the picture was not uploaded.' })
      return
    }
    setProgress(file.name)
    const result = await uploadSalesFile({
      formId, file, lineKind: props.lineKind, lineId: props.lineId, fileType,
      actorName: props.actorName, actorUserId: props.actorUserId,
      onProgress: (pct) => setProgress(`${file.name} ${pct}%`),
    })
    setProgress(null)
    if (result.row) {
      setFailed(null)
      props.onUploaded(result.row)
      if (fileType === 'tag') props.onTag?.()
    } else setFailed({ file, fileType, error: result.error ?? 'Upload failed' })
  }
  return (
    <div className="photos">
      {props.files.map((file) => <FileThumb key={file.id} file={file} />)}
      <label className="f"><span>Picture type</span>
        <select value={kind} onChange={(event) => setKind(event.target.value as SalesFileType)}>
          <option value="photo">Photo</option>
          <option value="tag">Tag photo</option>
        </select>
      </label>
      <button type="button" className="btn" disabled={props.disabled} onClick={() => camera.current?.click()}>Take a picture</button>
      <input ref={camera} hidden type="file" accept="image/*" capture="environment" onChange={(event) => {
        const file = event.target.files?.[0]
        event.target.value = ''
        if (file) void send(file, kind)
      }} />
      {progress ? <p>Uploading {progress}</p> : null}
      {failed ? <p className="banner bad">{failed.error} <button type="button" className="btn" onClick={() => void send(failed.file, failed.fileType)}>Retry</button></p> : null}
    </div>
  )
}

function FileThumb({ file }: { file: SalesFileRow }) {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => { void signedFileUrl(file.storage_path).then(setUrl) }, [file.storage_path])
  if (!url || !file.mime_type.startsWith('image/')) return <span className="chip">{file.name}</span>
  return <img src={url} alt={file.name} />
}

function FilesSection(props: {
  files: SalesFileRow[]
  payload: RfqPayload
  formId: number | null
  disabled: boolean
  actorName: string
  actorUserId: string | null
  canManage: boolean
  onChange: (next: SalesFileRow[] | ((current: SalesFileRow[]) => SalesFileRow[])) => void
  onNeedSave: () => Promise<number | null>
  onTag: (plantId: string) => void
}) {
  const [progress, setProgress] = useState<string | null>(null)
  const [viewer, setViewer] = useState<number | null>(null)
  const photos = props.files.filter((file) => file.mime_type.startsWith('image/') || file.file_type === 'photo' || file.file_type === 'tag')
  async function add(list: FileList | File[], lineKind: 'job' | 'valve' | 'part' = 'job', lineId = '') {
    const refused = [...list].map(fileRefusal).filter(Boolean)
    if (refused.length) window.alert(refused.join('\n'))
    const accepted = [...list].filter((file) => !fileRefusal(file))
    if (!accepted.length) return
    let formId = props.formId
    if (!formId) formId = await props.onNeedSave()
    if (!formId) {
      window.alert('The RFQ was not saved, so the files were not uploaded.')
      return
    }
    for (const file of accepted) {
      setProgress(file.name)
      const result = await uploadSalesFile({
        formId, file, lineKind, lineId, fileType: defaultFileType(file),
        actorName: props.actorName, actorUserId: props.actorUserId,
        onProgress: (pct) => setProgress(`${file.name} ${pct}%`),
      })
      if (result.error) window.alert(`${file.name}: ${result.error}`)
      if (result.row) {
        const row = result.row
        props.onChange((current) => current.some((item) => item.id === row.id) ? current : [...current, row])
      }
    }
    setProgress(null)
  }
  return (
    <section className="card" onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); void add(event.dataTransfer.files) }}>
      <div className="spread">
        <h2>Photos and files</h2>
        <div className="row">
          <label className="btn">Take a picture<input hidden type="file" accept="image/*" capture="environment" onChange={(event) => { if (event.target.files) void add(event.target.files); event.target.value = '' }} /></label>
          <label className="btn">Add files<input hidden type="file" multiple onChange={(event) => { if (event.target.files) void add(event.target.files); event.target.value = '' }} /></label>
        </div>
      </div>
      <p className="mut">JPG, PNG, HEIC, WebP, PDF, Word, Excel, CSV, DWG, DXF, STEP, or STP. 25 MB each. Drop files here.</p>
      {progress ? <p>Uploading {progress}</p> : null}
      {props.files.map((file) => {
        const mine = file.uploaded_by_user_id === props.actorUserId || props.canManage
        return (
          <div key={file.id} className="pick">
            <button type="button" className="btn" onClick={() => {
              if (file.mime_type.startsWith('image/')) setViewer(photos.findIndex((item) => item.id === file.id))
              else void signedFileUrl(file.storage_path).then((url) => { if (url) window.open(url, '_blank', 'noopener') })
            }}>{file.name}</button>
            <span className="mut">{file.file_type} · {file.line_kind} · {file.uploaded_by_name}</span>
            {mine ? (
              <>
                <input value={file.name} onChange={(event) => props.onChange(props.files.map((item) => item.id === file.id ? { ...item, name: event.target.value } : item))} onBlur={() => void updateSalesFile(file)} />
                <input placeholder="Note" value={file.note} onChange={(event) => props.onChange(props.files.map((item) => item.id === file.id ? { ...item, note: event.target.value } : item))} onBlur={() => void updateSalesFile(file)} />
                <button type="button" className="btn danger" onClick={() => {
                  if (!window.confirm('Remove this file?')) return
                  void deleteSalesFile(file).then(() => props.onChange(props.files.filter((item) => item.id !== file.id)))
                }}>Remove</button>
              </>
            ) : null}
            {file.file_type === 'tag' && file.line_kind === 'valve' ? (
              <button type="button" className="btn" onClick={() => {
                const valve = props.payload.valves.find((line) => line.id === file.line_id)
                if (valve) props.onTag(valve.plantId)
              }}>Mark tag picture</button>
            ) : null}
          </div>
        )
      })}
      {viewer != null && photos[viewer] ? <PhotoViewer files={photos} index={viewer} onClose={() => setViewer(null)} onMove={setViewer} /> : null}
    </section>
  )
}

function PhotoViewer({ files, index, onClose, onMove }: { files: SalesFileRow[]; index: number; onClose: () => void; onMove: (index: number) => void }) {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => { void signedFileUrl(files[index].storage_path).then(setUrl) }, [files, index])
  return (
    <div className="lightbox" role="dialog">
      <button type="button" className="btn" onClick={onClose}>Close</button>
      <button type="button" className="btn" disabled={index <= 0} onClick={() => onMove(index - 1)}>Previous</button>
      {url ? <img src={url} alt={files[index].name} /> : <p>Opening…</p>}
      <button type="button" className="btn" disabled={index >= files.length - 1} onClick={() => onMove(index + 1)}>Next</button>
    </div>
  )
}

function FindValves({ customer, onBack, onCopy }: { customer: SalesCustomer; onBack: () => void; onCopy: (lines: RfqPayload['valves']) => void }) {
  const [rows, setRows] = useState<FoundValve[]>([])
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState<Record<string, boolean>>({})
  const [paste, setPaste] = useState('')
  const [report, setReport] = useState<string[]>([])
  useEffect(() => {
    const names = [customer.name, ...customer.aliasNames, ...(customer.details?.previous_names ?? [])]
    void findCustomerValves(customer.id, names).then((result) => {
      setRows(result.valves)
      setError(result.error)
    })
  }, [customer])
  const shown = rows.filter((row) => `${row.plantId} ${row.oem} ${row.type}`.toLowerCase().includes(query.trim().toLowerCase()))
  function checkPids() {
    const lines = paste.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
    const counts = new Map<string, number>()
    for (const line of lines) counts.set(line.toLowerCase(), (counts.get(line.toLowerCase()) ?? 0) + 1)
    const next = { ...picked }
    const notes: string[] = []
    for (const line of lines) {
      const match = rows.find((row) => row.plantId.trim().toLowerCase() === line.toLowerCase())
      if (match) next[match.plantId.trim().toLowerCase()] = true
      const duplicate = (counts.get(line.toLowerCase()) ?? 0) > 1 ? ' pasted twice' : ''
      notes.push(`${line}: ${match ? 'in the list' : 'not in our records'}${duplicate}`)
    }
    setPicked(next)
    setReport(notes)
  }
  return (
    <div className="main">
      <div className="spread">
        <div><button type="button" className="back" onClick={onBack}>Back to the RFQ</button><h1>Valves at {customer.name}</h1></div>
        <button type="button" className="btn p" onClick={() => onCopy(rows.filter((row) => picked[row.plantId.trim().toLowerCase()]))}>Copy ticked valves to the RFQ</button>
      </div>
      {error ? <p className="banner bad">{error}</p> : null}
      <label className="f"><span>Search</span><input value={query} onChange={(event) => setQuery(event.target.value)} /></label>
      <label className="f"><span>Paste PIDs, one per line</span><textarea value={paste} onChange={(event) => setPaste(event.target.value)} /></label>
      <button type="button" className="btn" onClick={checkPids}>Check my PIDs</button>
      {report.map((line) => <p key={line}>{line}{line.includes('not in our records') ? <button type="button" className="btn" onClick={() => onCopy([{ ...emptyValveLine(), plantId: line.split(':')[0] }])}>Add as new</button> : null}</p>)}
      {shown.map((row) => (
        <label key={`${row.source}-${row.plantId}`} className="pick">
          <input type="checkbox" checked={Boolean(picked[row.plantId.trim().toLowerCase()])} onChange={(event) => setPicked((current) => ({ ...current, [row.plantId.trim().toLowerCase()]: event.target.checked }))} />
          <strong>{row.plantId}</strong>
          <span>{valveSummary(row)}</span>
          <span className="chip">{row.source}</span>
        </label>
      ))}
    </div>
  )
}
