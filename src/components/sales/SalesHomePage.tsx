import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useEmployees } from '../../hooks/useEmployees'
import { useCustomerCompany } from '../../hooks/useCustomerCompany'
import { filterCustomersForCompany, sharedCompanyNote } from '../../lib/customerCompanies'
import { useSalesAccess } from '../../lib/salesAccess'
import { inquirySummary, loadRfqReport, reportMissingView, rowsForTile, type DashboardTile, type RfqReportRow } from '../../lib/rfqReports'
import { rfqListSummary } from '../../lib/rfqForm'
import { SalesDashboard } from './SalesDashboard'
import { SalesReports } from './SalesReports'
import { customerByName, loadSalesCustomers, type SalesCustomer } from '../../lib/rfqCustomers'
import { formatWhen, normalizeRfqPayload, retargetCopiedPayload, setPayloadField, submitterLabel } from '../../lib/rfqForm'
import { loadFileCounts } from '../../lib/rfqFiles'
import {
  fieldArrivalNote,
  loadSalesFormPage,
  loadSubmitterNames,
  rfqTitle,
  salesFormMissingTable,
  saveSalesForm,
  type RfqPayload,
  type SalesDateRange,
  type SalesFormRow,
  type SalesListView,
} from '../../lib/salesForms'
import '../../styles/rfq.css'

const PAGE = 40

