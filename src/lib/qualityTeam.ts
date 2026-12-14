import { TERMINAL_STATUSES, WAITING_STATUSES } from '../constants/statuses'
import { isClosedWorkOrder } from './jobDisplayStatus'
import { loadItpCardSummaries } from './itpCardSummaries'
import { normalizeEmployeeUsername } from './employeeAuth'
import { supabase } from './supabase'
import { extractLibraryPlanFromItpData } from './valveItpStorage'
import { VALVE_LIST_SELECT } from './valveSelect'
import { findLibraryItem } from '../constants/itpLibrary'
import {
  normalizeQualityTeamLevel,
  qualityTeamLevelLabel,
  type Employee,
  type QualityTeamLevel,
} from '../types/employees'
import {
  allScopeItems,
  getExec,
  getSel,
  isOpenItpFlag,
  normalizeItpLibraryPlan,
  type ItpLibraryAttachment,
  type ItpLibraryPlanPayload,
  type ItpQcReviewStatus,
  type ItpScopeItemChange,
  type ItpScopeSnapshotItem,
} from '../types/itpLibraryPlan'
import type { Valve } from '../types'

export function isQualityTeamMember(level: QualityTeamLevel | null | undefined): boolean {
  return Boolean(level && level !== 'none')
}

/** Flag ticket owners / ITP Accept & scope editors: Admin, Manager, or Supervisor. */
export function isQualityTeamFlagOwner(level: QualityTeamLevel | null | undefined): boolean {
  return level === 'admin' || level === 'manager' || level === 'supervisor'
}

/**
 * Resolve the signed-in user's Quality Team level from Employees.
 * Prefers auth_user_id, then username (covers roster rows not yet linked to Auth).
 */
export async function loadCurrentUserQualityTeamLevel(options: {
  userId: string | null | undefined
  username?: string | null
}): Promise<QualityTeamLevel> {
  const userId = options.userId?.trim()
  const username = normalizeEmployeeUsername(options.username ?? '')

  if (userId) {
    const { data } = await supabase
      .from('employees')
      .select('quality_team_level')
      .eq('auth_user_id', userId)
      .maybeSingle()
    const level = normalizeQualityTeamLevel(data?.quality_team_level)
    if (level !== 'none') return level
  }

  if (username) {
    const { data } = await supabase
      .from('employees')
      .select('quality_team_level,auth_user_id')
      .ilike('username', username)
      .maybeSingle()
    if (data) {
      return normalizeQualityTeamLevel(data.quality_team_level)
    }
  }

  return 'none'
}

export function canEditItpBuildScope(options: {
  readOnly: boolean
  isPersisted: boolean
  plan: ItpLibraryPlanPayload
  qualityTeamLevel: QualityTeamLevel | null | undefined
  /** Shop Admin app role — can edit scope after lock (same as QC Admin/Mgr/Sup). */
  isShopAdmin?: boolean
}): boolean {
  if (options.readOnly) return false
  if (!options.isPersisted) return true
  // Accepted ITPs must be Reopened before scope can be edited again.
  if (options.plan.qcReview.status === 'accepted') return false
  return isQualityTeamFlagOwner(options.qualityTeamLevel) || Boolean(options.isShopAdmin)
}

export function canReopenItp(options: {
  readOnly: boolean
  isPersisted: boolean
  plan: ItpLibraryPlanPayload
  qualityTeamLevel: QualityTeamLevel | null | undefined
  isShopAdmin?: boolean
}): boolean {
  if (options.readOnly || !options.isPersisted) return false
  if (options.plan.qcReview.status !== 'accepted') return false
  return isQualityTeamFlagOwner(options.qualityTeamLevel) || Boolean(options.isShopAdmin)
}

export function canAcceptItp(options: {
  readOnly: boolean
  isPersisted: boolean
  plan: ItpLibraryPlanPayload
  qualityTeamLevel: QualityTeamLevel | null | undefined
  /** Shop Admin app role — can Accept pending ITPs. */
  isShopAdmin?: boolean
}): boolean {
  if (options.readOnly || !options.isPersisted) return false
  if (!isQualityTeamFlagOwner(options.qualityTeamLevel) && !options.isShopAdmin) return false
  return options.plan.qcReview.status === 'pending_review'
}

