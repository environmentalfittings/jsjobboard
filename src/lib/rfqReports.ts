import { supabase } from './supabase'

export type RfqValveFact = {
  type?: string
  size?: string
  valveClass?: string
  plantId?: string
  workScope?: string
  application?: string
}

export type RfqReportRow = {
  id: number
  rfq_number: string | null
  status: string
  source: string | null
  customer: string | null
  site: string | null
  rep: string | null
  job_type: string | null
  submitted_by_name: string | null
  submitted_by_user_id: string | null
  created_by_user_id: string | null
  created_by_name: string | null
  created_at: string
  submitted_at: string | null
  done_at: string | null
  done_by_name: string | null
  quote_due: string | null
  valve_count: number
  part_line_count: number
  valves: RfqValveFact[]
  captured_at: string | null
  received_at: string | null
  sync_delay_minutes: number | null
  files_expected: number
  files_received: number
  files_missing: number
  emailed_at: string | null
  opportunity: string | null
  price_to_quote: number | null
  updated_at: string
  updated_by_name: string | null
}

export type DashboardTile = 'open' | 'due-soon' | 'overdue' | 'done-month' | 'files-waiting' | 'field-today' | 'drafts-due'
export type FileSyncStatus = 'synced' | 'waiting' | 'late'
export type AgingBucket = '0-2' | '3-7' | '8-14' | '15+'

export type ReportFilters = {
  from: string
  to: string
  rep: string
  customer: string
  source: string
  status: string
  jobType: string
}

export const EMPTY_REPORT_FILTERS: ReportFilters = {
  from: '', to: '', rep: '', customer: '', source: '', status: '', jobType: '',
}

const DAY = 24 * 60 * 60 * 1000
const LATE_MS = 2 * 60 * 60 * 1000

export function filesMissing(expected: number, received: number): number {
  return Math.max((expected || 0) - (received || 0), 0)
}

export function fileSyncStatus(row: Pick<RfqReportRow, 'files_missing' | 'received_at'>, now = new Date()): FileSyncStatus {
  if ((row.files_missing || 0) <= 0) return 'synced'
  if (!row.received_at) return 'waiting'
  const age = now.getTime() - new Date(row.received_at).getTime()
  return age > LATE_MS ? 'late' : 'waiting'
}

export function agingBucket(submittedAt: string, now = new Date()): AgingBucket {
  const days = Math.floor((now.getTime() - new Date(submittedAt).getTime()) / DAY)
  if (days <= 2) return '0-2'
  if (days <= 7) return '3-7'
  if (days <= 14) return '8-14'
  return '15+'
}

export function turnaroundDays(submittedAt: string, doneAt: string): number | null {
  const days = (new Date(doneAt).getTime() - new Date(submittedAt).getTime()) / DAY
  if (!Number.isFinite(days) || days < 0) return null
  return days
}

export function average(values: number[]): number | null {
  if (!values.length) return null
  return values.reduce((sum, value) => sum + value, 0) / values.length
}

export function median(values: number[]): number | null {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

function dayKey(iso: string): string {
  return iso.slice(0, 10)
}

function sameMonth(iso: string, now: Date): boolean {
  const date = new Date(iso)
  return date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth()
}

export function rowsForTile(rows: RfqReportRow[], tile: DashboardTile, now = new Date()): RfqReportRow[] {
  const today = now.toISOString().slice(0, 10)
  const soon = new Date(now.getTime() + 3 * DAY).toISOString().slice(0, 10)
  return rows.filter((row) => {
    if (tile === 'open') return row.status === 'submitted'
    if (tile === 'due-soon') {
      return row.status === 'submitted' && !!row.quote_due && row.quote_due >= today && row.quote_due <= soon
    }
    if (tile === 'overdue') return row.status === 'submitted' && !!row.quote_due && row.quote_due < today
    if (tile === 'done-month') return row.status === 'done' && !!row.done_at && sameMonth(row.done_at, now)
    if (tile === 'files-waiting') return row.status !== 'draft' && row.source === 'field' && row.files_missing > 0
    if (tile === 'drafts-due') return row.status === 'draft' && !!row.quote_due
    return row.status !== 'draft' && row.source === 'field' && !!row.received_at && dayKey(row.received_at) === today
  })
}

export function fieldSyncRows(rows: RfqReportRow[], now = new Date()): RfqReportRow[] {
  const cutoff = now.getTime() - 14 * DAY
  const rank = { late: 0, waiting: 1, synced: 2 }
  return rows
    .filter((row) => row.status !== 'draft' && row.source === 'field' && row.received_at && new Date(row.received_at).getTime() >= cutoff)
    .slice()
    .sort((a, b) => rank[fileSyncStatus(a, now)] - rank[fileSyncStatus(b, now)] || (b.received_at ?? '').localeCompare(a.received_at ?? ''))
}

function clean(value: string | null | undefined): string {
  return (value ?? '').trim()
}

export function valvePhrase(valve: RfqValveFact): string {
  const identity = [clean(valve.size), clean(valve.type), clean(valve.valveClass) ? `class ${clean(valve.valveClass)}` : ''].filter(Boolean).join(' ')
  const plant = clean(valve.plantId)
  const scope = clean(valve.workScope) || clean(valve.application)
  return [identity, plant ? `plant ${plant}` : '', scope].filter(Boolean).join(', ')
}

/** Job type, site, and the valves the customer asked about. */
export function inquirySummary(row: Pick<RfqReportRow, 'job_type' | 'valves' | 'site' | 'customer' | 'part_line_count'>): string {
  const valves = (row.valves ?? []).map(valvePhrase).filter(Boolean)
  const shown = valves.slice(0, 2).join('; ')
  const more = valves.length > 2 ? ` and ${valves.length - 2} more` : ''
  const work = shown ? `${shown}${more}` : row.part_line_count ? `${row.part_line_count} part lines` : ''
  const site = clean(row.site) && clean(row.site) !== clean(row.customer) ? clean(row.site) : ''
  return [clean(row.job_type), site, work].filter(Boolean).join(' · ') || 'No job details yet'
}

export type ActivityItem = {
  id: number
  rfqNumber: string
  kind: 'Created' | 'Submitted' | 'Done'
  who: string
  at: string
  customer: string
  inquiry: string
  opportunity: string
}

export function recentActivity(rows: RfqReportRow[]): ActivityItem[] {
  const events: ActivityItem[] = []
  for (const row of rows) {
    if (row.status === 'draft') continue
    const shared = {
      id: row.id,
      rfqNumber: row.rfq_number || 'Draft',
      customer: row.customer || 'No customer yet',
      inquiry: inquirySummary(row),
      opportunity: row.opportunity || '',
    }
    if (row.created_at) events.push({ ...shared, kind: 'Created', who: row.created_by_name || '—', at: row.created_at })
    if (row.submitted_at) events.push({ ...shared, kind: 'Submitted', who: row.submitted_by_name || '—', at: row.submitted_at })
    if (row.done_at) events.push({ ...shared, kind: 'Done', who: row.done_by_name || '—', at: row.done_at })
  }
  return events.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 12)
}

