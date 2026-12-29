import { supabase } from './supabase'
import { sessionUserId } from './sessionUser'
import { extractLibraryPlanFromItpData } from './valveItpStorage'
import { execStats, type ItpQcReviewStatus } from '../types/itpLibraryPlan'

export type ItpCardSummary = {
  valveRowId: number
  total: number
  done: number
  /** Open flags that still need QC resolution. */
  flagged: number
  /** Flags that already have a QC resolution. */
  resolved: number
  open: number
  pct: number
  qcStatus: ItpQcReviewStatus
}

export type ItpCardBarTone = 'empty' | 'progress' | 'complete' | 'flagged' | 'resolved' | 'review' | 'accepted'

function normalizeQcStatus(value: unknown): ItpQcReviewStatus {
  if (value === 'pending_review' || value === 'accepted' || value === 'draft') return value
  return 'draft'
}

function summaryFromRow(valveRowId: number, itpData: unknown): ItpCardSummary | null {
  const plan = extractLibraryPlanFromItpData(itpData)
  if (!plan) return null
  try {
    const stats = execStats({
      ...plan,
      sel: plan.sel ?? {},
      exec: plan.exec ?? {},
      custom: plan.custom ?? [],
    })
    return {
      valveRowId,
      total: stats.total,
      done: stats.done,
      flagged: stats.flagged,
      resolved: stats.resolved,
      open: stats.open,
      pct: stats.pct,
      qcStatus: normalizeQcStatus(plan.qcReview?.status),
    }
  } catch {
    return null
  }
}

export function itpCardBarTone(summary: ItpCardSummary | null | undefined): ItpCardBarTone {
  if (!summary || summary.total === 0) return 'empty'
  if (summary.flagged > 0) return 'flagged'
  if (summary.qcStatus === 'accepted') return 'accepted'
  if (summary.qcStatus === 'pending_review') return 'review'
  if (summary.pct >= 100) return 'complete'
  if (summary.resolved > 0) return 'resolved'
  return 'progress'
}

export function formatItpCardStatus(summary: ItpCardSummary | null | undefined): {
  pct: number
  label: string
  meta: string
  title: string
} {
  if (!summary) {
    return {
      pct: 0,
      label: 'ITP',
      meta: 'Not started',
      title: 'No Inspection & Test Plan yet',
    }
  }
  if (summary.total === 0) {
    return {
      pct: 0,
      label: 'ITP',
      meta: 'No scope',
      title: 'ITP exists but has no scope items',
    }
  }

  const counts = `${summary.done}/${summary.total}`
  if (summary.flagged > 0) {
    return {
      pct: summary.pct,
      label: `ITP ${summary.pct}%`,
      meta: `⚑ ${summary.flagged} flagged`,
      title: `ITP ${summary.pct}% complete · ${counts} items · ${summary.flagged} open flag${summary.flagged === 1 ? '' : 's'}`,
    }
  }
  if (summary.qcStatus === 'accepted') {
    return {
      pct: summary.pct,
      label: `ITP ${summary.pct}%`,
      meta: 'Accepted',
      title: `ITP accepted · ${counts} items complete`,
    }
  }
  if (summary.qcStatus === 'pending_review') {
    return {
      pct: summary.pct,
      label: `ITP ${summary.pct}%`,
      meta: 'Pending review',
      title: `ITP pending Quality Team review · ${counts} items`,
    }
  }
  if (summary.pct >= 100) {
    return {
      pct: 100,
      label: 'ITP 100%',
      meta: 'Complete',
      title: `ITP complete · ${counts} items`,
    }
  }
  if (summary.resolved > 0) {
    return {
      pct: summary.pct,
      label: `ITP ${summary.pct}%`,
      meta: `✓ ${summary.resolved} resolved`,
      title: `ITP ${summary.pct}% complete · ${counts} items · ${summary.resolved} flag${summary.resolved === 1 ? '' : 's'} resolved`,
    }
  }
  return {
    pct: summary.pct,
    label: `ITP ${summary.pct}%`,
    meta: counts,
    title: `ITP ${summary.pct}% complete · ${counts} items`,
  }
}

const STAMP_PAGE_SIZE = 1000
/** Each ITP can be tens of KB, so keep each request to a modest size. */
const PLAN_CHUNK_SIZE = 40
const PLAN_REQUESTS_AT_ONCE = 4

type CachedSummary = { updatedAt: string; summary: ItpCardSummary | null }

let cacheUserId = ''
let summaryCache = new Map<number, CachedSummary>()

async function readItpStamps(): Promise<Map<number, string> | null> {
  const stamps = new Map<number, string>()
  for (let from = 0; ; from += STAMP_PAGE_SIZE) {
    const { data, error } = await supabase
      .from('valve_itp')
      .select('valve_row_id,updated_at')
      .order('id', { ascending: true })
      .range(from, from + STAMP_PAGE_SIZE - 1)
    if (error) return null
    const batch = (data ?? []) as Array<{ valve_row_id: unknown; updated_at: string | null }>
    for (const row of batch) {
      const id = Number(row.valve_row_id)
      if (Number.isFinite(id)) stamps.set(id, String(row.updated_at ?? ''))
    }
    if (batch.length < STAMP_PAGE_SIZE) return stamps
  }
}

/**
 * Board-wide ITP completion keyed by valve_row_id. Silent if table missing.
 * Asks which ITPs changed first, then downloads only those. If a request fails,
 * the last known progress is kept instead of showing "Not started".
 */
export async function loadItpCardSummaries(
  valveRowIds?: number[],
): Promise<Record<number, ItpCardSummary>> {
  const wanted = valveRowIds ? new Set(valveRowIds.filter((id) => Number.isFinite(id))) : null
  if (wanted && wanted.size === 0) return {}

  const userId = await sessionUserId()
  if (userId !== cacheUserId) {
    cacheUserId = userId
    summaryCache = new Map()
  }
  const cache = summaryCache

  const stamps = await readItpStamps()
  if (stamps) {
    for (const id of cache.keys()) if (!stamps.has(id)) cache.delete(id)
    const changed = [...stamps.keys()].filter(
      (id) => (!wanted || wanted.has(id)) && cache.get(id)?.updatedAt !== stamps.get(id),
    )
    const chunks: number[][] = []
    for (let i = 0; i < changed.length; i += PLAN_CHUNK_SIZE) chunks.push(changed.slice(i, i + PLAN_CHUNK_SIZE))

    const worker = async () => {
      for (let chunk = chunks.shift(); chunk; chunk = chunks.shift()) {
        const { data, error } = await supabase
          .from('valve_itp')
          .select('valve_row_id,updated_at,itp_data')
          .in('valve_row_id', chunk)
        if (error) continue
        for (const row of (data ?? []) as Array<{ valve_row_id: unknown; updated_at: string | null; itp_data: unknown }>) {
          const id = Number(row.valve_row_id)
          cache.set(id, { updatedAt: String(row.updated_at ?? ''), summary: summaryFromRow(id, row.itp_data) })
        }
      }
    }
    await Promise.all(Array.from({ length: PLAN_REQUESTS_AT_ONCE }, worker))
  }

  const out: Record<number, ItpCardSummary> = {}
  for (const [id, entry] of cache) {
    if (entry.summary && (!wanted || wanted.has(id))) out[id] = entry.summary
  }
  return out
}

export function resetItpSummaryCacheForTests() {
  cacheUserId = ''
  summaryCache = new Map()
}