export function SalesHomePage() {
  const access = useSalesAccess()
  const navigate = useNavigate()
  const [view, setView] = useState<SalesListView>('submitted')
  const [search, setSearch] = useState('')
  const [submitter, setSubmitter] = useState('')
  const [dateRange, setDateRange] = useState<SalesDateRange>('all')
  const [rows, setRows] = useState<SalesFormRow[]>([])
  const [count, setCount] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [names, setNames] = useState<string[]>([])
  const [files, setFiles] = useState<Record<number, number>>({})
  const [customers, setCustomers] = useState<SalesCustomer[]>([])
  const [customersReady, setCustomersReady] = useState(false)
  const [matchingId, setMatchingId] = useState<number | null>(null)
  const [tab, setTab] = useState<'dashboard' | 'rfqs' | 'reports'>('dashboard')
  const [tile, setTile] = useState<DashboardTile | null>(null)
  const [reportRows, setReportRows] = useState<RfqReportRow[]>([])
  const [reportReady, setReportReady] = useState(false)
  const [reportNote, setReportNote] = useState<string | null>(null)
  const [offset, setOffset] = useState(0)
  const sentinel = useRef<HTMLDivElement | null>(null)
  const { employees } = useEmployees()
  const customerCompany = useCustomerCompany()
  const listedCustomers = useMemo(() => {
    const columnReady = customers.length > 0 && customers.every((row) => row.organizationIds != null)
    return filterCustomersForCompany(customers, customerCompany.loading ? null : customerCompany.companyId, { columnReady })
  }, [customerCompany.companyId, customerCompany.loading, customers])

  const load = useCallback(async (nextOffset: number, replace: boolean) => {
    setLoading(true)
    const result = await loadSalesFormPage({
      view, search, submitter, dateRange, userId: access.userId, offset: nextOffset, limit: PAGE,
    })
    setLoading(false)
    if (result.error) {
      setError(salesFormMissingTable(result.error) ? 'Run the Sales RFQ SQL in Supabase, then reload this page.' : result.error)
      return
    }
    setError(null)
    setCount(result.count)
    setRows((current) => replace ? result.rows : [...current, ...result.rows])
    setOffset(nextOffset + result.rows.length)
    const counts = await loadFileCounts(result.rows.map((row) => row.id))
    setFiles((current) => ({ ...current, ...counts }))
  }, [view, search, submitter, dateRange, access.userId])

  useEffect(() => {
    const timer = window.setTimeout(() => { void load(0, true) }, 250)
    return () => window.clearTimeout(timer)
  }, [load])

  useEffect(() => { void loadSubmitterNames().then(setNames) }, [])

  useEffect(() => {
    const reps = new Map(employees.map((employee) => [employee.id, employee.full_name]))
    void loadSalesCustomers(reps).then((result) => {
      if (result.error) return
      setCustomers(result.customers)
      setCustomersReady(true)
    })
  }, [employees])

  async function matchCustomer(row: SalesFormRow, name: string) {
    const payload = setPayloadField(normalizeRfqPayload(row.payload), 'customerName', name)
    const result = await saveSalesForm({
      id: row.id,
      kind: 'rfq',
      title: rfqTitle(payload),
      status: row.status === 'done' ? 'submitted' : row.status,
      payload,
      actorName: access.actorName,
      actorUserId: access.userId,
      expectedUpdatedAt: row.updated_at,
    })
    if (result.error || result.conflict) {
      setError(result.conflict ? 'Someone else changed this RFQ. Reload and try again.' : result.error)
      return
    }
    setMatchingId(null)
    void load(0, true)
  }

  useEffect(() => {
    let cancel = false
    void loadRfqReport({ seeAll: access.isAdmin || access.isManager, userId: access.userId }).then((result) => {
      if (cancel) return
      setReportReady(true)
      if (result.error) {
        setReportRows([])
        setReportNote(reportMissingView(result.error)
          ? 'Run the Sales dashboard SQL in Supabase, then reload this page.'
          : result.error)
        return
      }
      setReportRows(result.rows)
      setReportNote(null)
    })
    return () => { cancel = true }
  }, [access.isAdmin, access.isManager, access.userId])

  useEffect(() => {
    const node = sentinel.current
    if (!node) return
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting) && !loading && count != null && rows.length < count) {
        void load(offset, false)
      }
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [load, loading, count, rows.length, offset])

  async function copyRow(row: SalesFormRow) {
    const payload = retargetCopiedPayload(normalizeRfqPayload(row.payload))
    const result = await saveSalesForm({
      kind: 'rfq',
      title: rfqTitle(payload),
      status: 'draft',
      payload,
      actorName: access.actorName,
      actorUserId: access.userId,
    })
    if (result.row) navigate(`/resources/sales/rfq/${result.row.id}/job`)
    else setError(result.error ?? 'Could not copy that RFQ.')
  }

  return (
    <div className="rfq">
      <div className="layout">
        <div className="main">
          <div className="spread">
            <div>
              <Link className="back" to="/resources">Resources</Link>
              <h1>Sales</h1>
            </div>
            <div className="row">
              <Link className="btn" to="/resources/sales/setup">RFQ setup</Link>
              <Link className="btn" to="/resources/sales/customer/new">New customer form</Link>
              <Link className="btn p" to="/resources/sales/rfq/new/job">Start an RFQ</Link>
            </div>
          </div>
          <nav className="tabs">
            <button type="button" className={tab === 'dashboard' ? 'on' : ''} onClick={() => { setTab('dashboard'); setTile(null) }}>Dashboard</button>
            <button type="button" className={tab === 'rfqs' ? 'on' : ''} onClick={() => setTab('rfqs')}>RFQs</button>
            <button type="button" className={tab === 'reports' ? 'on' : ''} onClick={() => setTab('reports')}>Reports</button>
          </nav>
          {tab !== 'rfqs' && !reportReady ? <p className="mut">Loading the dashboard…</p> : null}
          {tab !== 'rfqs' && reportReady && reportNote ? <p className="banner bad">{reportNote}</p> : null}
          {tab === 'dashboard' && reportReady && !reportNote ? <SalesDashboard rows={reportRows} onOpen={(next) => { setTile(next); setTab('rfqs') }} /> : null}
          {tab === 'reports' && reportReady && !reportNote ? <SalesReports rows={reportRows} /> : null}
          {tab === 'rfqs' ? (
          <>
          <div className="filters" role="tablist">
            {([
              ['submitted', 'Submitted'],
              ['drafts', 'Drafts'],
              ['mine', 'Mine'],
              ['customers', 'Customer forms'],
            ] as Array<[SalesListView, string]>).map(([key, label]) => (
              <button key={key} type="button" className={`btn${view === key ? ' on' : ''}`} onClick={() => setView(key)}>{label}</button>
            ))}
            <span className="mut">{count == null ? '' : `${count} on this list`}</span>
          </div>
          <div className="grid">
            <label className="f wide">
              <span>Search number, customer, plant ID, or person</span>
              <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} />
            </label>
            {view !== 'customers' ? (
              <>
                <label className="f">
                  <span>Submitted by</span>
                  <select value={submitter} onChange={(event) => setSubmitter(event.target.value)}>
                    <option value="">Anyone</option>
                    {names.map((name) => <option key={name} value={name}>{name}</option>)}
                  </select>
                </label>
                <label className="f">
                  <span>Date</span>
                  <select value={dateRange} onChange={(event) => setDateRange(event.target.value as SalesDateRange)}>
                    <option value="30">Last 30 days</option>
                    <option value="year">This year</option>
                    <option value="all">All time</option>
                  </select>
                </label>
              </>
            ) : null}
          </div>
          {error ? <p className="banner bad">{error}</p> : null}
          {tile ? (
            <div className="row">
              <p className="mut">{rowsForTile(reportRows, tile).length} RFQs</p>
              <button type="button" className="btn" onClick={() => setTile(null)}>Show the full list</button>
            </div>
          ) : null}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {tile ? rowsForTile(reportRows, tile).map((row) => (
              <Link key={row.id} className="pick" to={`/resources/sales/rfq/${row.id}/job`}>
                <strong className="big">{row.rfq_number || 'Draft'}</strong>
                {row.opportunity ? <span>{row.opportunity}</span> : null}
                <span>{row.customer || 'No customer yet'}</span>
                <span>{inquirySummary(row)}</span>
                <span className="mut">{row.submitted_by_name || row.created_by_name || '—'}</span>
                <span className="chip">{row.status === 'done' ? 'Done' : row.status === 'submitted' ? 'Submitted' : 'Draft'}</span>
              </Link>
            )) : null}
            {!tile && rows.map((row) => {
              const payload = row.payload as RfqPayload
              const customer = row.form_kind === 'rfq' ? payload.customerName || row.title : (payload as { billingCompany?: string }).billingCompany || row.title
              const knownCustomer = customerByName(listedCustomers, payload.customerName)
              const unknownCustomer = customersReady && row.form_kind === 'rfq' && Boolean(payload.customerName?.trim()) && !knownCustomer
              const shared = sharedCompanyNote(knownCustomer?.organizationIds, customerCompany.companies, customerCompany.companyId)
              const expectedFiles = row.files_expected ?? 0
              const receivedFiles = files[row.id] ?? 0
              const arrival = fieldArrivalNote(row, formatWhen)
              const who = row.form_kind === 'rfq'
                ? submitterLabel(payload.submittedBy ?? '', row.submitted_by_name || row.created_by_name)
                : row.created_by_name
              const href = row.form_kind === 'rfq' ? `/resources/sales/rfq/${row.id}/job` : `/resources/sales/customer/${row.id}`
              return (
                <Link key={row.id} className="pick" to={href}>
                  <strong className="big">{row.form_kind === 'rfq' ? row.rfq_number || 'Draft' : 'Customer form'}</strong>
                  {row.form_kind === 'rfq' && payload.opportunityTitle ? <span>{payload.opportunityTitle}</span> : null}
                  <span>{customer || 'Untitled'}</span>
                  {shared ? <span className="mut">{shared}</span> : null}
                  {row.form_kind === 'rfq' ? <span className="mut">{rfqListSummary(payload)}</span> : null}
                  <span className="mut">{who}</span>
                  <span className="mut">{formatWhen(row.submitted_at || row.updated_at)}</span>
                  {row.form_kind === 'rfq' ? <span className="mut">Due {payload.requiredQuoteDate || '—'}</span> : null}
                  <span className={row.status === 'submitted' || row.status === 'done' ? 'chip ok' : 'chip'}>{row.status === 'done' ? 'Done' : row.status === 'submitted' ? 'Submitted' : 'Draft'}</span>
                  {row.form_kind === 'rfq' && !reportRows.find((item) => item.id === row.id && item.emailed_at) ? <span className="chip">Not emailed</span> : null}
                  {row.source === 'field' ? <span className="chip">From the field</span> : null}
                  {arrival ? <span className="mut">{arrival}</span> : null}
                  {row.source === 'field' && expectedFiles > receivedFiles ? <span className="chip w">{receivedFiles} of {expectedFiles} files received</span> : null}
                  {files[row.id] ? <span className="chip">📎 {files[row.id]}</span> : null}
                  {unknownCustomer ? <span className="chip w">New customer</span> : null}
                  {unknownCustomer && access.canFill ? (
                    matchingId === row.id ? (
                      <select
                        aria-label="Match to a customer"
                        defaultValue=""
                        onClick={(event) => event.preventDefault()}
                        onChange={(event) => {
                          event.preventDefault()
                          if (event.target.value) void matchCustomer(row, event.target.value)
                        }}
                      >
                        <option value="">Match to a customer</option>
                        {listedCustomers.map((item) => <option key={item.id} value={item.name}>{item.name}</option>)}
                      </select>
                    ) : (
                      <button type="button" className="btn" onClick={(event) => { event.preventDefault(); setMatchingId(row.id) }}>Match customer</button>
                    )
                  ) : null}
                  {row.form_kind === 'rfq' && access.canFill ? (
                    <button type="button" className="btn" onClick={(event) => { event.preventDefault(); void copyRow(row) }}>Copy RFQ</button>
                  ) : null}
                </Link>
              )
            })}
            {!tile && !loading && rows.length === 0 ? <p className="mut">Nothing matches.</p> : null}
            <div ref={sentinel} />
            {!tile && loading ? <p className="mut">Loading…</p> : null}
          </div>
          </>
          ) : null}
        </div>
      </div>
    </div>
  )
}