export function weekStart(iso: string): string {
  const date = new Date(iso)
  const day = date.getUTCDay()
  const monday = new Date(date)
  monday.setUTCDate(date.getUTCDate() - ((day + 6) % 7))
  return monday.toISOString().slice(0, 10)
}

export function submittedByWeek(rows: RfqReportRow[], now = new Date()): Array<{ week: string; jobBoard: number; field: number }> {
  const weeks: string[] = []
  for (let i = 11; i >= 0; i -= 1) {
    weeks.push(weekStart(new Date(now.getTime() - i * 7 * DAY).toISOString()))
  }
  return weeks.map((week) => {
    const match = rows.filter((row) => row.submitted_at && weekStart(row.submitted_at) === week)
    return {
      week,
      jobBoard: match.filter((row) => row.source !== 'field').length,
      field: match.filter((row) => row.source === 'field').length,
    }
  })
}

export function countLabeled(rows: RfqReportRow[], labelOf: (row: RfqReportRow) => string): Array<{ label: string; count: number }> {
  const counts = new Map<string, number>()
  for (const row of rows) {
    const label = labelOf(row).trim() || '—'
    counts.set(label, (counts.get(label) ?? 0) + 1)
  }
  return [...counts.entries()].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
}

export function applyReportFilters(rows: RfqReportRow[], filters: ReportFilters): RfqReportRow[] {
  return rows.filter((row) => {
    const submitted = row.submitted_at ? dayKey(row.submitted_at) : ''
    if (filters.from && (!submitted || submitted < filters.from)) return false
    if (filters.to && (!submitted || submitted > filters.to)) return false
    if (filters.rep && (row.rep || '') !== filters.rep) return false
    if (filters.customer && (row.customer || '') !== filters.customer) return false
    if (filters.source && (row.source || 'job_board') !== filters.source) return false
    if (!filters.status && row.status === 'draft') return false
    if (filters.status && row.status !== filters.status) return false
    if (filters.jobType && (row.job_type || '') !== filters.jobType) return false
    return true
  })
}

export function pipelineGroups(rows: RfqReportRow[], now = new Date()): Record<AgingBucket, RfqReportRow[]> {
  const groups: Record<AgingBucket, RfqReportRow[]> = { '0-2': [], '3-7': [], '8-14': [], '15+': [] }
  for (const row of rows) {
    if (row.status !== 'submitted' || !row.submitted_at) continue
    groups[agingBucket(row.submitted_at, now)].push(row)
  }
  return groups
}

export function turnaroundSummary(rows: RfqReportRow[], key: 'rep' | 'job_type'): Array<{ label: string; count: number; average: number | null; median: number | null }> {
  const groups = new Map<string, number[]>()
  for (const row of rows) {
    if (!row.submitted_at || !row.done_at) continue
    const days = turnaroundDays(row.submitted_at, row.done_at)
    if (days == null) continue
    const label = (key === 'rep' ? row.rep : row.job_type) || '—'
    const list = groups.get(label) ?? []
    list.push(days)
    groups.set(label, list)
  }
  return [...groups.entries()].map(([label, values]) => ({
    label, count: values.length, average: average(values), median: median(values),
  })).sort((a, b) => a.label.localeCompare(b.label))
}

