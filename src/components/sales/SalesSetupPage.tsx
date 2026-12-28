import { useEffect, useMemo, useState } from 'react'
import { Field, SalesBackLink } from './rfqUi'
import { useSalesAccess } from '../../lib/salesAccess'
import { useEmployees } from '../../hooks/useEmployees'
import { useCustomerCompany } from '../../hooks/useCustomerCompany'
import { deleteValveAsset, emptyAsset, loadCustomerAssets, saveValveAsset, type ValveAsset } from '../../lib/rfqAssets'
import { addCompanyToCustomer, emptyCustomerDetails, findCustomerIdByName, insertCustomer, loadSalesCustomers, saveCustomerCompanies, saveCustomerDetails, type CustomerDetails, type SalesCustomer } from '../../lib/rfqCustomers'
import { RFQ_LIST_CATEGORIES, addLookupRow, deleteLookupRow, loadLookupCategory, saveLookupRows, type LookupRow } from '../../lib/rfqLookups'
import { deleteLaborStandard, loadLaborStandards, loadRfqSettings, nextNumberIsFree, saveLaborStandard, saveRfqSetting, type LaborStandard, type RfqSetting } from '../../lib/rfqSettings'
import { readRfqWorkbook, parseAssetSheet } from '../../lib/rfqWorkbook'
import { customerByName } from '../../lib/rfqCustomers'
import { companyTagLabel, filterCustomersForCompany, planCustomerImport, type CompanyRef } from '../../lib/customerCompanies'
import { closeCustomerMatch, numberAsTyped, parseSetupNumber } from '../../lib/rfqSave'
import { HubspotSetup } from './HubspotSetup'
import '../../styles/rfq.css'

const TABS = ['Hours and rates', 'Customers', 'Customer valves', 'Dropdown lists', 'Numbers and email', 'Import workbook', 'HubSpot'] as const