/** Resolve QT level from the Employees roster already loaded in the app. */
export function resolveQualityTeamLevelFromEmployees(
  employees: Employee[],
  options: { userId?: string | null; username?: string | null },
): QualityTeamLevel {
  const userId = options.userId?.trim()
  const username = normalizeEmployeeUsername(options.username ?? '')
  if (userId) {
    const byAuth = employees.find((row) => row.auth_user_id === userId)
    if (byAuth) return normalizeQualityTeamLevel(byAuth.quality_team_level)
  }
  if (username) {
    const byUser = employees.find(
      (row) => normalizeEmployeeUsername(row.username) === username,
    )
    if (byUser) return normalizeQualityTeamLevel(byUser.quality_team_level)
  }
  return 'none'
}

export function qcReviewStatusLabel(status: ItpQcReviewStatus): string {
  if (status === 'pending_review') return 'Pending review'
  if (status === 'accepted') return 'Accepted'
  return 'Draft'
}

/** Stable fingerprint of Build Scope (not checklist exec) for change detection. */
export function itpScopeFingerprint(plan: ItpLibraryPlanPayload): string {
  const custom = plan.custom
    .map((c) => `${c.id}|${c.secId}|${c.name.trim()}`)
    .sort()
  const selKeys = Object.keys(plan.sel).sort()
  const sel = selKeys.map((id) => {
    const s = getSel(plan, id)
    return [
      id,
      s.included ? 1 : 0,
      s.holdPoint ? 1 : 0,
      s.beforeMeas ? 1 : 0,
      s.afterMeas ? 1 : 0,
      s.measVerify ? 1 : 0,
      s.requirePicture ? 1 : 0,
      s.minPhotos ?? 1,
      s.pictureLabel.trim(),
      s.blockNext ? 1 : 0,
      s.measFields.map((f) => `${f.id}:${f.label.trim()}`).join(';'),
      [...s.subReqs].map((x) => x.trim()).filter(Boolean).sort().join(';'),
    ].join('|')
  })
  return JSON.stringify({ custom, sel })
}

function scopeItemName(plan: ItpLibraryPlanPayload, id: string): string {
  const custom = plan.custom.find((row) => row.id === id)
  if (custom?.name.trim()) return custom.name.trim()
  const lib = findLibraryItem(id)
  if (lib?.item.name) return lib.item.name
  const fromScope = allScopeItems(plan).find((row) => row.id === id)
  return fromScope?.name ?? id
}

function formatChangedNames(names: string[], limit = 6): string {
  const unique = [...new Set(names.map((name) => name.trim()).filter(Boolean))]
  if (unique.length === 0) return ''
  if (unique.length <= limit) return unique.join('; ')
  return `${unique.slice(0, limit).join('; ')}; +${unique.length - limit} more`
}

/** Human-readable summary of Build Scope differences between two plans. */
export function diffItpScopeSummary(
  before: ItpLibraryPlanPayload,
  after: ItpLibraryPlanPayload,
): string | null {
  if (itpScopeFingerprint(before) === itpScopeFingerprint(after)) return null

  const beforeIds = new Set(allScopeItems(before).map((i) => i.id))
  const afterIds = new Set(allScopeItems(after).map((i) => i.id))
  const addedNames: string[] = []
  const removedNames: string[] = []
  for (const id of afterIds) if (!beforeIds.has(id)) addedNames.push(scopeItemName(after, id))
  for (const id of beforeIds) if (!afterIds.has(id)) removedNames.push(scopeItemName(before, id))

  const holdNames: string[] = []
  const measNames: string[] = []
  const subNames: string[] = []
  const ids = new Set([...beforeIds, ...afterIds])
  for (const id of ids) {
    const a = getSel(before, id)
    const b = getSel(after, id)
    const name = scopeItemName(after, id) || scopeItemName(before, id)
    if (a.holdPoint !== b.holdPoint) holdNames.push(name)
    if (a.beforeMeas !== b.beforeMeas || a.afterMeas !== b.afterMeas || a.measVerify !== b.measVerify) {
      measNames.push(name)
    }
    const aSubs = [...a.subReqs].map((x) => x.trim()).filter(Boolean).sort().join('\n')
    const bSubs = [...b.subReqs].map((x) => x.trim()).filter(Boolean).sort().join('\n')
    if (aSubs !== bSubs) subNames.push(name)
  }

  const beforeCustom = new Set(before.custom.map((c) => c.id))
  const afterCustom = new Set(after.custom.map((c) => c.id))
  const customNames: string[] = []
  for (const id of afterCustom) {
    if (!beforeCustom.has(id)) customNames.push(scopeItemName(after, id))
  }
  for (const id of beforeCustom) {
    if (!afterCustom.has(id)) customNames.push(scopeItemName(before, id))
  }
  for (const c of after.custom) {
    const prev = before.custom.find((x) => x.id === c.id)
    if (prev && prev.name.trim() !== c.name.trim()) {
      customNames.push(`${prev.name.trim()} → ${c.name.trim()}`)
    }
  }

  const parts: string[] = []
  if (addedNames.length) parts.push(`Added ${formatChangedNames(addedNames)}`)
  if (removedNames.length) parts.push(`Removed ${formatChangedNames(removedNames)}`)
  if (holdNames.length) parts.push(`Hold points: ${formatChangedNames(holdNames)}`)
  if (measNames.length) parts.push(`Measurements: ${formatChangedNames(measNames)}`)
  if (subNames.length) parts.push(`Sub-requirements: ${formatChangedNames(subNames)}`)
  if (customNames.length) parts.push(`Custom items: ${formatChangedNames(customNames)}`)
  if (parts.length === 0) parts.push('Updated Build Scope')
  return parts.join('. ')
}