export function customerSummary(rows: RfqReportRow[]): Array<{ customer: string; rfqs: number; valves: number; quoted: number }> {
  const groups = new Map<string, { rfqs: number; valves: number; quoted: number }>()
  for (const row of rows) {
    const customer = row.customer || '—'
    const current = groups.get(customer) ?? { rfqs: 0, valves: 0, quoted: 0 }
    current.rfqs += 1
    current.valves += row.valve_count || 0
    current.quoted += row.price_to_quote || 0
    groups.set(customer, current)
  }
  return [...groups.entries()].map(([customer, value]) => ({ customer, ...value })).sort((a, b) => b.rfqs - a.rfqs || a.customer.localeCompare(b.customer))
}

export function valvesQuoted(rows: RfqReportRow[]): Array<{ type: string; size: string; valveClass: string; count: number }> {
  const groups = new Map<string, { type: string; size: string; valveClass: string; count: number }>()
  for (const row of rows) {
    for (const valve of row.valves ?? []) {
      const type = (valve.type || '').trim() || '—'
      const size = (valve.size || '').trim() || '—'
      const valveClass = (valve.valveClass || '').trim() || '—'
      if (type === '—' && size === '—' && valveClass === '—') continue
      const key = `${type}|${size}|${valveClass}`
      const current = groups.get(key) ?? { type, size, valveClass, count: 0 }
      current.count += 1
      groups.set(key, current)
    }
  }
  return [...groups.values()].sort((a, b) => b.count - a.count || a.type.localeCompare(b.type))
}

export function csvEscape(value: unknown): string {
  const text = value == null ? '' : String(value)
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

export function toCsv(headers: string[], rows: unknown[][]): string {
  return [headers.map(csvEscape).join(','), ...rows.map((row) => row.map(csvEscape).join(','))].join('\n')
}

function asNumber(value: unknown): number {
  const number = Number(value)
  return Number.isFinite(number) ? number : 0
}

function asRows(data: unknown[]): RfqReportRow[] {
  return data.map((item) => {
    const row = item as Record<string, unknown>
    return {
      id: asNumber(row.id),
      rfq_number: row.rfq_number == null ? null : String(row.rfq_number),
      status: String(row.status ?? ''),
      source: row.source == null ? null : String(row.source),
      customer: row.customer == null ? null : String(row.customer),
      site: row.site == null ? null : String(row.site),
      rep: row.rep == null ? null : String(row.rep),
      job_type: row.job_type == null ? null : String(row.job_type),
      submitted_by_name: row.submitted_by_name == null ? null : String(row.submitted_by_name),
      submitted_by_user_id: row.submitted_by_user_id == null ? null : String(row.submitted_by_user_id),
      created_by_user_id: row.created_by_user_id == null ? null : String(row.created_by_user_id),
      created_by_name: row.created_by_name == null ? null : String(row.created_by_name),
      created_at: String(row.created_at ?? ''),
      submitted_at: row.submitted_at == null ? null : String(row.submitted_at),
      done_at: row.done_at == null ? null : String(row.done_at),
      done_by_name: row.done_by_name == null ? null : String(row.done_by_name),
      quote_due: row.quote_due == null ? null : String(row.quote_due).slice(0, 10),
      valve_count: asNumber(row.valve_count),
      part_line_count: asNumber(row.part_line_count),
      valves: Array.isArray(row.valves) ? row.valves as RfqValveFact[] : [],
      captured_at: row.captured_at == null ? null : String(row.captured_at),
      received_at: row.received_at == null ? null : String(row.received_at),
      sync_delay_minutes: row.sync_delay_minutes == null ? null : asNumber(row.sync_delay_minutes),
      files_expected: asNumber(row.files_expected),
      files_received: asNumber(row.files_received),
      files_missing: asNumber(row.files_missing),
      emailed_at: row.emailed_at == null ? null : String(row.emailed_at),
      opportunity: row.opportunity == null ? null : String(row.opportunity),
      price_to_quote: row.price_to_quote == null || row.price_to_quote === '' ? null : asNumber(row.price_to_quote),
      updated_at: String(row.updated_at ?? ''),
      updated_by_name: row.updated_by_name == null ? null : String(row.updated_by_name),
    }
  })
}

export async function loadRfqReport(scope: { seeAll: boolean; userId: string | null }): Promise<{ rows: RfqReportRow[]; error: string | null }> {
  let query = supabase.from('sales_rfq_report').select('*').order('updated_at', { ascending: false }).limit(2000)
  if (!scope.seeAll) {
    if (!scope.userId) return { rows: [], error: null }
    query = query.or(`submitted_by_user_id.eq.${scope.userId},created_by_user_id.eq.${scope.userId}`)
  }
  const { data, error } = await query
  if (error) return { rows: [], error: error.message }
  return { rows: asRows(data ?? []), error: null }
}

export function reportMissingView(message: string): boolean {
  return /sales_rfq_report|done_at|emailed_at/i.test(message) && /does not exist|schema cache|could not find/i.test(message)
}