export function SalesSetupPage() {
  const access = useSalesAccess()
  const { employees } = useEmployees()
  const company = useCustomerCompany()
  const [tab, setTab] = useState<(typeof TABS)[number]>('Hours and rates')
  const [settings, setSettings] = useState<RfqSetting[]>([])
  const [standards, setStandards] = useState<LaborStandard[]>([])
  const [customers, setCustomers] = useState<SalesCustomer[]>([])
  const [error, setError] = useState<string | null>(null)
  const locked = !access.canEditSetup
  const recordLocked = !access.canEditSalesRecords
  const columnReady = customers.length === 0 || customers.every((row) => row.organizationIds != null)
  const listedCustomers = useMemo(
    () => filterCustomersForCompany(customers, company.companyId, { columnReady, includeUnassigned: false }),
    [columnReady, company.companyId, customers],
  )

  useEffect(() => {
    void loadRfqSettings().then((result) => { setSettings(result.rows); if (result.error) setError(result.error) })
    void loadLaborStandards().then((result) => setStandards(result.rows))
    const reps = new Map(employees.map((employee) => [employee.id, employee.full_name]))
    void loadSalesCustomers(reps).then((result) => setCustomers(result.customers))
  }, [employees])

  return (
    <div className="rfq">
      <div className="main" style={{ maxWidth: 1100, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div>
          <SalesBackLink />
          <h1>RFQ setup</h1>
          <p className="mut">What every new RFQ starts from. Admins can change it. Managers and salesmen can look.</p>
        </div>
        <nav className="tabs">
          {TABS.map((item) => <a key={item} href={`#${item}`} className={tab === item ? 'on' : ''} onClick={(event) => { event.preventDefault(); setTab(item) }}>{item}</a>)}
        </nav>
        {error ? <p className="banner bad">{error}</p> : null}
        {locked && tab !== 'Customers' && tab !== 'Customer valves' ? <p className="banner">You can look. Only an admin can change this.</p> : null}
        {tab === 'Hours and rates' ? <HoursAndRates standards={standards} settings={settings} locked={locked} actor={access.actorName} onStandards={setStandards} onSettings={setSettings} onError={setError} /> : null}
        {tab === 'Customers' ? <CustomerSetup customers={customers} columnReady={columnReady} companies={company.companies} companyId={company.companyId} memberCompanyIds={company.memberCompanyIds} isSuperAdmin={company.isSuperAdmin} locked={recordLocked} canEditCompanies={access.canEditSetup} actor={access.actorName} onError={setError} onSaved={() => {
          const reps = new Map(employees.map((employee) => [employee.id, employee.full_name]))
          void loadSalesCustomers(reps).then((result) => setCustomers(result.customers))
        }} /> : null}
        {tab === 'Customer valves' ? <ValveSetup customers={listedCustomers} locked={recordLocked} actor={access.actorName} onError={setError} /> : null}
        {tab === 'Dropdown lists' ? <ListSetup locked={locked} onError={setError} /> : null}
        {tab === 'Numbers and email' ? <NumberSetup settings={settings} locked={locked} actor={access.actorName} onSaved={setSettings} onError={setError} /> : null}
        {tab === 'HubSpot' ? <HubspotSetup locked={locked} /> : null}
        {tab === 'Import workbook' ? <ImportSetup locked={locked} actor={access.actorName} customers={customers} companies={company.companies} companyId={company.companyId} companyName={company.companyName} companySlug={company.companySlug} onError={setError} onSaved={() => {
          const reps = new Map(employees.map((employee) => [employee.id, employee.full_name]))
          void loadSalesCustomers(reps).then((result) => setCustomers(result.customers))
        }} /> : null}
      </div>
    </div>
  )
}

function HoursAndRates(props: {
  standards: LaborStandard[]
  settings: RfqSetting[]
  locked: boolean
  actor: string
  onStandards: (rows: LaborStandard[]) => void
  onSettings: (rows: RfqSetting[]) => void
  onError: (message: string | null) => void
}) {
  const [query, setQuery] = useState('')
  const [current, setCurrent] = useState<LaborStandard | null>(null)
  const [hourText, setHourText] = useState<Record<string, string>>({})
  const [rateText, setRateText] = useState<Record<string, string>>({})
  const matches = props.standards.filter((row) => row.labor_key.includes(query.trim().toLowerCase())).slice(0, 30)
  const rates = props.settings.filter((row) => row.group_name === 'rates' || row.group_name === 'flight')
  const hourKeys = ['disassemble', 'machine', 'shop_repair', 'field_repair', 'assemble', 'actuator'] as const
  function openStandard(row: LaborStandard) {
    setCurrent(row)
    const next: Record<string, string> = {}
    for (const key of hourKeys) next[key] = numberAsTyped(row[key])
    setHourText(next)
  }
  async function saveStandard() {
    if (!current) return
    const next = { ...current }
    for (const key of hourKeys) {
      const text = hourText[key] ?? ''
      const parsed = parseSetupNumber(text)
      if (parsed.error) { props.onError(parsed.error); return }
      next[key] = text.trim() === '' ? null : text.trim()
    }
    const error = await saveLaborStandard(next, props.actor)
    props.onError(error)
    if (!error) {
      const reloaded = await loadLaborStandards()
      props.onStandards(reloaded.rows)
      setHourText({})
      setCurrent(null)
    }
  }
  return (
    <>
      <section className="card">
        <h2>Standard hours</h2>
        <label className="f"><span>Search type, size, or class</span><input value={query} onChange={(event) => setQuery(event.target.value)} /></label>
        {matches.map((row) => (
          <button key={row.id} type="button" className="pick" onClick={() => openStandard(row)}>
            <strong>{row.valve_type}</strong><span>{row.size} / {row.valve_class}</span>
            <span className="mut">{row.updated_by_name} {row.updated_at ? new Date(row.updated_at).toLocaleString() : ''}</span>
          </button>
        ))}
        <button type="button" className="btn" disabled={props.locked} onClick={() => openStandard({ id: 0, valve_type: '', size: '', valve_class: '', labor_key: '', valve_info: '', disassemble: null, machine: null, shop_repair: null, field_repair: null, assemble: null, actuator: null, tool_desc: '', tool_pn: '', admin_edited: false, updated_at: '', updated_by_name: '' })}>Add hours</button>
        {current ? (
          <div className="grid">
            <Field id="vt" label="Valve type" value={current.valve_type} disabled={props.locked} onChange={(value) => setCurrent({ ...current, valve_type: value })} />
            <Field id="sz" label="Size" value={current.size} disabled={props.locked} onChange={(value) => setCurrent({ ...current, size: value })} />
            <Field id="cl" label="Class" value={current.valve_class} disabled={props.locked} onChange={(value) => setCurrent({ ...current, valve_class: value })} />
            <Field id="d" label="Disassemble" value={hourText.disassemble ?? ''} disabled={props.locked} onChange={(value) => setHourText((text) => ({ ...text, disassemble: value }))} />
            <Field id="m" label="Machining" value={hourText.machine ?? ''} disabled={props.locked} onChange={(value) => setHourText((text) => ({ ...text, machine: value }))} />
            <Field id="sr" label="Shop repair" value={hourText.shop_repair ?? ''} disabled={props.locked} onChange={(value) => setHourText((text) => ({ ...text, shop_repair: value }))} />
            <Field id="fr" label="Field repair" value={hourText.field_repair ?? ''} disabled={props.locked} onChange={(value) => setHourText((text) => ({ ...text, field_repair: value }))} />
            <Field id="as" label="Assemble" value={hourText.assemble ?? ''} disabled={props.locked} onChange={(value) => setHourText((text) => ({ ...text, assemble: value }))} />
            <Field id="act" label="I&C / Actuator" value={hourText.actuator ?? ''} disabled={props.locked} onChange={(value) => setHourText((text) => ({ ...text, actuator: value }))} />
            <Field id="tool" label="Tooling" need={false} value={current.tool_desc} disabled={props.locked} onChange={(value) => setCurrent({ ...current, tool_desc: value })} />
            <Field id="pn" label="Tool P/N" need={false} value={current.tool_pn} disabled={props.locked} onChange={(value) => setCurrent({ ...current, tool_pn: value })} />
            <div className="row">
              <button type="button" className="btn p" disabled={props.locked} onClick={() => void saveStandard()}>Save</button>
              <button type="button" className="btn" disabled={props.locked} onClick={() => setCurrent({ ...current, id: 0, valve_type: `${current.valve_type} copy` })}>Copy</button>
              {current.id ? <button type="button" className="btn danger" disabled={props.locked} onClick={() => { if (window.confirm('Delete these hours?')) void deleteLaborStandard(current.id).then((error) => { props.onError(error); if (!error) props.onStandards(props.standards.filter((row) => row.id !== current.id)) }) }}>Delete</button> : null}
            </div>
          </div>
        ) : null}
      </section>
      <section className="card">
        <h2>Rates</h2>
        <p className="mut">Leave a dollar rate blank until it is known. Blank means not set, not zero.</p>
        {rates.map((row) => (
          <Field key={row.key} id={row.key} label={`${row.label}${row.unit ? ` (${row.unit})` : ''}`} need={false} placeholder={row.number_value == null ? 'Not set' : undefined} value={rateText[row.key] ?? numberAsTyped(row.number_value)} disabled={props.locked} onChange={(value) => setRateText((text) => ({ ...text, [row.key]: value }))} />
        ))}
        <button type="button" className="btn p" disabled={props.locked} onClick={() => void (async () => {
          for (const row of rates) {
            const text = (rateText[row.key] ?? numberAsTyped(row.number_value)).trim()
            const parsed = parseSetupNumber(text)
            if (parsed.error) { props.onError(`${row.label}: ${parsed.error}`); return }
            const error = await saveRfqSetting({ ...row, number_value: text === '' ? null : text }, props.actor)
            if (error) { props.onError(error); return }
          }
          const reloaded = await loadRfqSettings()
          props.onSettings(reloaded.rows)
          setRateText({})
          props.onError(null)
        })()}>Save rates</button>
      </section>
    </>
  )
}

function CustomerSetup(props: {
  customers: SalesCustomer[]
  columnReady: boolean
  companies: CompanyRef[]
  companyId: string | null
  memberCompanyIds: string[]
  isSuperAdmin: boolean
  locked: boolean
  canEditCompanies: boolean
  actor: string
  onSaved: () => void
  onError: (message: string | null) => void
}) {
  const [query, setQuery] = useState('')
  const [companyFilter, setCompanyFilter] = useState(props.companyId ?? '')
  const [needsCompany, setNeedsCompany] = useState(false)
  const [selected, setSelected] = useState<number[]>([])
  const [bulkIds, setBulkIds] = useState<string[]>([])
  const [editingCompanies, setEditingCompanies] = useState<number | null>(null)
  const [draftCompanies, setDraftCompanies] = useState<string[]>([])
  const [current, setCurrent] = useState<SalesCustomer | null>(null)
  const [details, setDetails] = useState<CustomerDetails | null>(null)
  const [hoursText, setHoursText] = useState('')
  const [milesText, setMilesText] = useState('')
  useEffect(() => {
    if (props.companyId) setCompanyFilter(props.companyId)
  }, [props.companyId])
  const assignable = props.isSuperAdmin ? props.companies.map((company) => company.id) : props.memberCompanyIds
  const shown = props.customers.filter((row) => {
    if (query.trim() && !row.name.toLowerCase().includes(query.trim().toLowerCase())) return false
    if (!props.columnReady) return true
    if (needsCompany) return (row.organizationIds ?? []).length === 0
    return filterCustomersForCompany([row], companyFilter || null, { columnReady: true, includeUnassigned: false }).length === 1
  })
  function open(row: SalesCustomer) {
    const next = row.details ?? emptyCustomerDetails(row.id)
    setCurrent(row)
    setDetails(next)
    setHoursText(numberAsTyped(next.hours_to_site))
    setMilesText(numberAsTyped(next.miles_to_site))
  }
  function placeLabel(row: SalesCustomer) {
    const city = row.details?.bill_city || row.details?.ship_city || ''
    const state = row.details?.bill_state || row.details?.ship_state || ''
    return [city, state].filter(Boolean).join(', ')
  }
  async function saveCompanies(row: SalesCustomer, checked: string[]) {
    const kept = (row.organizationIds ?? []).filter((id) => !assignable.includes(id))
    const error = await saveCustomerCompanies(row.id, [...new Set([...kept, ...checked])])
    props.onError(error)
    if (!error) {
      setEditingCompanies(null)
      props.onSaved()
    }
  }
  return (
    <section className="card">
      <h2>Customers</h2>
      <div className="filters">
        <label className="f"><span>Search</span><input value={query} onChange={(event) => setQuery(event.target.value)} /></label>
        <label className="f"><span>Company</span>
          <select value={companyFilter} onChange={(event) => { setNeedsCompany(false); setCompanyFilter(event.target.value) }}>
            <option value="">All companies I can see</option>
            {props.companies.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>
        {props.isSuperAdmin ? <label className="row"><input type="checkbox" checked={needsCompany} onChange={(event) => setNeedsCompany(event.target.checked)} /> Needs a company</label> : null}
      </div>
      {props.canEditCompanies && selected.length ? (
        <div className="row">
          {props.companies.map((item) => (
            <label key={item.id} className="row">
              <input
                type="checkbox"
                disabled={!assignable.includes(item.id)}
                checked={bulkIds.includes(item.id)}
                onChange={(event) => setBulkIds((currentIds) => event.target.checked ? [...currentIds, item.id] : currentIds.filter((id) => id !== item.id))}
              />
              {item.name}
            </label>
          ))}
          <button type="button" className="btn" disabled={!assignable.length} onClick={() => setBulkIds(assignable.slice())}>All</button>
          <button type="button" className="btn p" disabled={!bulkIds.length} onClick={() => void (async () => {
            for (const row of props.customers.filter((item) => selected.includes(item.id))) {
              const error = await saveCustomerCompanies(row.id, [...new Set([...(row.organizationIds ?? []), ...bulkIds])])
              if (error) { props.onError(error); return }
            }
            setSelected([])
            setBulkIds([])
            props.onError(null)
            props.onSaved()
          })()}>Tag selected</button>
        </div>
      ) : null}
      <table className="cust">
        <thead>
          <tr>
            <th></th>
            <th>Name</th>
            <th>Companies</th>
            <th>City, State</th>
            <th>Salesperson</th>
            <th>Hours</th>
            <th>Miles</th>
            <th>Last changed</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((row) => (
            <tr key={row.id}>
              <td>{props.canEditCompanies ? <input type="checkbox" aria-label={`Select ${row.name}`} checked={selected.includes(row.id)} onChange={(event) => setSelected((currentIds) => event.target.checked ? [...currentIds, row.id] : currentIds.filter((id) => id !== row.id))} /> : null}</td>
              <td><button type="button" className="link" onClick={() => open(row)}>{row.name}</button></td>
              <td>
                {editingCompanies === row.id ? (
                  <span className="row">
                    {props.companies.map((item) => (
                      <label key={item.id} className="row">
                        <input type="checkbox" disabled={!assignable.includes(item.id)} checked={draftCompanies.includes(item.id)} onChange={(event) => setDraftCompanies((currentIds) => event.target.checked ? [...currentIds, item.id] : currentIds.filter((id) => id !== item.id))} />
                        {item.name}
                      </label>
                    ))}
                    <button type="button" className="btn" disabled={!assignable.length} onClick={() => setDraftCompanies(assignable.slice())}>All</button>
                    <button type="button" className="btn p" onClick={() => void saveCompanies(row, draftCompanies)}>Save</button>
                  </span>
                ) : (
                  <span className="row">
                    <span className="mut">{companyTagLabel(row.organizationIds, props.companies) || '—'}</span>
                    {props.canEditCompanies ? <button type="button" className="btn" onClick={() => { setEditingCompanies(row.id); setDraftCompanies(row.organizationIds ?? []) }}>Companies</button> : null}
                  </span>
                )}
              </td>
              <td>{placeLabel(row) || '—'}</td>
              <td>{row.salesRepName || row.details?.salesperson || '—'}</td>
              <td>{row.details?.hours_to_site ?? '—'}</td>
              <td>{row.details?.miles_to_site ?? '—'}</td>
              <td className="mut">{[row.details?.updated_by_name, row.details?.updated_at ? row.details.updated_at.slice(0, 16).replace('T', ' ') : ''].filter(Boolean).join(' · ') || '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {current && details ? (
        <div className="grid">
          <Field id="bill" label="Bill street" value={details.bill_street} disabled={props.locked} onChange={(value) => setDetails({ ...details, bill_street: value })} />
          <Field id="bill-suite" label="Bill suite" need={false} value={details.bill_suite} disabled={props.locked} onChange={(value) => setDetails({ ...details, bill_suite: value })} />
          <Field id="bill-city" label="Bill city" value={details.bill_city} disabled={props.locked} onChange={(value) => setDetails({ ...details, bill_city: value })} />
          <Field id="bill-state" label="Bill state" value={details.bill_state} disabled={props.locked} onChange={(value) => setDetails({ ...details, bill_state: value })} />
          <Field id="bill-zip" label="Bill ZIP" value={details.bill_zip} disabled={props.locked} onChange={(value) => setDetails({ ...details, bill_zip: value })} />
          <Field id="ship" label="Ship street" value={details.ship_street} disabled={props.locked} onChange={(value) => setDetails({ ...details, ship_street: value })} />
          <Field id="suite" label="Ship suite" need={false} value={details.ship_suite} disabled={props.locked} onChange={(value) => setDetails({ ...details, ship_suite: value })} />
          <Field id="city" label="Ship city" value={details.ship_city} disabled={props.locked} onChange={(value) => setDetails({ ...details, ship_city: value })} />
          <Field id="state" label="Ship state" value={details.ship_state} disabled={props.locked} onChange={(value) => setDetails({ ...details, ship_state: value })} />
          <Field id="zip" label="Ship ZIP" value={details.ship_zip} disabled={props.locked} onChange={(value) => setDetails({ ...details, ship_zip: value })} />
          <Field id="ship2" label="Second ship street" need={false} value={details.ship_street_2} disabled={props.locked} onChange={(value) => setDetails({ ...details, ship_street_2: value })} />
          <Field id="city2" label="Second ship city" need={false} value={details.ship_city_2} disabled={props.locked} onChange={(value) => setDetails({ ...details, ship_city_2: value })} />
          <Field id="state2" label="Second ship state" need={false} value={details.ship_state_2} disabled={props.locked} onChange={(value) => setDetails({ ...details, ship_state_2: value })} />
          <Field id="zip2" label="Second ship ZIP" need={false} value={details.ship_zip_2} disabled={props.locked} onChange={(value) => setDetails({ ...details, ship_zip_2: value })} />
          <Field id="phone" label="Phone" value={details.phone} disabled={props.locked} onChange={(value) => setDetails({ ...details, phone: value })} />
          <Field id="email" label="Email" value={details.email} disabled={props.locked} onChange={(value) => setDetails({ ...details, email: value })} />
          <Field id="attention" label="Attention" value={details.attention} disabled={props.locked} onChange={(value) => setDetails({ ...details, attention: value })} />
          <Field id="rep" label="Rep" need={false} value={details.salesperson} disabled={props.locked} onChange={(value) => setDetails({ ...details, salesperson: value })} />
          <Field id="names" label="Previous names" need={false} value={details.previous_names.join(', ')} disabled={props.locked} onChange={(value) => setDetails({ ...details, previous_names: value.split(',').map((item) => item.trim()).filter(Boolean) })} />
          <Field id="hours" label="Hours to site" value={hoursText} disabled={props.locked} need={false} onChange={setHoursText} />
          <Field id="miles" label="Miles to site" value={milesText} disabled={props.locked} need={false} onChange={setMilesText} />
          <h3>Contacts</h3>
          {details.contacts.map((contact, index) => (
            <div key={index} className="grid">
              <Field id={`c-name-${index}`} label="Name" value={contact.name} disabled={props.locked} onChange={(value) => setDetails({ ...details, contacts: details.contacts.map((item, itemIndex) => itemIndex === index ? { ...item, name: value } : item) })} />
              <Field id={`c-title-${index}`} label="Job title" need={false} value={contact.jobTitle} disabled={props.locked} onChange={(value) => setDetails({ ...details, contacts: details.contacts.map((item, itemIndex) => itemIndex === index ? { ...item, jobTitle: value } : item) })} />
              <Field id={`c-email-${index}`} label="Email" need={false} value={contact.email} disabled={props.locked} onChange={(value) => setDetails({ ...details, contacts: details.contacts.map((item, itemIndex) => itemIndex === index ? { ...item, email: value } : item) })} />
              <Field id={`c-phone-${index}`} label="Phone" need={false} value={contact.phone} disabled={props.locked} onChange={(value) => setDetails({ ...details, contacts: details.contacts.map((item, itemIndex) => itemIndex === index ? { ...item, phone: value } : item) })} />
            </div>
          ))}
          <button type="button" className="btn" disabled={props.locked} onClick={() => setDetails({ ...details, contacts: [...details.contacts, { name: '', jobTitle: '', email: '', phone: '' }] })}>Add contact</button>
          <button type="button" className="btn p" disabled={props.locked} onClick={() => void (async () => {
            const hours = parseSetupNumber(hoursText)
            const miles = parseSetupNumber(milesText)
            if (hours.error || miles.error) { props.onError(hours.error || miles.error); return }
            const error = await saveCustomerDetails({
              ...details,
              hours_to_site: hoursText.trim() === '' ? null : hoursText.trim(),
              miles_to_site: milesText.trim() === '' ? null : milesText.trim(),
            }, props.actor, true)
            props.onError(error)
            if (!error) props.onSaved()
          })()}>Save</button>
        </div>
      ) : null}
    </section>
  )
}

function ValveSetup(props: { customers: SalesCustomer[]; locked: boolean; actor: string; onError: (message: string | null) => void }) {
  const [customerId, setCustomerId] = useState<number | null>(null)
  const [asset, setAsset] = useState<ValveAsset | null>(null)
  const [assets, setAssets] = useState<ValveAsset[]>([])
  const [query, setQuery] = useState('')
  const [progress, setProgress] = useState('')
  const customer = props.customers.find((row) => row.id === customerId) ?? null
  useEffect(() => {
    if (!customerId) { setAssets([]); return }
    void loadCustomerAssets(customerId).then((result) => {
      setAssets(result.rows)
      if (result.error) props.onError(result.error)
    })
  }, [customerId])
  const shown = assets.filter((row) => `${row.plant_id} ${row.serial} ${row.model} ${row.type}`.toLowerCase().includes(query.trim().toLowerCase()))
  return (
    <section className="card">
      <h2>Customer valves</h2>
      <label className="f"><span>Customer</span>
        <select value={customerId ?? ''} onChange={(event) => { const id = Number(event.target.value); setCustomerId(id || null); setAsset(null); setQuery('') }}>
          <option value="">Choose</option>
          {props.customers.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
        </select>
      </label>
      {customer ? (
        <>
          <label className="f"><span>Search this customer's valves</span><input value={query} onChange={(event) => setQuery(event.target.value)} /></label>
          {shown.map((row) => (
            <button key={row.id ?? row.plant_id} type="button" className="pick" onClick={() => setAsset(row)}>
              <strong>{row.plant_id || 'No plant ID'}</strong><span>{row.size} {row.type}</span><span className="mut">{row.serial}</span>
            </button>
          ))}
          <button type="button" className="btn" disabled={props.locked} onClick={() => setAsset(emptyAsset(customer.id))}>Add a valve</button>
        </>
      ) : null}
      {asset && customer ? (
        <div className="grid">
          <Field id="pid" label="Plant ID" value={asset.plant_id} disabled={props.locked} onChange={(value) => setAsset({ ...asset, plant_id: value })} />
          <Field id="size" label="Size" value={asset.size} disabled={props.locked} onChange={(value) => setAsset({ ...asset, size: value })} />
          <Field id="class" label="Class" value={asset.valve_class} disabled={props.locked} onChange={(value) => setAsset({ ...asset, valve_class: value })} />
          <Field id="type" label="Type" value={asset.type} disabled={props.locked} onChange={(value) => setAsset({ ...asset, type: value })} />
          <Field id="oem" label="OEM" value={asset.oem} disabled={props.locked} onChange={(value) => setAsset({ ...asset, oem: value })} />
          <Field id="model" label="Model" value={asset.model} disabled={props.locked} onChange={(value) => setAsset({ ...asset, model: value })} />
          <Field id="sn" label="Serial" value={asset.serial} disabled={props.locked} onChange={(value) => setAsset({ ...asset, serial: value })} />
          <div className="row">
            <button type="button" className="btn p" disabled={props.locked} onClick={() => void saveValveAsset(asset, props.actor, true).then((error) => {
              props.onError(error)
              if (!error && customerId) void loadCustomerAssets(customerId).then((result) => setAssets(result.rows))
            })}>Save</button>
            <button type="button" className="btn" disabled={props.locked} onClick={() => setAsset({ ...asset, id: undefined, plant_id: '' })}>Copy</button>
            {asset.id ? <button type="button" className="btn danger" disabled={props.locked} onClick={() => { if (window.confirm('Delete this valve?')) void deleteValveAsset(asset.id!).then((error) => { props.onError(error); if (!error) { setAssets((current) => current.filter((row) => row.id !== asset.id)); setAsset(null) } }) }}>Delete</button> : null}
          </div>
          {progress ? <p>{progress}</p> : null}
          <label className="btn">Import Excel or CSV<input hidden type="file" accept=".xlsx,.xls,.csv" disabled={props.locked} onChange={(event) => {
            const file = event.target.files?.[0]
            event.target.value = ''
            if (!file) return
            void parseAssetSheet(file).then(async (parsed) => {
              if (parsed.error) { props.onError(parsed.error); return }
              let ok = 0
              let failed = 0
              for (const [index, row] of parsed.rows.entries()) {
                setProgress(`Valve ${index + 1} of ${parsed.rows.length}`)
                const error = await saveValveAsset({ ...row, customer_id: customer.id }, props.actor, false)
                if (error) failed += 1
                else ok += 1
              }
              setProgress('')
              props.onError(failed ? `${ok} saved, ${failed} failed.` : null)
              if (customerId) {
                const reloaded = await loadCustomerAssets(customerId)
                setAssets(reloaded.rows)
              }
            })
          }} /></label>
        </div>
      ) : null}
    </section>
  )
}

function ListSetup({ locked, onError }: { locked: boolean; onError: (message: string | null) => void }) {
  const [category, setCategory] = useState(RFQ_LIST_CATEGORIES[0].key)
  const [rows, setRows] = useState<LookupRow[]>([])
  const [draft, setDraft] = useState('')
  useEffect(() => { void loadLookupCategory(category).then((result) => setRows(result.rows)) }, [category])
  const label = RFQ_LIST_CATEGORIES.find((item) => item.key === category)?.label
  return (
    <section className="card">
      <h2>Dropdown lists</h2>
      <p className="mut">{label}. Saved RFQs keep a value after it is renamed or removed.</p>
      <label className="f"><span>List</span>
        <select value={category} onChange={(event) => setCategory(event.target.value)}>
          {RFQ_LIST_CATEGORIES.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
        </select>
      </label>
      {rows.map((row, index) => (
        <div key={row.id} className="row">
          <input value={row.value} disabled={locked} onChange={(event) => setRows(rows.map((item) => item.id === row.id ? { ...item, value: event.target.value } : item))} />
          <button type="button" className="btn" disabled={locked || index === 0} onClick={() => {
            const next = [...rows]
            const [item] = next.splice(index, 1)
            next.splice(index - 1, 0, item)
            setRows(next)
          }}>Up</button>
          <button type="button" className="btn" disabled={locked || index === rows.length - 1} onClick={() => {
            const next = [...rows]
            const [item] = next.splice(index, 1)
            next.splice(index + 1, 0, item)
            setRows(next)
          }}>Down</button>
          <button type="button" className="btn danger" disabled={locked} onClick={() => { if (window.confirm('Remove this choice?')) void deleteLookupRow(row.id).then((error) => { onError(error); if (!error) setRows(rows.filter((item) => item.id !== row.id)) }) }}>Remove</button>
        </div>
      ))}
      <div className="row">
        <button type="button" className="btn p" disabled={locked} onClick={() => void saveLookupRows(rows).then((error) => onError(error))}>Save order and names</button>
        <input value={draft} disabled={locked} onChange={(event) => setDraft(event.target.value)} placeholder="New choice" />
        <button type="button" className="btn" disabled={locked || !draft.trim()} onClick={() => void addLookupRow(category, draft.trim(), rows.length).then((error) => { onError(error); if (error) return; setDraft(''); return loadLookupCategory(category).then((result) => setRows(result.rows)) })}>Add</button>
      </div>
    </section>
  )
}

function NumberSetup(props: { settings: RfqSetting[]; locked: boolean; actor: string; onSaved: (rows: RfqSetting[]) => void; onError: (message: string | null) => void }) {
  const prefix = props.settings.find((row) => row.key === 'rfq_number_prefix')
  const next = props.settings.find((row) => row.key === 'rfq_number_next')
  const email = props.settings.find((row) => row.key === 'rfq_email')
  const [prefixText, setPrefixText] = useState(prefix?.text_value ?? 'RFQ')
  const [nextNumber, setNextNumber] = useState(next?.number_value == null ? '1001' : String(next.number_value))
  const [address, setAddress] = useState(email?.text_value ?? 'RFQ@jsvalve.com')
  useEffect(() => {
    setPrefixText(prefix?.text_value ?? 'RFQ')
    setNextNumber(next?.number_value == null ? '1001' : String(next.number_value))
    setAddress(email?.text_value ?? 'RFQ@jsvalve.com')
  }, [prefix, next, email])
  return (
    <section className="card">
      <h2>Numbers and email</h2>
      <Field id="prefix" label="RFQ number prefix" value={prefixText} disabled={props.locked} onChange={setPrefixText} />
      <Field id="next" label="Next number" value={nextNumber} disabled={props.locked} onChange={setNextNumber} />
      <Field id="email" label="RFQ email" value={address} disabled={props.locked} onChange={setAddress} />
      <button type="button" className="btn p" disabled={props.locked} onClick={() => void (async () => {
        const problem = await nextNumberIsFree(prefixText.trim() || 'RFQ', Number(nextNumber))
        if (problem) { props.onError(problem); return }
        const writes = [
          prefix ? saveRfqSetting({ ...prefix, text_value: prefixText.trim() || 'RFQ' }, props.actor) : Promise.resolve(null),
          next ? saveRfqSetting({ ...next, number_value: nextNumber.trim() }, props.actor) : Promise.resolve(null),
          email ? saveRfqSetting({ ...email, text_value: address.trim() }, props.actor) : Promise.resolve(null),
        ]
        for (const write of writes) {
          const error = await write
          if (error) { props.onError(error); return }
        }
        const reloaded = await loadRfqSettings()
        props.onSaved(reloaded.rows)
        props.onError(null)
      })()}>Save</button>
    </section>
  )
}

function ImportSetup(props: {
  locked: boolean
  actor: string
  customers: SalesCustomer[]
  companies: CompanyRef[]
  companyId: string | null
  companyName: string | null
  companySlug: string | null
  onError: (message: string | null) => void
  onSaved: () => void
}) {
  const [summary, setSummary] = useState('')
  const [laborKeys, setLaborKeys] = useState<string[]>([])
  const [replaceKeys, setReplaceKeys] = useState<Record<string, boolean>>({})
  const [newNames, setNewNames] = useState<string[]>([])
  const [chosen, setChosen] = useState<Record<string, boolean>>({})
  const [file, setFile] = useState<File | null>(null)
  const [nameQuery, setNameQuery] = useState('')
  const [progress, setProgress] = useState('')
  const [importCompanyId, setImportCompanyId] = useState(props.companyId ?? '')
  const [companyTouched, setCompanyTouched] = useState(false)
  useEffect(() => {
    if (!companyTouched && props.companyId) setImportCompanyId(props.companyId)
  }, [companyTouched, props.companyId])
  const importCompany = props.companies.find((item) => item.id === importCompanyId) ?? null
  const visibleNames = newNames.filter((name) => name.toLowerCase().includes(nameQuery.trim().toLowerCase()))
  const workbookOptions = {
    companyName: importCompany?.name ?? (importCompanyId === props.companyId ? props.companyName : ''),
    companySlug: importCompany?.slug ?? (importCompanyId === props.companyId ? props.companySlug : ''),
  }
  return (
    <section className="card">
      <h2>Import workbook</h2>
      <p className="mut">Reads the workbook in this browser. Nothing is uploaded as a file. A second import skips rows an admin has changed unless you tick them. A customer name that already exists gets this company added.</p>
      <label className="f"><span>Company for these customers</span>
        <select value={importCompanyId} disabled={props.locked} onChange={(event) => { setCompanyTouched(true); setImportCompanyId(event.target.value) }}>
          <option value="">Choose</option>
          {props.companies.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </label>
      <input type="file" accept=".xlsm,.xlsx" disabled={props.locked} onChange={(event) => {
        const picked = event.target.files?.[0]
        if (!picked) return
        setFile(picked)
        void readRfqWorkbook(picked, workbookOptions).then(async (result) => {
          if (result.error) { props.onError(result.error); return }
          const existing = await loadLaborStandards()
          const edited = new Set(existing.rows.filter((row) => row.admin_edited).map((row) => row.labor_key))
          setLaborKeys(result.labor.filter((row) => edited.has(row.laborKey)).map((row) => row.laborKey))
          const fresh: string[] = []
          for (const row of result.customers) if (!customerByName(props.customers, row.name)) fresh.push(row.name)
          setNewNames(fresh)
          setSummary(`${result.labor.length} labor rows, ${result.customers.length} customers, ${fresh.length} new names.`)
        })
      }} />
      <p>{progress || summary}</p>
      {laborKeys.map((key) => (
        <label key={key} className="row"><input type="checkbox" checked={Boolean(replaceKeys[key])} onChange={(event) => setReplaceKeys((current) => ({ ...current, [key]: event.target.checked }))} /> Replace admin change {key}</label>
      ))}
      {newNames.length ? (
        <>
          <label className="f"><span>Search new customers</span><input value={nameQuery} onChange={(event) => setNameQuery(event.target.value)} /></label>
          <button type="button" className="btn" onClick={() => setChosen(Object.fromEntries(newNames.map((name) => [name, true])))}>Select all</button>
          {visibleNames.map((name) => {
            const close = closeCustomerMatch(name, props.customers.map((row) => row.name))
            return (
              <label key={name} className="row">
                <input type="checkbox" checked={Boolean(chosen[name])} onChange={(event) => setChosen((current) => ({ ...current, [name]: event.target.checked }))} />
                Add {name}{close ? ` — possible duplicate of ${close}` : ''}
              </label>
            )
          })}
        </>
      ) : null}
      <button type="button" className="btn p" disabled={props.locked || !file} onClick={() => void (async () => {
        if (!file) return
        if (props.companies.length && !importCompanyId) { props.onError('Choose the company these customers belong to.'); return }
        const result = await readRfqWorkbook(file, workbookOptions)
        if (result.error) { props.onError(result.error); return }
        const existing = await loadLaborStandards()
        const byKey = new Map(existing.rows.map((row) => [row.labor_key, row]))
        let laborOk = 0
        let laborFailed = 0
        const pending = result.labor.filter((row) => {
          const prior = byKey.get(row.laborKey)
          return !(prior?.admin_edited && !replaceKeys[row.laborKey])
        })
        for (let index = 0; index < pending.length; index += 20) {
          const group = pending.slice(index, index + 20)
          setProgress(`Hours ${Math.min(index + group.length, pending.length)} of ${pending.length}`)
          const saved = await Promise.all(group.map((row) => {
            const prior = byKey.get(row.laborKey)
            return saveLaborStandard({
              id: prior?.id,
              valve_type: row.valveType, size: row.size, valve_class: row.valveClass, labor_key: row.laborKey,
              valve_info: row.valveInfo, disassemble: row.disassemble, machine: row.machine, shop_repair: row.shopRepair,
              field_repair: row.fieldRepair, assemble: row.assemble, actuator: row.actuator, tool_desc: row.toolDesc,
              tool_pn: row.toolPn, admin_edited: false, updated_by_name: '',
            }, props.actor, false)
          }))
          for (const error of saved) {
            if (error) laborFailed += 1
            else laborOk += 1
          }
        }
        let customerOk = 0
        let customerFailed = 0
        for (const row of result.customers) {
          const known = props.customers.map((item) => ({ id: item.id, name: item.name, organizationIds: item.organizationIds }))
          const plan = planCustomerImport(known, row.name, importCompanyId)
          let match = customerByName(props.customers, row.name)
          const existingId = match?.id ?? await findCustomerIdByName(row.name) ?? (plan.action === 'add-company' ? plan.id : null)
          if (existingId && importCompanyId) {
            const tagged = await addCompanyToCustomer(existingId, importCompanyId, match?.organizationIds)
            if (tagged) { customerFailed += 1; props.onError(tagged); continue }
          }
          if (!match && existingId) {
            match = { id: existingId, name: row.name, sales_rep_employee_id: null, organizationIds: plan.action === 'add-company' ? plan.organizationIds : [importCompanyId], salesRepName: '', details: null, aliasNames: [] }
          }
          if (!match && chosen[row.name]) {
            const created = await insertCustomer(row.name, null, importCompanyId || null)
            if (created.id) match = { id: created.id, name: row.name, sales_rep_employee_id: null, organizationIds: importCompanyId ? [importCompanyId] : null, salesRepName: '', details: null, aliasNames: [] }
            else { customerFailed += 1; continue }
          }
          if (!match) continue
          const current = match.details ?? emptyCustomerDetails(match.id)
          if (current.admin_edited) continue
          const fill = (have: string, incoming: string) => have.trim() ? have : incoming
          const error = await saveCustomerDetails({
            ...current,
            customer_id: match.id,
            attention: fill(current.attention, row.details.attention),
            email: fill(current.email, row.details.email),
            phone: fill(current.phone, row.details.phone),
            bill_city: fill(current.bill_city, row.details.bill_city),
            bill_state: fill(current.bill_state, row.details.bill_state),
            bill_zip: fill(current.bill_zip, row.details.bill_zip),
            bill_country: fill(current.bill_country, row.details.bill_country),
            ship_street: fill(current.ship_street, row.details.ship_street),
            ship_city: fill(current.ship_city, row.details.ship_city),
            ship_state: fill(current.ship_state, row.details.ship_state),
            ship_zip: fill(current.ship_zip, row.details.ship_zip),
            ship_street_2: fill(current.ship_street_2, row.details.ship_street_2),
            ship_city_2: fill(current.ship_city_2, row.details.ship_city_2),
            ship_state_2: fill(current.ship_state_2, row.details.ship_state_2),
            ship_zip_2: fill(current.ship_zip_2, row.details.ship_zip_2),
            hours_to_site: current.hours_to_site ?? row.details.hours_to_site,
            miles_to_site: current.miles_to_site ?? row.details.miles_to_site,
          }, props.actor, false)
          if (error) customerFailed += 1
          else customerOk += 1
        }
        setProgress('')
        setSummary(`${laborOk} hour rows saved, ${laborFailed} failed. ${customerOk} customers saved, ${customerFailed} failed.`)
        props.onSaved()
      })()}>Import</button>
    </section>
  )
}