export function snapshotItpScope(plan: ItpLibraryPlanPayload): ItpScopeSnapshotItem[] {
  return allScopeItems(plan).map((item) => {
    const sel = item.sel
    return {
      id: item.id,
      name: item.name,
      holdPoint: sel.holdPoint,
      beforeMeas: sel.beforeMeas,
      afterMeas: sel.afterMeas,
      measVerify: sel.measVerify,
      requirePicture: sel.requirePicture,
      minPhotos: sel.minPhotos ?? 1,
      maxPhotos: Math.max(1, sel.maxPhotos || 4),
      pictureLabel: sel.pictureLabel.trim(),
      subReqs: [...sel.subReqs].map((row) => row.trim()).filter(Boolean),
      notes: sel.notes.trim(),
      shopArea: sel.shopArea.trim(),
      sectionId: sel.sectionId.trim(),
      addToTraveler: sel.addToTraveler,
      blockNext: sel.blockNext,
    }
  })
}

function snapshotKey(item: ItpScopeSnapshotItem): string {
  return [
    item.holdPoint ? 1 : 0,
    item.beforeMeas ? 1 : 0,
    item.afterMeas ? 1 : 0,
    item.measVerify ? 1 : 0,
    item.requirePicture ? 1 : 0,
    item.minPhotos,
    item.maxPhotos,
    item.pictureLabel,
    item.subReqs.slice().sort().join(';'),
    item.notes,
    item.shopArea,
    item.sectionId,
    item.addToTraveler ? 1 : 0,
    item.blockNext ? 1 : 0,
  ].join('|')
}

function changeDetails(before: ItpScopeSnapshotItem, after: ItpScopeSnapshotItem): string[] {
  const details: string[] = []
  if (before.holdPoint !== after.holdPoint) {
    details.push(after.holdPoint ? 'Hold point added' : 'Hold point removed')
  }
  if (
    before.beforeMeas !== after.beforeMeas ||
    before.afterMeas !== after.afterMeas ||
    before.measVerify !== after.measVerify
  ) {
    details.push('Measurements updated')
  }
  if (
    before.requirePicture !== after.requirePicture ||
    before.minPhotos !== after.minPhotos ||
    before.maxPhotos !== after.maxPhotos
  ) {
    details.push('Photo requirement updated')
  }
  if (before.pictureLabel !== after.pictureLabel) details.push('Photo label updated')
  if (before.subReqs.slice().sort().join('\n') !== after.subReqs.slice().sort().join('\n')) {
    details.push('Sub-requirements updated')
  }
  if (before.notes !== after.notes) details.push('Item notes updated')
  if (before.shopArea !== after.shopArea) details.push('Station updated')
  if (before.sectionId !== after.sectionId) details.push('Section moved')
  if (before.addToTraveler !== after.addToTraveler) {
    details.push(after.addToTraveler ? 'Added to traveler' : 'Removed from traveler')
  }
  if (before.blockNext !== after.blockNext) {
    details.push(after.blockNext ? 'Now blocks next step' : 'No longer blocks next step')
  }
  if (details.length === 0 && snapshotKey(before) !== snapshotKey(after)) details.push('Updated')
  return details
}

