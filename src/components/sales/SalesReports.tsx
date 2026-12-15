import { useMemo, useState } from 'react'
import logo from '../../assets/js-logo.png'
import { formatWhen } from '../../lib/rfqForm'
import { openPreviewWindow, showHtmlPreview } from '../../lib/printHtml'
import {
  applyReportFilters, customerSummary, EMPTY_REPORT_FILTERS, pipelineGroups, toCsv, turnaroundSummary, valvesQuoted,
  type ReportFilters, type RfqReportRow,
} from '../../lib/rfqReports'

const REPORTS = ['RFQ log', 'Pipeline aging', 'Turnaround', 'By customer', 'Valves requested', 'Field sync log'] as const
type ReportName = typeof REPORTS[number]

function download(name: string, csv: string) {
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  URL.revokeObjectURL(url)
}

function printReport(title: string, table: string) {
  const preview = openPreviewWindow()
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>
    <style>
      body{font:13px/1.4 system-ui,sans-serif;color:#0f172a;margin:24px}
      h1{font-size:20px;margin:8px 0 4px} table{border-collapse:collapse;width:100%;margin-top:12px}
      th,td{border:1px solid #cbd5e1;padding:4px 6px;text-align:left;vertical-align:top}
      th{background:#f8fafc}
    </style></head><body>
    <img src="${logo}" alt="J-S Valve" style="height:48px">
    <h1>${title}</h1>
    <p>J-S Valve</p>
    ${table}
    </body></html>`
  showHtmlPreview(html, preview)
}

function choices(rows: RfqReportRow[], key: keyof RfqReportRow): string[] {
  return [...new Set(rows.map((row) => String(row[key] ?? '').trim()).filter(Boolean))].sort()
}

export function SalesReports({ rows }: { rows: RfqReportRow[] }) {
  const [filters, setFilters] = useState<ReportFilters>(EMPTY_REPORT_FILTERS)
  const [report, setReport] = useState<ReportName>('RFQ log')
  const filtered = useMemo(() => applyReportFilters(rows, filters), [rows, filters])
  const set = (key: keyof ReportFilters, value: string) => setFilters((current) => ({ ...current, [key]: value }))

  const table = useMemo(() => buildTable(report, filtered), [report, filtered])

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="grid">
        <label className="f"><span>From</span><input type="date" value={filters.from} onChange={(event) => set('from', event.target.value)} /></label>
        <label className="f"><span>To</span><input type="date" value={filters.to} onChange={(event) => set('to', event.target.value)} /></label>
        <label className="f"><span>Rep</span><select value={filters.rep} onChange={(event) => set('rep', event.target.value)}><option value="">Any</option>{choices(rows, 'rep').map((item) => <option key={item}>{item}</option>)}</select></label>
        <label className="f"><span>Customer</span><select value={filters.customer} onChange={(event) => set('customer', event.target.value)}><option value="">Any</option>{choices(rows, 'customer').map((item) => <option key={item}>{item}</option>)}</select></label>
        <label className="f"><span>Source</span><select value={filters.source} onChange={(event) => set('source', event.target.value)}><option value="">Any</option><option value="job_board">Job board</option><option value="field">Field</option></select></label>
        <label className="f"><span>Status</span><select value={filters.status} onChange={(event) => set('status', event.target.value)}><option value="">Submitted and done</option><option value="draft">Draft</option><option value="submitted">Submitted</option><option value="done">Done</option></select></label>
        <label className="f"><span>Job type</span><select value={filters.jobType} onChange={(event) => set('jobType', event.target.value)}><option value="">Any</option>{choices(rows, 'job_type').map((item) => <option key={item}>{item}</option>)}</select></label>
      </div>
      <div className="filters">
        {REPORTS.map((item) => <button key={item} type="button" className={`btn${report === item ? ' on' : ''}`} onClick={() => setReport(item)}>{item}</button>)}
        <button type="button" className="btn" onClick={() => printReport(report, table.html)}>Print</button>
        <button type="button" className="btn" onClick={() => download(`${report.replace(/\s+/g, '-').toLowerCase()}.csv`, toCsv(table.headers, table.rows))}>Export CSV</button>
      </div>
      <section className="card">
        <h2>{report}</h2>
        <div style={{ overflowX: 'auto' }} dangerouslySetInnerHTML={{ __html: table.html }} />
      </section>
    </div>
  )
}

function cell(value: unknown): string {
  return `<td>${value == null || value === '' ? '—' : String(value).replace(/[&<>]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[char] ?? char))}</td>`
}

function table(headers: string[], rows: unknown[][]): { headers: string[]; rows: unknown[][]; html: string } {
  const html = `<table><thead><tr>${headers.map((header) => `<th>${header}</th>`).join('')}</tr></thead><tbody>${
    rows.map((row) => `<tr>${row.map((value) => cell(value)).join('')}</tr>`).join('') || `<tr><td colspan="${headers.length}">Nothing in this range.</td></tr>`
  }</tbody></table>`
  return { headers, rows, html }
}

function money(value: number): string {
  return value ? String(Math.round(value)) : '—'
}

function days(value: number | null): string {
  return value == null ? '—' : value.toFixed(1)
}

function buildTable(report: ReportName, rows: RfqReportRow[]) {
  if (report === 'Pipeline aging') {
    const groups = pipelineGroups(rows)
    const lines = (['0-2', '3-7', '8-14', '15+'] as const).flatMap((bucket) => groups[bucket].map((row) => [
      bucket, row.rfq_number, row.opportunity, row.customer, row.rep, row.submitted_at ? formatWhen(row.submitted_at) : '',
    ]))
    return table(['Days', 'RFQ', 'Opportunity', 'Customer', 'Rep', 'Submitted'], lines)
  }
  if (report === 'Turnaround') {
    const lines = [
      ...turnaroundSummary(rows, 'rep').map((row) => ['Rep', row.label, row.count, days(row.average), days(row.median)]),
      ...turnaroundSummary(rows, 'job_type').map((row) => ['Job type', row.label, row.count, days(row.average), days(row.median)]),
    ]
    return table(['Group', 'Name', 'RFQs', 'Average days', 'Median days'], lines)
  }
  if (report === 'By customer') {
    return table(['Customer', 'RFQs', 'Valves', 'Quoted'], customerSummary(rows).map((row) => [row.customer, row.rfqs, row.valves, money(row.quoted)]))
  }
  if (report === 'Valves requested') {
    return table(['Type', 'Size', 'Class', 'Count'], valvesQuoted(rows).map((row) => [row.type, row.size, row.valveClass, row.count]))
  }
  if (report === 'Field sync log') {
    const field = rows.filter((row) => row.source === 'field')
    return table(
      ['RFQ', 'Tech', 'Customer', 'Captured', 'Received', 'Delay min', 'Files expected', 'Files received'],
      field.map((row) => [row.rfq_number, row.submitted_by_name, row.customer, row.captured_at ? formatWhen(row.captured_at) : '', row.received_at ? formatWhen(row.received_at) : '', row.sync_delay_minutes, row.files_expected, row.files_received]),
    )
  }
  return table(
    ['RFQ', 'Opportunity', 'Status', 'Source', 'Customer', 'Site', 'Rep', 'Job type', 'Submitted by', 'Created', 'Submitted', 'Done', 'Quote due', 'Valves', 'Part lines', 'Captured', 'Received', 'Delay min', 'Files expected', 'Files received', 'Files missing', 'Emailed', 'Price', 'Updated', 'Updated by'],
    rows.map((row) => [
      row.rfq_number, row.opportunity, row.status, row.source, row.customer, row.site, row.rep, row.job_type, row.submitted_by_name,
      row.created_at ? formatWhen(row.created_at) : '', row.submitted_at ? formatWhen(row.submitted_at) : '',
      row.done_at ? formatWhen(row.done_at) : '', row.quote_due, row.valve_count, row.part_line_count,
      row.captured_at ? formatWhen(row.captured_at) : '', row.received_at ? formatWhen(row.received_at) : '',
      row.sync_delay_minutes, row.files_expected, row.files_received, row.files_missing,
      row.emailed_at ? formatWhen(row.emailed_at) : '', row.price_to_quote, row.updated_at ? formatWhen(row.updated_at) : '', row.updated_by_name,
    ]),
  )
}
