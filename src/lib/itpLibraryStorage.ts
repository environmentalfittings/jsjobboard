import {
  buildItpDataForSave,
  extractLibraryPlanFromItpData,
  extractProcessPlanFromItpData,
  hasItpInspectionData,
  hasLegacyProcessPlan,
} from './valveItpStorage'
import { notifyQualityTeamItpReviewRequested } from './messages'
import { supabase } from './supabase'
import { applyLibraryTemplateAsync } from './itpLibraryTemplates'
import { fillEmptyShopAreasFromCatalog, loadItpMasterCatalog } from './itpMasterCatalog'
import {
  createEmptyItpLibraryPlan,
  emptyQcReview,
  normalizeItpLibraryPlan,
  valveToLibrarySnapshot,
  type ItpLibraryPlanPayload,
} from '../types/itpLibraryPlan'
import type { Valve } from '../types'

function tryParseJson(raw: string): unknown {
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

export async function loadItpLibraryPlan(valve: Valve): Promise<{
  plan: ItpLibraryPlanPayload
  isNew: boolean
  appliedTemplateName: string | null
  appliedTemplateSource: 'saved' | 'builtin' | null
  hasLegacyInspection: boolean
  hasLegacyProcessPlan: boolean
  rowUpdatedAt: string | null
}> {
  const { data, error } = await supabase
    .from('valve_itp')
    .select('content,itp_data,updated_at')
    .eq('valve_row_id', valve.id)
    .maybeSingle()

  if (error) throw error

  const fromJsonb = data?.itp_data
  const storedPlan = extractLibraryPlanFromItpData(fromJsonb)
  if (storedPlan) {
    return {
      plan: normalizeItpLibraryPlan({ ...storedPlan, valveSnapshot: valveToLibrarySnapshot(valve) }, valve),
      isNew: false,
      appliedTemplateName: storedPlan.scopeTemplateName ?? null,
      appliedTemplateSource: storedPlan.scopeTemplateName ? 'saved' : null,
      hasLegacyInspection: hasItpInspectionData(fromJsonb, data?.content),
      hasLegacyProcessPlan: hasLegacyProcessPlan(fromJsonb),
      rowUpdatedAt: data?.updated_at ? String(data.updated_at) : null,
    }
  }

  const rawContent = String(data?.content ?? '').trim()
  const fromContent = rawContent ? tryParseJson(rawContent) : null
  const storedFromContent = extractLibraryPlanFromItpData(fromContent)
  if (storedFromContent) {
    return {
      plan: normalizeItpLibraryPlan(
        { ...storedFromContent, valveSnapshot: valveToLibrarySnapshot(valve) },
        valve,
      ),
      isNew: false,
      appliedTemplateName: storedFromContent.scopeTemplateName ?? null,
      appliedTemplateSource: storedFromContent.scopeTemplateName ? 'saved' : null,
      hasLegacyInspection: hasItpInspectionData(fromJsonb ?? fromContent, rawContent),
      hasLegacyProcessPlan: hasLegacyProcessPlan(fromJsonb ?? fromContent),
      rowUpdatedAt: data?.updated_at ? String(data.updated_at) : null,
    }
  }

  const empty = createEmptyItpLibraryPlan(valve)
  const applied = await applyLibraryTemplateAsync(empty, { replaceIncludes: true })
  const catalog = await loadItpMasterCatalog().catch(() => null)
  const filled = catalog
    ? fillEmptyShopAreasFromCatalog(applied.plan, catalog.items)
    : applied.plan
  const plan = {
    ...filled,
    scopeTemplateName: applied.templateName,
  }
  return {
    plan,
    isNew: true,
    appliedTemplateName: applied.templateName,
    appliedTemplateSource: applied.templateSource,
    hasLegacyInspection: hasItpInspectionData(fromJsonb, rawContent),
    hasLegacyProcessPlan: Boolean(extractProcessPlanFromItpData(fromJsonb) || extractProcessPlanFromItpData(fromContent)),
    rowUpdatedAt: data?.updated_at ? String(data.updated_at) : null,
  }
}

const TOP_LEVEL_PLAN_KEYS = [
  'jobType',
  'valveType',
  'custom',
  'attachments',
  'qcReview',
  'inspector',
  'inspDate',
  'qcMgr',
  'qcDate',
  'notes',
  'scopeTemplateName',
  'valveSnapshot',
] as const

export type ItpLibraryPlanChangeSet = {
  itemIds: string[]
  includeSel?: boolean
  includeExec?: boolean
  topLevel?: boolean
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
}

/** Item ids whose sel or exec differs between two copies of a plan. */
export function itpLibraryPlanChangedItemIds(
  before: ItpLibraryPlanPayload,
  after: ItpLibraryPlanPayload,
  options?: { execOnly?: boolean },
): string[] {
  const ids = new Set<string>([
    ...Object.keys(before.sel ?? {}),
    ...Object.keys(after.sel ?? {}),
    ...Object.keys(before.exec ?? {}),
    ...Object.keys(after.exec ?? {}),
  ])
  const changed: string[] = []
  for (const id of ids) {
    const execChanged = !sameJson(before.exec?.[id], after.exec?.[id])
    const selChanged = !options?.execOnly && !sameJson(before.sel?.[id], after.sel?.[id])
    if (execChanged || selChanged) changed.push(id)
  }
  return changed
}

export function itpLibraryPlanTopLevelChanged(
  before: ItpLibraryPlanPayload,
  after: ItpLibraryPlanPayload,
): boolean {
  return TOP_LEVEL_PLAN_KEYS.some((key) => !sameJson(before[key], after[key]))
}

export function diffItpLibraryPlanChanges(
  before: ItpLibraryPlanPayload,
  after: ItpLibraryPlanPayload,
  options?: { execOnly?: boolean },
): ItpLibraryPlanChangeSet {
  return {
    itemIds: itpLibraryPlanChangedItemIds(before, after, options),
    includeSel: !options?.execOnly,
    includeExec: true,
    topLevel: options?.execOnly ? false : itpLibraryPlanTopLevelChanged(before, after),
  }
}

/**
 * Apply only the listed item sel/exec (and optional top-level fields) from `incoming`
 * onto a fresh copy of the saved plan. Same item keeps the incoming (later) values.
 */
export function mergeItpLibraryPlanChanges(
  fresh: ItpLibraryPlanPayload,
  incoming: ItpLibraryPlanPayload,
  change: ItpLibraryPlanChangeSet,
): ItpLibraryPlanPayload {
  const includeSel = change.includeSel !== false
  const includeExec = change.includeExec !== false
  const sel = { ...fresh.sel }
  const exec = { ...fresh.exec }
  for (const id of change.itemIds) {
    if (includeSel && incoming.sel[id]) sel[id] = incoming.sel[id]
    if (includeExec && incoming.exec[id]) exec[id] = incoming.exec[id]
  }
  const next: ItpLibraryPlanPayload = {
    ...fresh,
    sel,
    exec,
  }
  if (change.topLevel) {
    next.jobType = incoming.jobType
    next.valveType = incoming.valveType
    next.custom = incoming.custom
    next.attachments = incoming.attachments
    next.qcReview = incoming.qcReview
    next.inspector = incoming.inspector
    next.inspDate = incoming.inspDate
    next.qcMgr = incoming.qcMgr
    next.qcDate = incoming.qcDate
    next.notes = incoming.notes
    next.scopeTemplateName = incoming.scopeTemplateName
    next.valveSnapshot = incoming.valveSnapshot
  }
  return next
}

type ValveItpRow = {
  itp_data: unknown
  updated_at: string | null
}

async function readValveItpRow(valveRowId: number): Promise<ValveItpRow | null> {
  const { data, error } = await supabase
    .from('valve_itp')
    .select('itp_data,updated_at')
    .eq('valve_row_id', valveRowId)
    .maybeSingle()
  if (error) throw error
  if (!data) return null
  return {
    itp_data: data.itp_data,
    updated_at: data.updated_at ? String(data.updated_at) : null,
  }
}

async function writeValveItpPlan(params: {
  valve: Valve
  payload: ItpLibraryPlanPayload
  existingItpData: unknown
  expectedUpdatedAt: string | null
  hadRow: boolean
}): Promise<{ ok: true; updatedAt: string | null; itpData: unknown } | { ok: false }> {
  const included = Object.values(params.payload.sel).filter((s) => s.included).length
  const itp_data = buildItpDataForSave({
    existing: params.existingItpData,
    libraryPlan: params.payload,
  })
  const content =
    params.payload.notes.trim() ||
    `ITP library plan for ${params.valve.valve_id} (${included} items)`

  if (!params.hadRow) {
    const { data, error } = await supabase
      .from('valve_itp')
      .insert({
        valve_row_id: params.valve.id,
        content,
        itp_data,
      })
      .select('updated_at')
      .maybeSingle()
    if (error) {
      if (/duplicate|unique/i.test(error.message)) return { ok: false }
      throw error
    }
    return { ok: true, updatedAt: data?.updated_at ? String(data.updated_at) : null, itpData: itp_data }
  }

  let query = supabase
    .from('valve_itp')
    .update({ content, itp_data })
    .eq('valve_row_id', params.valve.id)
  if (params.expectedUpdatedAt) {
    query = query.eq('updated_at', params.expectedUpdatedAt)
  }
  const { data, error } = await query.select('updated_at')
  if (error) throw error
  if (!data?.length) return { ok: false }
  return {
    ok: true,
    updatedAt: data[0]?.updated_at ? String(data[0].updated_at) : null,
    itpData: itp_data,
  }
}

function applyQcReviewOnSave(
  payload: ItpLibraryPlanPayload,
  plan: ItpLibraryPlanPayload,
  hadLibraryPlan: boolean,
  now: string,
  notifyQc?: { senderUserId: string; senderName: string },
): { payload: ItpLibraryPlanPayload; generatedForReview: boolean } {
  const qcReview = { ...(payload.qcReview ?? emptyQcReview()) }
  let generatedForReview = false

  if (!hadLibraryPlan || (!qcReview.generatedAt && qcReview.status === 'draft')) {
    qcReview.status = 'pending_review'
    qcReview.generatedAt = qcReview.generatedAt ?? now
    if (!qcReview.generatedByName && notifyQc) {
      qcReview.generatedByUserId = notifyQc.senderUserId
      qcReview.generatedByName = notifyQc.senderName.trim() || 'Shop'
    }
    generatedForReview = !hadLibraryPlan || !plan.qcReview?.notifiedAt
  } else if (qcReview.generatedAt && !qcReview.generatedByName && notifyQc?.senderName) {
    qcReview.generatedByUserId = notifyQc.senderUserId
    qcReview.generatedByName = notifyQc.senderName.trim() || 'Shop'
  }

  return { payload: { ...payload, qcReview }, generatedForReview }
}

async function notifyQcAfterSave(params: {
  valve: Valve
  payload: ItpLibraryPlanPayload
  itpData: unknown
  content: string
  expectedUpdatedAt: string | null
  now: string
  notifyQc?: { senderUserId: string; senderName: string }
}): Promise<{ payload: ItpLibraryPlanPayload; notified: number; updatedAt: string | null }> {
  const shouldNotifyReview =
    Boolean(params.notifyQc?.senderUserId) &&
    params.payload.qcReview.status === 'pending_review' &&
    !params.payload.qcReview.notifiedAt

  if (!shouldNotifyReview || !params.notifyQc) {
    return { payload: params.payload, notified: 0, updatedAt: params.expectedUpdatedAt }
  }

  const result = await notifyQualityTeamItpReviewRequested({
    valveRowId: params.valve.id,
    valveId: params.valve.valve_id,
    customer: params.valve.customer,
    senderUserId: params.notifyQc.senderUserId,
    senderName: params.notifyQc.senderName,
  })
  if (result.error) {
    console.warn(result.error)
    return { payload: params.payload, notified: result.notified, updatedAt: params.expectedUpdatedAt }
  }
  if (result.notified <= 0) {
    return { payload: params.payload, notified: 0, updatedAt: params.expectedUpdatedAt }
  }

  const withNotify = {
    ...params.payload,
    qcReview: {
      ...params.payload.qcReview,
      notifiedAt: params.now,
      status: 'pending_review' as const,
      generatedByUserId:
        params.payload.qcReview.generatedByUserId ?? params.notifyQc.senderUserId,
      generatedByName:
        params.payload.qcReview.generatedByName ??
        (params.notifyQc.senderName.trim() || 'Shop'),
    },
    updatedAt: new Date().toISOString(),
  }
  const written = await writeValveItpPlan({
    valve: params.valve,
    payload: withNotify,
    existingItpData: params.itpData,
    expectedUpdatedAt: params.expectedUpdatedAt,
    hadRow: true,
  })
  if (!written.ok) {
    return { payload: params.payload, notified: result.notified, updatedAt: params.expectedUpdatedAt }
  }
  return { payload: withNotify, notified: result.notified, updatedAt: written.updatedAt }
}

async function persistNormalizedPlan(params: {
  valve: Valve
  plan: ItpLibraryPlanPayload
  notifyQc?: { senderUserId: string; senderName: string }
  existing: ValveItpRow | null
}): Promise<{
  plan: ItpLibraryPlanPayload
  generatedForReview: boolean
  notified: number
  rowUpdatedAt: string | null
  conflict: boolean
}> {
  const hadLibraryPlan = Boolean(extractLibraryPlanFromItpData(params.existing?.itp_data))
  const now = new Date().toISOString()
  let payload = normalizeItpLibraryPlan(
    {
      ...params.plan,
      valveSnapshot: valveToLibrarySnapshot(params.valve),
      updatedAt: now,
    },
    params.valve,
  )
  const qc = applyQcReviewOnSave(payload, params.plan, hadLibraryPlan, now, params.notifyQc)
  payload = qc.payload

  const written = await writeValveItpPlan({
    valve: params.valve,
    payload,
    existingItpData: params.existing?.itp_data,
    expectedUpdatedAt: params.existing?.updated_at ?? null,
    hadRow: Boolean(params.existing),
  })
  if (!written.ok) {
    return {
      plan: payload,
      generatedForReview: qc.generatedForReview,
      notified: 0,
      rowUpdatedAt: params.existing?.updated_at ?? null,
      conflict: true,
    }
  }

  const included = Object.values(payload.sel).filter((s) => s.included).length
  const content =
    payload.notes.trim() || `ITP library plan for ${params.valve.valve_id} (${included} items)`
  const notified = await notifyQcAfterSave({
    valve: params.valve,
    payload,
    itpData: written.itpData,
    content,
    expectedUpdatedAt: written.updatedAt,
    now,
    notifyQc: params.notifyQc,
  })

  return {
    plan: notified.payload,
    generatedForReview: qc.generatedForReview,
    notified: notified.notified,
    rowUpdatedAt: notified.updatedAt,
    conflict: false,
  }
}

export async function saveItpLibraryPlan(
  valve: Valve,
  plan: ItpLibraryPlanPayload,
  options?: {
    notifyQc?: { senderUserId: string; senderName: string }
  },
): Promise<{
  plan: ItpLibraryPlanPayload
  generatedForReview: boolean
  notified: number
  rowUpdatedAt: string | null
}> {
  const existing = await readValveItpRow(valve.id)
  const first = await persistNormalizedPlan({
    valve,
    plan,
    notifyQc: options?.notifyQc,
    existing,
  })
  if (!first.conflict) {
    return {
      plan: first.plan,
      generatedForReview: first.generatedForReview,
      notified: first.notified,
      rowUpdatedAt: first.rowUpdatedAt,
    }
  }

  const fresh = await readValveItpRow(valve.id)
  const retry = await persistNormalizedPlan({
    valve,
    plan,
    notifyQc: options?.notifyQc,
    existing: fresh,
  })
  if (retry.conflict) {
    throw new Error('ITP was updated on another device. Reload and try again.')
  }
  return {
    plan: retry.plan,
    generatedForReview: retry.generatedForReview,
    notified: retry.notified,
    rowUpdatedAt: retry.rowUpdatedAt,
  }
}

/**
 * Re-read the current valve_itp row, apply only this page's changed items, and write back.
 * Uses updated_at as a version check; on conflict, re-read and re-apply once.
 */
export async function saveItpLibraryPlanChanges(
  valve: Valve,
  incoming: ItpLibraryPlanPayload,
  change: ItpLibraryPlanChangeSet,
  options?: {
    notifyQc?: { senderUserId: string; senderName: string }
  },
): Promise<{
  plan: ItpLibraryPlanPayload
  generatedForReview: boolean
  notified: number
  rowUpdatedAt: string | null
}> {
  const attempt = async () => {
    const existing = await readValveItpRow(valve.id)
    const stored = extractLibraryPlanFromItpData(existing?.itp_data)
    if (!stored) {
      return persistNormalizedPlan({
        valve,
        plan: incoming,
        notifyQc: options?.notifyQc,
        existing,
      })
    }
    const fresh = normalizeItpLibraryPlan(
      { ...stored, valveSnapshot: valveToLibrarySnapshot(valve) },
      valve,
    )
    const merged = mergeItpLibraryPlanChanges(fresh, incoming, change)
    return persistNormalizedPlan({
      valve,
      plan: merged,
      notifyQc: options?.notifyQc,
      existing,
    })
  }

  const first = await attempt()
  if (!first.conflict) {
    return {
      plan: first.plan,
      generatedForReview: first.generatedForReview,
      notified: first.notified,
      rowUpdatedAt: first.rowUpdatedAt,
    }
  }
  const retry = await attempt()
  if (retry.conflict) {
    throw new Error('ITP was updated on another device. Reload and try again.')
  }
  return {
    plan: retry.plan,
    generatedForReview: retry.generatedForReview,
    notified: retry.notified,
    rowUpdatedAt: retry.rowUpdatedAt,
  }
}