export function diffItpScopeChanges(
  before: ItpScopeSnapshotItem[],
  afterPlan: ItpLibraryPlanPayload,
): ItpScopeItemChange[] {
  const beforeById = new Map(before.map((row) => [row.id, row]))
  const afterItems = snapshotItpScope(afterPlan)
  const afterById = new Map(afterItems.map((row) => [row.id, row]))
  const changes: ItpScopeItemChange[] = []

  for (const item of afterItems) {
    const prev = beforeById.get(item.id)
    if (!prev) {
      changes.push({ id: item.id, name: item.name, kind: 'added', details: ['Added to scope'] })
      continue
    }
    if (snapshotKey(prev) !== snapshotKey(item)) {
      changes.push({
        id: item.id,
        name: item.name,
        kind: 'modified',
        details: changeDetails(prev, item),
      })
    }
  }
  for (const prev of before) {
    if (afterById.has(prev.id)) continue
    changes.push({ id: prev.id, name: prev.name, kind: 'removed', details: ['Removed from scope'] })
  }
  return changes
}

/** Live pending edits vs last accept, or the frozen last-revision diff on an accepted ITP. */
export function itpScopeChangesForPlan(plan: ItpLibraryPlanPayload): ItpScopeItemChange[] {
  const qc = plan.qcReview
  if (qc.status === 'accepted') return qc.lastRevisionChanges ?? []
  if (qc.acceptedScope && qc.acceptedScope.length > 0) return diffItpScopeChanges(qc.acceptedScope, plan)
  return []
}

export function itpScopeChangeById(changes: ItpScopeItemChange[]): Map<string, ItpScopeItemChange> {
  return new Map(changes.map((row) => [row.id, row]))
}

function mapEmployeeRow(row: Record<string, unknown>): Employee {
  return {
    id: String(row.id),
    employee_no: String(row.employee_no ?? ''),
    first_name: String(row.first_name ?? ''),
    last_name: String(row.last_name ?? ''),
    full_name: String(row.full_name ?? ''),
    username: String(row.username ?? ''),
    initials: String(row.initials ?? ''),
    company: String(row.company ?? ''),
    is_active: Boolean(row.is_active),
    is_tester: Boolean(row.is_tester),
    is_salesman: Boolean(row.is_salesman),
    quality_team_level: normalizeQualityTeamLevel(row.quality_team_level),
    auth_user_id: row.auth_user_id == null ? null : String(row.auth_user_id),
    is_welder: Boolean(row.is_welder),
    welder_stamp: String(row.welder_stamp ?? ''),
  }
}

/** Prefer this when Employees page data is already loaded — same source of truth. */
export function qualityTeamMembersFromEmployees(employees: Employee[]): Employee[] {
  return employees
    .filter((row) => row.is_active && isQualityTeamMember(row.quality_team_level))
    .slice()
    .sort((a, b) => {
      const byLast = a.last_name.localeCompare(b.last_name)
      if (byLast !== 0) return byLast
      return a.first_name.localeCompare(b.first_name)
    })
}

/** People eligible to own a flagged QA/QC ticket. */
export function qualityTeamFlagOwnersFromEmployees(employees: Employee[]): Employee[] {
  return qualityTeamMembersFromEmployees(employees).filter((row) =>
    isQualityTeamFlagOwner(row.quality_team_level),
  )
}

export async function loadQualityTeamMembers(): Promise<{
  members: Employee[]
  error: string | null
}> {
  // Load the full roster (same as Employees page), then filter client-side.
  // Server-side .neq('quality_team_level','none') was returning an empty list for some sessions.
  const fullSelect =
    'id,employee_no,first_name,last_name,full_name,username,initials,company,is_active,is_tester,quality_team_level,auth_user_id'
  const withoutTester =
    'id,employee_no,first_name,last_name,full_name,username,initials,company,is_active,quality_team_level,auth_user_id'
  const baseSelect =
    'id,employee_no,first_name,last_name,full_name,username,initials,company,is_active,auth_user_id'

  let rows: Record<string, unknown>[] | null = null
  let errorMessage: string | null = null

  const full = await supabase
    .from('employees')
    .select(fullSelect)
    .order('last_name', { ascending: true })
    .order('first_name', { ascending: true })

  if (!full.error) {
    rows = (full.data as Record<string, unknown>[] | null) ?? []
  } else if (/quality_team_level/i.test(full.error.message)) {
    return {
      members: [],
      error: 'Run migration-employee-quality-team.sql in Supabase to enable Quality Team',
    }
  } else if (/is_tester/i.test(full.error.message)) {
    const next = await supabase
      .from('employees')
      .select(withoutTester)
      .order('last_name', { ascending: true })
      .order('first_name', { ascending: true })
    if (!next.error) {
      rows = (next.data as Record<string, unknown>[] | null) ?? []
    } else if (/quality_team_level/i.test(next.error.message)) {
      return {
        members: [],
        error: 'Run migration-employee-quality-team.sql in Supabase to enable Quality Team',
      }
    } else if (/is_tester/i.test(next.error.message)) {
      const base = await supabase
        .from('employees')
        .select(baseSelect)
        .order('last_name', { ascending: true })
        .order('first_name', { ascending: true })
      if (base.error) {
        errorMessage = base.error.message
      } else {
        rows = (base.data as Record<string, unknown>[] | null) ?? []
      }
    } else {
      errorMessage = next.error.message
    }
  } else {
    errorMessage = full.error.message
  }

  if (errorMessage) {
    return { members: [], error: errorMessage }
  }

  const employees = (rows ?? []).map(mapEmployeeRow)
  return { members: qualityTeamMembersFromEmployees(employees), error: null }
}

