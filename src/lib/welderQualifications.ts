import { supabase } from './supabase'
import { openPreviewWindow, showHtmlPreview } from './printHtml'

export const WPQ_CATEGORY = 'wpq'
export const WPQ_ALERT_DAYS = 30

export type WpqStatus = 'current' | 'due_soon' | 'lapsed' | 'revoked'
export type JointOrOverlay = 'Joint' | 'Overlay'
export type ContinuitySource = 'traveler' | 'manual' | 'import'

export type WeldEmployee = {
  id: string
  full_name: string
  is_welder: boolean
  welder_stamp: string
  is_active: boolean
  auth_user_id: string | null
}

export type WpsDoc = {
  id: number
  title: string
  pqr_numbers: string[]
  weld_processes: string[]
  weld_modes: string[]
}

export type WpqDoc = {
  id: number
  title: string
  file_name: string
  storage_path: string
  welder_employee_id: string | null
  wpq_number: string
  test_date: string | null
  test_wps_document_id: number | null
  weld_processes: string[]
  weld_modes: string[]
  positions_qualified: string[]
  p_number_range: string
  f_numbers: string
  deposit_thickness_max: string
  pipe_diameter_min: string
  backing: string
  continuity_label: string
  continuity_wps_document_ids: number[]
  joint_or_overlay: JointOrOverlay | null
  revoked_at: string | null
  revoked_reason: string
}

export type ContinuityJobLink = {
  valveId: string
  valveRowId: number | null
  itpItemId: string | null
  wpsDocumentId: number | null
  source: ContinuitySource
  addedBy: string
  addedAt: string
}

export type ContinuityHistoryAction = 'marked' | 'job_added' | 'note_changed' | 'removed'

export type ContinuityHistoryRow = {
  id: number
  continuity_id: number
  welder_employee_id: string
  wpq_document_id: number
  month: string
  action: ContinuityHistoryAction
  changed_by_user_id: string | null
  changed_by_name: string
  changed_at: string
  reason: string
  before: Record<string, unknown> | null
  after: Record<string, unknown> | null
}

export type ContinuityRow = {
  id: number
  welder_employee_id: string
  wpq_document_id: number
  month: string
  source: ContinuitySource
  valve_id: string | null
  valve_row_id: number | null
  itp_item_id: string | null
  wps_document_id: number | null
  job_links: ContinuityJobLink[]
  entered_by: string
  entered_by_user_id: string | null
  created_at: string
  updated_by_user_id: string | null
  updated_at: string | null
  notes: string
}

export type WpqStatusInfo = {
  status: WpqStatus
  lastWelded: string | null
  expiresOn: string | null
  daysLeft: number | null
}

const WPQ_SELECT =
  'id,title,file_name,storage_path,welder_employee_id,wpq_number,test_date,test_wps_document_id,weld_processes,weld_modes,positions_qualified,p_number_range,f_numbers,deposit_thickness_max,pipe_diameter_min,backing,continuity_label,continuity_wps_document_ids,joint_or_overlay,revoked_at,revoked_reason'

const WPS_SELECT = 'id,title,pqr_numbers,weld_processes,weld_modes'

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.map((item) => String(item ?? '').trim()).filter(Boolean)
}

function asNumberArray(value: unknown): number[] {
  if (!Array.isArray(value)) return []
  return value.map((item) => Number(item)).filter((item) => Number.isFinite(item))
}

function asJoint(value: unknown): JointOrOverlay | null {
  return value === 'Joint' || value === 'Overlay' ? value : null
}

export function monthStart(value: Date | string): string {
  const date = typeof value === 'string' ? new Date(`${value.slice(0, 10)}T00:00:00`) : value
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  return `${year}-${month}-01`
}