export type QualityTeamItpRow = {
  valveRowId: number
  valveId: string
  customer: string | null
  cell: string | null
  jobType: string | null
  status: ItpQcReviewStatus
  statusLabel: string
  itemCount: number
  revisionCount: number
  generatedAt: string | null
  generatedByName: string | null
  acceptedAt: string | null
  acceptedByName: string | null
  acceptedByLevelLabel: string | null
  updatedAt: string | null
  valve: Valve
  plan: ItpLibraryPlanPayload
}

function planHasOpenFlags(plan: ItpLibraryPlanPayload): boolean {
  return Object.values(plan.exec ?? {}).some((ex) => isOpenItpFlag(ex))
}

async function fetchAllValveItpRows(): Promise<{
  rows: Array<{ valve_row_id: unknown; itp_data: unknown; updated_at: unknown }>
  error: string | null
}> {
  const pageSize = 1000
  const rows: Array<{ valve_row_id: unknown; itp_data: unknown; updated_at: unknown }> = []
  for (let from = 0; ; from += pageSize) {
    const to = from + pageSize - 1
    const { data, error } = await supabase
      .from('valve_itp')
      .select('valve_row_id,itp_data,updated_at')
      .order('updated_at', { ascending: false })
      .range(from, to)
    if (error) return { rows: [], error: error.message }
    const batch = (data as typeof rows | null) ?? []
    rows.push(...batch)
    if (batch.length < pageSize) break
  }
  return { rows, error: null }
}

async function fetchValvesByIds(valveIds: number[]): Promise<{ valves: Valve[]; error: string | null }> {
  const valves: Valve[] = []
  const chunkSize = 150
  for (let i = 0; i < valveIds.length; i += chunkSize) {
    const chunk = valveIds.slice(i, i + chunkSize)
    const { data, error } = await supabase.from('valves').select(VALVE_LIST_SELECT).in('id', chunk)
    if (error) return { valves: [], error: error.message }
    valves.push(...(((data as Valve[] | null) ?? []) as Valve[]))
  }
  return { valves, error: null }
}

export async function loadActiveQualityTeamItps(): Promise<{
  rows: QualityTeamItpRow[]
  error: string | null
}> {
  const { rows: itpRows, error: itpError } = await fetchAllValveItpRows()
  if (itpError) return { rows: [], error: itpError }

  const withPlans: Array<{
    valveRowId: number
    updatedAt: string | null
    plan: ItpLibraryPlanPayload
  }> = []

  for (const row of itpRows) {
    const valveRowId = Number(row.valve_row_id)
    if (!Number.isFinite(valveRowId)) continue
    const libraryPlan = extractLibraryPlanFromItpData(row.itp_data)
    if (!libraryPlan) continue
    // Normalize needs a valve; use a stub then replace snapshot after valve load.
    const stubValve = { id: valveRowId, valve_id: String(valveRowId) } as Valve
    const plan = normalizeItpLibraryPlan(libraryPlan, stubValve)
    withPlans.push({
      valveRowId,
      updatedAt: row.updated_at ? String(row.updated_at) : null,
      plan,
    })
  }

  if (withPlans.length === 0) return { rows: [], error: null }

  const valveIds = [...new Set(withPlans.map((row) => row.valveRowId))]
  const { valves, error: valveError } = await fetchValvesByIds(valveIds)
  if (valveError) return { rows: [], error: valveError }

  const valveById = new Map<number, Valve>()
  for (const valve of valves) {
    valveById.set(valve.id, valve)
  }

  const rows: QualityTeamItpRow[] = []
  for (const item of withPlans) {
    const valve = valveById.get(item.valveRowId)
    if (!valve) continue
    const plan = normalizeItpLibraryPlan(item.plan, valve)
    // Keep closed jobs that still have open QA flags so tickets remain visible.
    if (isClosedWorkOrder(valve) && !planHasOpenFlags(plan)) continue
    const level = normalizeQualityTeamLevel(plan.qcReview.acceptedByLevel)
    rows.push({
      valveRowId: valve.id,
      valveId: valve.valve_id,
      customer: valve.customer ?? null,
      cell: valve.cell ?? null,
      jobType: valve.job_type ?? null,
      status: plan.qcReview.status,
      statusLabel: qcReviewStatusLabel(plan.qcReview.status),
      itemCount: allScopeItems(plan).length,
      revisionCount: (plan.qcReview.changeLog ?? []).filter((e) => e.summary !== 'Accepted').length,
      generatedAt: plan.qcReview.generatedAt,
      generatedByName: plan.qcReview.generatedByName?.trim() || null,
      acceptedAt: plan.qcReview.acceptedAt,
      acceptedByName: plan.qcReview.acceptedByName,
      acceptedByLevelLabel:
        plan.qcReview.acceptedByLevel && level !== 'none' ? qualityTeamLevelLabel(level) : null,
      updatedAt: item.updatedAt ?? plan.updatedAt,
      valve,
      plan,
    })
  }

  rows.sort((a, b) => {
    const aPending = a.status === 'pending_review' ? 0 : a.status === 'draft' ? 1 : 2
    const bPending = b.status === 'pending_review' ? 0 : b.status === 'draft' ? 1 : 2
    if (aPending !== bPending) return aPending - bPending
    return String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? ''))
  })

  return { rows, error: null }
}

export type QualityTeamFlaggedItem = {
  key: string
  valveRowId: number
  valveId: string
  customer: string | null
  cell: string | null
  itemId: string
  itemName: string
  flagReason: string
  flagPhotos: ItpLibraryAttachment[]
  flaggedAt: string | null
  flaggedByUserId: string | null
  flaggedByName: string | null
  flagOwnerEmployeeId: string | null
  flagOwnerUserId: string | null
  flagOwnerName: string | null
  flagResolution: string
  flagResolvedAt: string | null
  flagResolvedByName: string | null
  isResolved: boolean
  valve: Valve
  plan: ItpLibraryPlanPayload
}

export function collectFlaggedItemsFromItps(rows: QualityTeamItpRow[]): QualityTeamFlaggedItem[] {
  const out: QualityTeamFlaggedItem[] = []
  for (const row of rows) {
    const scopeById = new Map(allScopeItems(row.plan).map((item) => [item.id, item]))
    const itemIds = new Set<string>([...scopeById.keys(), ...Object.keys(row.plan.exec ?? {})])
    for (const itemId of itemIds) {
      const ex = getExec(row.plan, itemId)
      if (!ex.flagged) continue
      const scopeItem = scopeById.get(itemId)
      const custom = row.plan.custom.find((c) => c.id === itemId)
      const found = findLibraryItem(itemId)
      const itemName =
        scopeItem?.name?.trim() ||
        custom?.name?.trim() ||
        found?.item.name?.trim() ||
        itemId
      const resolution = ex.flagResolution?.trim() ?? ''
      out.push({
        key: `${row.valveRowId}:${itemId}`,
        valveRowId: row.valveRowId,
        valveId: row.valveId,
        customer: row.customer,
        cell: row.cell,
        itemId,
        itemName,
        flagReason: ex.flagReason?.trim() || '—',
        flagPhotos: ex.flagPhotos ?? [],
        flaggedAt: ex.flaggedAt,
        flaggedByUserId: ex.flaggedByUserId,
        flaggedByName: ex.flaggedByName,
        flagOwnerEmployeeId: ex.flagOwnerEmployeeId,
        flagOwnerUserId: ex.flagOwnerUserId,
        flagOwnerName: ex.flagOwnerName,
        flagResolution: resolution,
        flagResolvedAt: ex.flagResolvedAt,
        flagResolvedByName: ex.flagResolvedByName,
        isResolved: Boolean(resolution),
        valve: row.valve,
        plan: row.plan,
      })
    }
  }

  out.sort((a, b) => {
    if (a.isResolved !== b.isResolved) return a.isResolved ? 1 : -1
    return String(b.flaggedAt ?? '').localeCompare(String(a.flaggedAt ?? ''))
  })
  return out
}