export function addCalendarMonths(isoDate: string, months: number): string {
  const [year, month, day] = isoDate.slice(0, 10).split('-').map(Number)
  const next = new Date(year, (month ?? 1) - 1 + months, day ?? 1)
  const y = next.getFullYear()
  const m = String(next.getMonth() + 1).padStart(2, '0')
  const d = String(next.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export function daysBetween(fromIso: string, toIso: string): number {
  const from = new Date(`${fromIso.slice(0, 10)}T00:00:00`).getTime()
  const to = new Date(`${toIso.slice(0, 10)}T00:00:00`).getTime()
  return Math.round((to - from) / 86400000)
}

export function localToday(): string {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export function wpqStatus(
  wpq: Pick<WpqDoc, 'id' | 'test_date' | 'revoked_at'>,
  continuity: ContinuityRow[],
  today = localToday(),
): WpqStatusInfo {
  if (wpq.revoked_at) {
    return { status: 'revoked', lastWelded: null, expiresOn: null, daysLeft: null }
  }
  const months = continuity
    .filter((row) => row.wpq_document_id === wpq.id)
    .map((row) => row.month.slice(0, 10))
  const lastContinuity = months.sort().at(-1) ?? null
  const testDate = wpq.test_date?.slice(0, 10) || null
  const lastWelded = [testDate, lastContinuity].filter(Boolean).sort().at(-1) ?? null
  if (!lastWelded) {
    return { status: 'lapsed', lastWelded: null, expiresOn: null, daysLeft: null }
  }
  const expiresOn = addCalendarMonths(lastWelded, 6)
  const daysLeft = daysBetween(today, expiresOn)
  if (daysLeft < 0) return { status: 'lapsed', lastWelded, expiresOn, daysLeft }
  if (daysLeft <= WPQ_ALERT_DAYS) return { status: 'due_soon', lastWelded, expiresOn, daysLeft }
  return { status: 'current', lastWelded, expiresOn, daysLeft }
}

export function wpqStatusLabel(status: WpqStatus): string {
  if (status === 'due_soon') return 'Due soon'
  if (status === 'lapsed') return 'Lapsed'
  if (status === 'revoked') return 'Revoked'
  return 'Current'
}

export function processesOverlap(a: string[], b: string[]): boolean {
  const right = new Set(b.map((item) => item.trim().toUpperCase()).filter(Boolean))
  return a.some((item) => right.has(item.trim().toUpperCase()))
}

export function mapWpq(row: Record<string, unknown>): WpqDoc {
  return {
    id: Number(row.id),
    title: String(row.title ?? ''),
    file_name: String(row.file_name ?? ''),
    storage_path: String(row.storage_path ?? ''),
    welder_employee_id: row.welder_employee_id == null ? null : String(row.welder_employee_id),
    wpq_number: String(row.wpq_number ?? ''),
    test_date: row.test_date == null ? null : String(row.test_date).slice(0, 10),
    test_wps_document_id: row.test_wps_document_id == null ? null : Number(row.test_wps_document_id),
    weld_processes: asStringArray(row.weld_processes),
    weld_modes: asStringArray(row.weld_modes),
    positions_qualified: asStringArray(row.positions_qualified),
    p_number_range: String(row.p_number_range ?? ''),
    f_numbers: String(row.f_numbers ?? ''),
    deposit_thickness_max: String(row.deposit_thickness_max ?? ''),
    pipe_diameter_min: String(row.pipe_diameter_min ?? ''),
    backing: String(row.backing ?? ''),
    continuity_label: String(row.continuity_label ?? ''),
    continuity_wps_document_ids: asNumberArray(row.continuity_wps_document_ids),
    joint_or_overlay: asJoint(row.joint_or_overlay),
    revoked_at: row.revoked_at == null ? null : String(row.revoked_at),
    revoked_reason: String(row.revoked_reason ?? ''),
  }
}

function mapWps(row: Record<string, unknown>): WpsDoc {
  return {
    id: Number(row.id),
    title: String(row.title ?? ''),
    pqr_numbers: asStringArray(row.pqr_numbers),
    weld_processes: asStringArray(row.weld_processes),
    weld_modes: asStringArray(row.weld_modes),
  }
}

function mapContinuity(row: Record<string, unknown>): ContinuityRow {
  const links = Array.isArray(row.job_links) ? row.job_links : []
  return {
    id: Number(row.id),
    welder_employee_id: String(row.welder_employee_id ?? ''),
    wpq_document_id: Number(row.wpq_document_id),
    month: String(row.month ?? '').slice(0, 10),
    source: row.source === 'traveler' || row.source === 'import' ? row.source : 'manual',
    valve_id: row.valve_id == null ? null : String(row.valve_id),
    valve_row_id: row.valve_row_id == null ? null : Number(row.valve_row_id),
    itp_item_id: row.itp_item_id == null ? null : String(row.itp_item_id),
    wps_document_id: row.wps_document_id == null ? null : Number(row.wps_document_id),
    job_links: links.map((link) => {
      const item = (link ?? {}) as Record<string, unknown>
      return {
        valveId: String(item.valveId ?? item.valve_id ?? ''),
        valveRowId: item.valveRowId == null && item.valve_row_id == null ? null : Number(item.valveRowId ?? item.valve_row_id),
        itpItemId: item.itpItemId == null && item.itp_item_id == null ? null : String(item.itpItemId ?? item.itp_item_id),
        wpsDocumentId:
          item.wpsDocumentId == null && item.wps_document_id == null
            ? null
            : Number(item.wpsDocumentId ?? item.wps_document_id),
        source: item.source === 'traveler' || item.source === 'import' ? item.source : 'manual',
        addedBy: String(item.addedBy ?? item.added_by ?? ''),
        addedAt: String(item.addedAt ?? item.added_at ?? ''),
      }
    }),
    entered_by: String(row.entered_by ?? ''),
    entered_by_user_id: row.entered_by_user_id == null ? null : String(row.entered_by_user_id),
    created_at: String(row.created_at ?? ''),
    updated_by_user_id: row.updated_by_user_id == null ? null : String(row.updated_by_user_id),
    updated_at: row.updated_at == null ? null : String(row.updated_at),
    notes: String(row.notes ?? ''),
  }
}

function mapHistory(row: Record<string, unknown>): ContinuityHistoryRow {
  const action = row.action
  return {
    id: Number(row.id),
    continuity_id: Number(row.continuity_id),
    welder_employee_id: String(row.welder_employee_id ?? ''),
    wpq_document_id: Number(row.wpq_document_id),
    month: String(row.month ?? '').slice(0, 10),
    action:
      action === 'job_added' || action === 'note_changed' || action === 'removed' ? action : 'marked',
    changed_by_user_id: row.changed_by_user_id == null ? null : String(row.changed_by_user_id),
    changed_by_name: String(row.changed_by_name ?? ''),
    changed_at: String(row.changed_at ?? ''),
    reason: String(row.reason ?? ''),
    before: row.before && typeof row.before === 'object' ? (row.before as Record<string, unknown>) : null,
    after: row.after && typeof row.after === 'object' ? (row.after as Record<string, unknown>) : null,
  }
}

export function continuityActionLabel(action: ContinuityHistoryAction): string {
  if (action === 'job_added') return 'Job added'
  if (action === 'note_changed') return 'Note changed'
  if (action === 'removed') return 'Removed'
  return 'Marked'
}

export function formatContinuityWhen(value: string | null | undefined): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString()
}

export function formatContinuityDay(value: string | null | undefined): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    const [year, month, day] = value.slice(0, 10).split('-')
    if (year && month && day) return `${month}/${day}/${year}`
    return value
  }
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${month}/${day}/${date.getFullYear()}`
}

export function historyJobLabel(row: ContinuityHistoryRow): string {
  const links = Array.isArray(row.after?.job_links) ? row.after.job_links : []
  const jobs = links
    .map((link) => {
      const item = (link ?? {}) as Record<string, unknown>
      return String(item.valveId ?? item.valve_id ?? '').trim()
    })
    .filter(Boolean)
  if (jobs.length) return jobs.join(', ')
  const valve = row.after?.valve_id ?? row.before?.valve_id
  return valve == null ? '' : String(valve)
}

export function missingWeldSchema(message: string | undefined): boolean {
  return /is_welder|welder_stamp|pqr_numbers|welder_continuity|wpq_number|continuity_wps/i.test(message ?? '')
}

export async function loadWeldEmployees(): Promise<{ rows: WeldEmployee[]; error: string | null }> {
  const { data, error } = await supabase
    .from('employees')
    .select('id,full_name,is_welder,welder_stamp,is_active,auth_user_id')
    .order('last_name')
  if (error) return { rows: [], error: error.message }
  return {
    rows: ((data ?? []) as Record<string, unknown>[]).map((row) => ({
      id: String(row.id),
      full_name: String(row.full_name ?? ''),
      is_welder: Boolean(row.is_welder),
      welder_stamp: String(row.welder_stamp ?? ''),
      is_active: row.is_active !== false,
      auth_user_id: row.auth_user_id == null ? null : String(row.auth_user_id),
    })),
    error: null,
  }
}

export async function loadWpsDocs(): Promise<{ rows: WpsDoc[]; error: string | null }> {
  const { data, error } = await supabase
    .from('resource_documents')
    .select(WPS_SELECT)
    .eq('category', 'weld_procedure')
    .order('title')
  if (error) return { rows: [], error: error.message }
  return { rows: ((data ?? []) as Record<string, unknown>[]).map(mapWps), error: null }
}

export async function loadWpqDocs(): Promise<{ rows: WpqDoc[]; error: string | null }> {
  const { data, error } = await supabase
    .from('resource_documents')
    .select(WPQ_SELECT)
    .eq('category', 'wpq')
    .order('wpq_number')
  if (error) return { rows: [], error: error.message }
  return { rows: ((data ?? []) as Record<string, unknown>[]).map(mapWpq), error: null }
}

export async function loadContinuityHistory(
  welderId?: string,
): Promise<{ rows: ContinuityHistoryRow[]; error: string | null }> {
  let query = supabase.from('welder_continuity_history').select('*').order('changed_at', { ascending: false })
  if (welderId) query = query.eq('welder_employee_id', welderId)
  const { data, error } = await query
  if (error) return { rows: [], error: error.message }
  return { rows: ((data ?? []) as Record<string, unknown>[]).map(mapHistory), error: null }
}

export async function currentContinuityActorName(): Promise<string> {
  const { data } = await supabase.auth.getUser()
  const uid = data.user?.id
  if (!uid) return ''
  const { data: employee } = await supabase
    .from('employees')
    .select('full_name')
    .eq('auth_user_id', uid)
    .maybeSingle()
  const employeeName = String(employee?.full_name ?? '').trim()
  if (employeeName) return employeeName
  const { data: profile } = await supabase.from('profiles').select('full_name').eq('id', uid).maybeSingle()
  const profileName = String(profile?.full_name ?? '').trim()
  if (profileName) return profileName
  return data.user?.email?.trim() || ''
}

export async function removeContinuityMonth(id: number, reason: string): Promise<string | null> {
  const trimmed = reason.trim()
  if (!trimmed) return 'A reason is required to remove a continuity mark.'
  const { error } = await supabase.rpc('remove_continuity_month', {
    p_id: id,
    p_reason: trimmed,
  })
  return error?.message ?? null
}

export async function loadContinuity(welderId?: string): Promise<{ rows: ContinuityRow[]; error: string | null }> {
  let query = supabase.from('welder_continuity').select('*').order('month', { ascending: false })
  if (welderId) query = query.eq('welder_employee_id', welderId)
  const { data, error } = await query
  if (error) return { rows: [], error: error.message }
  return { rows: ((data ?? []) as Record<string, unknown>[]).map(mapContinuity), error: null }
}

export async function setEmployeeWelder(
  employeeId: string,
  isWelder: boolean,
  stamp: string,
): Promise<string | null> {
  const { error } = await supabase
    .from('employees')
    .update({
      is_welder: isWelder,
      welder_stamp: stamp.trim() || null,
    })
    .eq('id', employeeId)
  return error?.message ?? null
}

function sameJob(a: ContinuityJobLink, b: ContinuityJobLink): boolean {
  return (
    a.valveId === b.valveId &&
    a.itpItemId === b.itpItemId &&
    a.wpsDocumentId === b.wpsDocumentId &&
    a.source === b.source
  )
}

export async function upsertContinuityMonth(input: {
  welderEmployeeId: string
  wpqDocumentId: number
  month: string
  source: ContinuitySource
  /** Ignored. The database trigger records the signed-in user. */
  enteredBy?: string
  notes?: string
  valveId?: string | null
  valveRowId?: number | null
  itpItemId?: string | null
  wpsDocumentId?: number | null
}): Promise<string | null> {
  const month = monthStart(input.month)
  if (month > monthStart(localToday())) return 'A future month cannot be marked.'

  const { data: wpq, error: wpqError } = await supabase
    .from('resource_documents')
    .select('id,category,welder_employee_id')
    .eq('id', input.wpqDocumentId)
    .maybeSingle()
  if (wpqError) return wpqError.message
  if (!wpq || wpq.category !== 'wpq') return 'That WPQ was not found.'
  if (String(wpq.welder_employee_id ?? '') !== input.welderEmployeeId) {
    return 'That WPQ belongs to a different welder. It cannot be used on this continuity log.'
  }

  const addedBy = await currentContinuityActorName()
  const addedAt = new Date().toISOString()
  const link: ContinuityJobLink | null =
    input.valveId || input.wpsDocumentId
      ? {
          valveId: input.valveId?.trim() || '',
          valveRowId: input.valveRowId ?? null,
          itpItemId: input.itpItemId ?? null,
          wpsDocumentId: input.wpsDocumentId ?? null,
          source: input.source,
          addedBy,
          addedAt,
        }
      : null

  const { data: existing, error: readError } = await supabase
    .from('welder_continuity')
    .select('*')
    .eq('wpq_document_id', input.wpqDocumentId)
    .eq('month', month)
    .maybeSingle()
  if (readError) return readError.message

  if (!existing) {
    const { error } = await supabase.from('welder_continuity').insert({
      welder_employee_id: input.welderEmployeeId,
      wpq_document_id: input.wpqDocumentId,
      month,
      source: input.source,
      valve_id: input.valveId?.trim() || null,
      valve_row_id: input.valveRowId ?? null,
      itp_item_id: input.itpItemId ?? null,
      wps_document_id: input.wpsDocumentId ?? null,
      job_links: link ? [link] : [],
      notes: input.notes?.trim() || '',
    })
    if (error && /duplicate|unique/i.test(error.message)) {
      return upsertContinuityMonth(input)
    }
    return error?.message ?? null
  }

  const current = mapContinuity(existing as Record<string, unknown>)
  const jobLinks = link && !current.job_links.some((item) => sameJob(item, link))
    ? [...current.job_links, link]
    : current.job_links
  const notes = [current.notes, input.notes?.trim()].filter(Boolean).join('\n')
  const { error } = await supabase
    .from('welder_continuity')
    .update({
      job_links: jobLinks,
      notes,
      source: current.source === 'traveler' || input.source === 'traveler' ? 'traveler' : input.source,
      valve_id: current.valve_id || input.valveId?.trim() || null,
      valve_row_id: current.valve_row_id ?? input.valveRowId ?? null,
      itp_item_id: current.itp_item_id || input.itpItemId || null,
      wps_document_id: current.wps_document_id ?? input.wpsDocumentId ?? null,
    })
    .eq('id', current.id)
  return error?.message ?? null
}

export function welderHasCurrentWpqForWps(
  welderId: string,
  wps: WpsDoc | undefined,
  wpqs: WpqDoc[],
  continuity: ContinuityRow[],
): boolean {
  if (!wps) return false
  return wpqs.some((wpq) => {
    if (wpq.welder_employee_id !== welderId) return false
    const status = wpqStatus(wpq, continuity).status
    if (status !== 'current' && status !== 'due_soon') return false
    return processesOverlap(wpq.weld_processes, wps.weld_processes)
  })
}

export async function recordTravelerWeldContinuity(input: {
  welderEmployeeId: string
  wpsDocumentId: number
  valveId: string
  valveRowId: number | null
  itpItemId: string
  enteredBy: string
}): Promise<string | null> {
  const [{ rows: wpsRows, error: wpsError }, { rows: wpqs, error: wpqError }, continuity] = await Promise.all([
    loadWpsDocs(),
    loadWpqDocs(),
    loadContinuity(input.welderEmployeeId),
  ])
  if (wpsError) return wpsError
  if (wpqError) return wpqError
  if (continuity.error) return continuity.error
  const wps = wpsRows.find((row) => row.id === input.wpsDocumentId)
  if (!wps) return 'The selected WPS was not found.'

  const month = monthStart(localToday())
  const matches = wpqs.filter((wpq) => {
    if (wpq.welder_employee_id !== input.welderEmployeeId) return false
    const status = wpqStatus(wpq, continuity.rows).status
    if (status !== 'current' && status !== 'due_soon') return false
    return processesOverlap(wpq.weld_processes, wps.weld_processes)
  })

  for (const wpq of matches) {
    const error = await upsertContinuityMonth({
      welderEmployeeId: input.welderEmployeeId,
      wpqDocumentId: wpq.id,
      month,
      source: 'traveler',
      enteredBy: input.enteredBy,
      valveId: input.valveId,
      valveRowId: input.valveRowId,
      itpItemId: input.itpItemId,
      wpsDocumentId: input.wpsDocumentId,
    })
    if (error) return error
  }
  return null
}

export function wpsChoiceLabel(wps: WpsDoc): string {
  const pqr = wps.pqr_numbers.length ? ` · PQR ${wps.pqr_numbers.join(', ')}` : ''
  return `${wps.title}${pqr}`
}

export function welderChoiceLabel(welder: WeldEmployee): string {
  return welder.welder_stamp ? `${welder.full_name} (${welder.welder_stamp})` : welder.full_name
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

export function continuityCellMark(
  month: string,
  today: string,
  marked: boolean,
): '' | 'X' | 'O' {
  if (month > monthStart(today)) return ''
  if (marked) return 'X'
  if (month < monthStart(today)) return 'O'
  return ''
}

export function buildContinuityLogHtml(input: {
  year: number
  checkedBy: string
  welders: WeldEmployee[]
  wpqs: WpqDoc[]
  wps: WpsDoc[]
  continuity: ContinuityRow[]
  history?: ContinuityHistoryRow[]
}): string {
  const today = localToday()
  const history = input.history ?? []
  const pages = input.welders.map((welder) => {
    const rows = input.wpqs.filter((wpq) => wpq.welder_employee_id === welder.id && !wpq.revoked_at)
    const yearHistory = history
      .filter((row) => row.welder_employee_id === welder.id && row.month.startsWith(String(input.year)))
      .slice()
      .sort((a, b) => b.changed_at.localeCompare(a.changed_at))
    const last = yearHistory[0]
    const entries = input.continuity
      .filter((row) => row.welder_employee_id === welder.id && row.month.startsWith(String(input.year)))
      .slice()
      .sort((a, b) => a.month.localeCompare(b.month))
      .map((row) => {
        const wpq = input.wpqs.find((item) => item.id === row.wpq_document_id)
        const jobs = row.job_links.map((link) => link.valveId).filter(Boolean).join(', ') || row.valve_id || '—'
        return `<tr>
          <td>${escapeHtml(row.month.slice(0, 7))}</td>
          <td>${escapeHtml(wpq?.wpq_number || wpq?.title || String(row.wpq_document_id))}</td>
          <td>${escapeHtml(row.entered_by || '—')}</td>
          <td>${escapeHtml(formatContinuityWhen(row.created_at))}</td>
          <td>${escapeHtml(jobs)}</td>
        </tr>`
      })
      .join('')
    const sections: { title: string; kind: JointOrOverlay }[] = [
      { title: 'Manual/Machine Joint', kind: 'Joint' },
      { title: 'Manual/Machine Overlay', kind: 'Overlay' },
    ]
    const body = sections
      .map((section) => {
        const sectionRows = rows.filter((wpq) => (wpq.joint_or_overlay ?? 'Joint') === section.kind)
        const lines = sectionRows
          .map((wpq) => {
            const wpsLines = wpq.continuity_wps_document_ids
              .map((id) => input.wps.find((doc) => doc.id === id)?.title ?? String(id))
              .map((title) => escapeHtml(title))
              .join('<br>')
            const cells = MONTHS.map((_, index) => {
              const month = `${input.year}-${String(index + 1).padStart(2, '0')}-01`
              const marked = input.continuity.some(
                (row) => row.wpq_document_id === wpq.id && row.month.slice(0, 10) === month,
              )
              return `<td>${continuityCellMark(month, today, marked)}</td>`
            }).join('')
            return `<tr>
              <td>${escapeHtml(wpq.continuity_label || '—')}</td>
              <td>${escapeHtml(wpq.weld_processes.join(', ') || '—')}</td>
              <td>${wpsLines || '—'}</td>
              <td>${escapeHtml(wpq.wpq_number || wpq.title)}</td>
              ${cells}
            </tr>`
          })
          .join('')
        return `<h3>${section.title}</h3>
          <table>
            <thead><tr><th>Material</th><th>Process</th><th>WPS</th><th>WPQ</th>${MONTHS.map((m) => `<th>${m}</th>`).join('')}</tr></thead>
            <tbody>${lines || '<tr><td colspan="16">None</td></tr>'}</tbody>
          </table>`
      })
      .join('')
    return `<section class="page">
      <h1>Quality Assurance Documentation</h1>
      <p>Year: ${input.year} &nbsp;&nbsp; Checked By: ${escapeHtml(input.checkedBy || '____________________')}</p>
      <p>Welder Name: ${escapeHtml(welder.full_name)} &nbsp;&nbsp; Stamp: ${escapeHtml(welder.welder_stamp || '—')}</p>
      <p>X Denotes Welded That Month &nbsp;&nbsp; () Denotes Did Not Weld That Month</p>
      ${body}
      <p>Last change: ${escapeHtml(last ? `${last.changed_by_name || '—'}, ${formatContinuityWhen(last.changed_at)}` : '—')}</p>
      <h3>Entries</h3>
      <table>
        <thead><tr><th>Month</th><th>WPQ</th><th>Marked by</th><th>Date</th><th>Job</th></tr></thead>
        <tbody>${entries || '<tr><td colspan="5">None</td></tr>'}</tbody>
      </table>
      <p class="sign">Checked By: ______________________________ &nbsp; Date: ______________</p>
    </section>`
  })

  return `<!doctype html><html><head><meta charset="utf-8"><title>Welder Continuity Log</title>
    <style>
      body { font-family: Arial, sans-serif; color: #111; }
      .page { page-break-after: always; }
      h1 { font-size: 18px; margin: 0 0 8px; }
      h3 { font-size: 14px; margin: 14px 0 6px; }
      table { width: 100%; border-collapse: collapse; font-size: 11px; }
      th, td { border: 1px solid #333; padding: 3px 4px; vertical-align: top; }
      .sign { margin-top: 18px; }
    </style></head><body>${pages.join('') || '<p>No welders selected.</p>'}</body></html>`
}

export function printContinuityLog(html: string): void {
  const preview = openPreviewWindow()
  showHtmlPreview(html, preview)
}

export function buildContinuityHistoryHtml(input: {
  welderName: string
  year: number
  rows: ContinuityHistoryRow[]
  wpqLabel: (id: number) => string
}): string {
  const lines = input.rows
    .map(
      (row) => `<tr>
        <td>${escapeHtml(formatContinuityWhen(row.changed_at))}</td>
        <td>${escapeHtml(row.changed_by_name || '—')}</td>
        <td>${escapeHtml(continuityActionLabel(row.action))}</td>
        <td>${escapeHtml(input.wpqLabel(row.wpq_document_id))}</td>
        <td>${escapeHtml(row.month.slice(0, 7))}</td>
        <td>${escapeHtml(historyJobLabel(row) || '—')}</td>
        <td>${escapeHtml(row.reason || '—')}</td>
      </tr>`,
    )
    .join('')
  return `<!doctype html><html><head><meta charset="utf-8"><title>Continuity change history</title>
    <style>
      body { font-family: Arial, sans-serif; color: #111; }
      table { width: 100%; border-collapse: collapse; font-size: 12px; }
      th, td { border: 1px solid #333; padding: 4px; text-align: left; }
    </style></head><body>
    <h1>Continuity change history</h1>
    <p>${escapeHtml(input.welderName)} · ${input.year}</p>
    <table>
      <thead><tr><th>Date</th><th>Who</th><th>Action</th><th>WPQ</th><th>Month</th><th>Job</th><th>Reason</th></tr></thead>
      <tbody>${lines || '<tr><td colspan="7">None</td></tr>'}</tbody>
    </table>
    </body></html>`
}

export type TravelerWeldCatalog = {
  wps: WpsDoc[]
  wpqs: WpqDoc[]
  welders: WeldEmployee[]
  continuity: ContinuityRow[]
  error: string | null
}

export async function loadTravelerWeldCatalog(): Promise<TravelerWeldCatalog> {
  const [wps, wpqs, employees, continuity] = await Promise.all([
    loadWpsDocs(),
    loadWpqDocs(),
    loadWeldEmployees(),
    loadContinuity(),
  ])
  return {
    wps: wps.rows,
    wpqs: wpqs.rows,
    welders: employees.rows.filter((row) => row.is_welder && row.is_active),
    continuity: continuity.rows,
    error: wps.error || wpqs.error || employees.error || continuity.error,
  }
}

export function stepUsesWeldDropdowns(
  fields: { type?: string; optionSource?: string }[],
): boolean {
  return fields.some((field) => field.optionSource === 'wps' || field.optionSource === 'welder')
}

export function selectedWeldIds(
  fields: { id: string; optionSource?: string }[],
  valueOf: (fieldId: string) => string,
): { wpsId: number | null; welderId: string | null } {
  const wpsField = fields.find((field) => field.optionSource === 'wps')
  const welderField = fields.find((field) => field.optionSource === 'welder')
  const wpsRaw = wpsField ? valueOf(wpsField.id).trim() : ''
  const welderRaw = welderField ? valueOf(welderField.id).trim() : ''
  const wpsId = /^\d+$/.test(wpsRaw) ? Number(wpsRaw) : null
  return {
    wpsId,
    welderId: welderRaw && welderRaw.toUpperCase() !== 'N/A' ? welderRaw : null,
  }
}

export function travelerWelderBlockReason(input: {
  welderId: string | null
  wpsId: number | null
  catalog: TravelerWeldCatalog
}): string | null {
  if (!input.welderId) return null
  const welder = input.catalog.welders.find((row) => row.id === input.welderId)
  if (!welder) return 'That welder is not on the welder list.'
  const owned = input.catalog.wpqs.filter((row) => row.welder_employee_id === welder.id && !row.revoked_at)
  if (owned.length === 0) return `${welder.full_name} has no WPQ on file.`
  if (input.wpsId == null) return null
  const wps = input.catalog.wps.find((row) => row.id === input.wpsId)
  if (!wps) return 'The selected WPS was not found.'
  if (!welderHasCurrentWpqForWps(welder.id, wps, input.catalog.wpqs, input.catalog.continuity)) {
    return `${welder.full_name} does not have a current WPQ for ${wps.title}. A lapsed or unqualified welder cannot complete this step.`
  }
  return null
}

export function weldersQualifiedForWps(
  catalog: TravelerWeldCatalog,
  wpsId: number | null,
): WeldEmployee[] {
  if (wpsId == null) return catalog.welders
  const wps = catalog.wps.find((row) => row.id === wpsId)
  if (!wps) return catalog.welders
  return catalog.welders.filter((welder) =>
    welderHasCurrentWpqForWps(welder.id, wps, catalog.wpqs, catalog.continuity),
  )
}

export async function loadWpqDashboardAlerts(): Promise<{
  dueSoon: { welder: string; wpq: string; expiresOn: string }[]
  error: string | null
}> {
  const [employees, wpqs, continuity] = await Promise.all([
    loadWeldEmployees(),
    loadWpqDocs(),
    loadContinuity(),
  ])
  const error = employees.error || wpqs.error || continuity.error
  if (error) return { dueSoon: [], error }
  const names = new Map(employees.rows.map((row) => [row.id, row.full_name]))
  const dueSoon = wpqs.rows
    .map((wpq) => ({ wpq, info: wpqStatus(wpq, continuity.rows) }))
    .filter((row) => row.info.status === 'due_soon' || row.info.status === 'lapsed')
    .map((row) => ({
      welder: names.get(row.wpq.welder_employee_id ?? '') || 'Welder',
      wpq: row.wpq.wpq_number || row.wpq.title,
      expiresOn: row.info.expiresOn || 'no weld date',
    }))
  return { dueSoon, error: null }
}