export type WarehouseRtsUnsignedItpRow = {
  valveRowId: number
  valveId: string
  customer: string | null
  cell: string | null
  jobType: string | null
  dateClosed: string | null
  hasItp: boolean
  qcStatus: ItpQcReviewStatus | 'none'
  qcStatusLabel: string
  checklistDone: number
  checklistTotal: number
  checklistPct: number
}

/** How far back to look for Warehouse RTS jobs missing ITP Accept. */
export type WarehouseRtsUnsignedLookback = '90d' | '365d' | 'ytd' | 'all'

export const WAREHOUSE_RTS_UNSIGNED_LOOKBACK_OPTIONS: {
  value: WarehouseRtsUnsignedLookback
  label: string
}[] = [
  { value: '90d', label: 'Last 90 days' },
  { value: '365d', label: 'Last 12 months' },
  { value: 'ytd', label: 'This year' },
  { value: 'all', label: 'All dates (includes older)' },
]

export const DEFAULT_WAREHOUSE_RTS_UNSIGNED_LOOKBACK: WarehouseRtsUnsignedLookback = '365d'

function isoDateDaysAgo(days: number, now = new Date()) {
  const d = new Date(now)
  d.setHours(0, 0, 0, 0)
  d.setDate(d.getDate() - days)
  return d.toISOString().slice(0, 10)
}

function lookbackCutoffIso(lookback: WarehouseRtsUnsignedLookback, now = new Date()): string | null {
  if (lookback === 'all') return null
  if (lookback === '90d') return isoDateDaysAgo(90, now)
  if (lookback === '365d') return isoDateDaysAgo(365, now)
  return `${now.getFullYear()}-01-01`
}

function matchesWarehouseRtsLookback(
  dateClosed: string | null | undefined,
  lookback: WarehouseRtsUnsignedLookback,
  now = new Date(),
): boolean {
  const cutoff = lookbackCutoffIso(lookback, now)
  if (!cutoff) return true
  const closed = String(dateClosed ?? '').trim()
  // Legacy RTS rows often have no close date — hide them unless "All dates".
  if (!closed) return false
  return closed >= cutoff
}

async function fetchWarehouseRtsValves(): Promise<{ valves: Valve[]; error: string | null }> {
  const pageSize = 1000
  const valves: Valve[] = []
  for (let from = 0; ; from += pageSize) {
    const to = from + pageSize - 1
    const { data, error } = await supabase
      .from('valves')
      .select(VALVE_LIST_SELECT)
      .eq('status', 'Warehouse RTS')
      .order('date_closed', { ascending: false, nullsFirst: false })
      .order('id', { ascending: false })
      .range(from, to)
    if (error) return { valves: [], error: error.message }
    const batch = (data as Valve[] | null) ?? []
    valves.push(...batch)
    if (batch.length < pageSize) break
  }
  return { valves, error: null }
}

/**
 * Warehouse RTS jobs in the selected date range whose ITP is not Quality Team–accepted
 * (no ITP, draft, or pending review). Optionally include accepted ITPs too.
 * Defaults to the last 12 months so old/legacy RTS backlog does not flood the list.
 */
export async function loadWarehouseRtsUnsignedItps(options?: {
  lookback?: WarehouseRtsUnsignedLookback
  includeAccepted?: boolean
}): Promise<{
  rows: WarehouseRtsUnsignedItpRow[]
  error: string | null
}> {
  const lookback = options?.lookback ?? DEFAULT_WAREHOUSE_RTS_UNSIGNED_LOOKBACK
  const includeAccepted = Boolean(options?.includeAccepted)
  const { valves, error } = await fetchWarehouseRtsValves()
  if (error) return { rows: [], error }

  const recentValves = valves.filter((valve) => matchesWarehouseRtsLookback(valve.date_closed, lookback))
  if (recentValves.length === 0) return { rows: [], error: null }

  const summaries = await loadItpCardSummaries(recentValves.map((valve) => valve.id))
  const rows: WarehouseRtsUnsignedItpRow[] = []

  for (const valve of recentValves) {
    const summary = summaries[valve.id]
    const qcStatus: ItpQcReviewStatus | 'none' = summary ? summary.qcStatus : 'none'
    if (qcStatus === 'accepted' && !includeAccepted) continue

    rows.push({
      valveRowId: valve.id,
      valveId: valve.valve_id,
      customer: valve.customer ?? null,
      cell: valve.cell ?? null,
      jobType: valve.job_type ?? null,
      dateClosed: valve.date_closed ?? null,
      hasItp: Boolean(summary),
      qcStatus,
      qcStatusLabel: qcStatus === 'none' ? 'No ITP' : qcReviewStatusLabel(qcStatus),
      checklistDone: summary?.done ?? 0,
      checklistTotal: summary?.total ?? 0,
      checklistPct: summary?.pct ?? 0,
    })
  }

  rows.sort((a, b) => {
    const rank = (status: WarehouseRtsUnsignedItpRow['qcStatus']) => {
      if (status === 'pending_review') return 0
      if (status === 'draft') return 1
      if (status === 'none') return 2
      return 3 // accepted last when included
    }
    const byStatus = rank(a.qcStatus) - rank(b.qcStatus)
    if (byStatus !== 0) return byStatus
    return String(b.dateClosed ?? '').localeCompare(String(a.dateClosed ?? '')) || a.valveId.localeCompare(b.valveId)
  })

  return { rows, error: null }
}

/** VSI waiting/hold statuses (JS waiting set is imported from statuses.ts). */
const VSI_WAITING_OR_HOLD = new Set(['Staging Area', 'Hold', 'Quarantine'])
const READY_TO_SHIP_STATUSES = new Set(['Warehouse RTS', 'Shipping'])

function isCompletedOrClosedValve(valve: Valve): boolean {
  if (valve.order_type === 'Completed') return true
  const status = String(valve.status ?? '').trim()
  if (!status) return false
  // Keep Warehouse RTS / Shipping on the missing-ITP list; only drop truly finished work.
  if (READY_TO_SHIP_STATUSES.has(status)) return false
  if (TERMINAL_STATUSES.has(status)) return true
  if (status === 'Junked' || status === 'Replaced') return true
  if (/^completed$/i.test(status)) return true
  return false
}

/**
 * In-process shop work that is actively moving (not waiting, not on hold, not completed).
 * Warehouse RTS / Shipping stay eligible so missing ITPs remain visible at ready-to-ship.
 */
export function isInProcessActiveNotWaitingValve(valve: Valve): boolean {
  if (valve.order_type !== 'In-Process Order') return false
  if (isCompletedOrClosedValve(valve)) return false
  if (WAITING_STATUSES.has(valve.status)) return false
  if (VSI_WAITING_OR_HOLD.has(valve.status)) return false
  return true
}

export type InProcessMissingItpRow = {
  valveRowId: number
  valveId: string
  customer: string | null
  cell: string | null
  jobType: string | null
  status: string
}

async function fetchInProcessOrderValves(): Promise<{ valves: Valve[]; error: string | null }> {
  const pageSize = 1000
  const valves: Valve[] = []
  for (let from = 0; ; from += pageSize) {
    const to = from + pageSize - 1
    const { data, error } = await supabase
      .from('valves')
      .select(VALVE_LIST_SELECT)
      .eq('order_type', 'In-Process Order')
      .not('status', 'in', '(Completed,Junked,Replaced)')
      .order('valve_id', { ascending: true })
      .range(from, to)
    if (error) return { valves: [], error: error.message }
    const batch = (data as Valve[] | null) ?? []
    valves.push(...batch)
    if (batch.length < pageSize) break
  }
  return { valves, error: null }
}

/**
 * Active in-process valves (not waiting / not on hold / not RTS) that have no ITP plan yet.
 */
export async function loadInProcessMissingItps(): Promise<{
  rows: InProcessMissingItpRow[]
  error: string | null
}> {
  const { valves, error } = await fetchInProcessOrderValves()
  if (error) return { rows: [], error }

  const candidates = valves.filter(isInProcessActiveNotWaitingValve)
  if (candidates.length === 0) return { rows: [], error: null }

  const summaries = await loadItpCardSummaries(candidates.map((valve) => valve.id))
  const rows: InProcessMissingItpRow[] = []

  for (const valve of candidates) {
    if (summaries[valve.id]) continue
    rows.push({
      valveRowId: valve.id,
      valveId: valve.valve_id,
      customer: valve.customer ?? null,
      cell: valve.cell ?? null,
      jobType: valve.job_type ?? null,
      status: valve.status ?? '',
    })
  }

  rows.sort((a, b) => a.valveId.localeCompare(b.valveId, undefined, { numeric: true }))
  return { rows, error: null }
}
