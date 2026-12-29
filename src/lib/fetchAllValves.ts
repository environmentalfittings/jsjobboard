import { supabase } from './supabase'
import { sessionUserId } from './sessionUser'
import { VALVE_LIST_SELECT } from './valveSelect'
import type { Valve } from '../types'

const PAGE_SIZE = 1000
/** Re-read a little before the newest change so a save that finished late is not missed. */
const OVERLAP_MS = 60_000
/** Start over from a full read now and then, as a safety net. */
const FULL_RELOAD_MS = 15 * 60_000

type ValveOrder = { column: string; ascending: boolean }
type ValveResult = { data: Valve[]; error: Error | null }

type ValveCache = {
  userId: string
  rows: Map<number, Valve>
  newestMs: number
  fullAt: number
}

let cache: ValveCache | null = null
let queue: Promise<unknown> = Promise.resolve()

function newestUpdate(rows: Iterable<Valve>, start = 0): number {
  let newest = start
  for (const row of rows) {
    const ms = Date.parse(String((row as { updated_at?: string | null }).updated_at ?? ''))
    if (Number.isFinite(ms) && ms > newest) newest = ms
  }
  return newest
}

/** Supabase caps each request at 1,000 rows, so read the table in pages (6k+ rows). */
async function readEverything(userId: string): Promise<ValveCache> {
  // Oldest id first: jobs added while the pages load land at the end and cannot shift a page.
  const page = (from: number, withCount = false) =>
    supabase
      .from('valves')
      .select(VALVE_LIST_SELECT, withCount ? { count: 'exact' } : undefined)
      .order('id', { ascending: true })
      .range(from, from + PAGE_SIZE - 1)

  const first = await page(0, true)
  if (first.error) throw new Error(first.error.message)
  const starts: number[] = []
  for (let from = PAGE_SIZE; from < (first.count ?? 0); from += PAGE_SIZE) starts.push(from)
  const rest = await Promise.all(starts.map((from) => page(from)))

  const rows = new Map<number, Valve>()
  for (const result of [first, ...rest]) {
    if (result.error) throw new Error(result.error.message)
    for (const row of (result.data ?? []) as Valve[]) rows.set(row.id, row)
  }
  return { userId, rows, newestMs: newestUpdate(rows.values()), fullAt: Date.now() }
}

/** Read only what changed since the last read. Null means a full read is needed. */
async function readChanges(current: ValveCache): Promise<ValveCache | null> {
  const since = new Date(current.newestMs - OVERLAP_MS).toISOString()
  const [changed, total] = await Promise.all([
    supabase
      .from('valves')
      .select(VALVE_LIST_SELECT)
      .gte('updated_at', since)
      .order('id', { ascending: true })
      .limit(PAGE_SIZE),
    supabase.from('valves').select('id', { count: 'exact', head: true }),
  ])
  if (changed.error) throw new Error(changed.error.message)
  if (total.error) throw new Error(total.error.message)

  const updates = (changed.data ?? []) as Valve[]
  if (updates.length >= PAGE_SIZE) return null
  const rows = new Map(current.rows)
  for (const row of updates) rows.set(row.id, row)
  // A different count means a job was deleted or missed.
  if (total.count !== rows.size) return null
  return { ...current, rows, newestMs: newestUpdate(updates, current.newestMs) }
}

function sortValves(rows: Valve[], order: ValveOrder): Valve[] {
  const direction = order.ascending ? 1 : -1
  const value = (row: Valve) => (row as unknown as Record<string, unknown>)[order.column]
  return rows.sort((a, b) => {
    const av = value(a)
    const bv = value(b)
    if (av == null && bv == null) return a.id - b.id
    // Same as Postgres: blanks last going up, first going down.
    if (av == null) return direction
    if (bv == null) return -direction
    if (av === bv) return a.id - b.id
    return av > bv ? direction : -direction
  })
}

async function refresh(): Promise<Map<number, Valve>> {
  const userId = await sessionUserId()
  const usable =
    cache && cache.userId === userId && cache.newestMs > 0 && Date.now() - cache.fullAt < FULL_RELOAD_MS
      ? cache
      : null
  const next = (usable && (await readChanges(usable))) || (await readEverything(userId))
  cache = next
  return next.rows
}

/**
 * Every valve, for dashboards and boards. The first call reads the whole table; later calls
 * only read jobs that changed, so the 30-second refresh stays small.
 */
export function fetchAllValves(order: ValveOrder = { column: 'id', ascending: false }): Promise<ValveResult> {
  // One at a time: a reload right after a save must start after any read already running.
  const run = queue.then(refresh)
  queue = run.catch(() => undefined)
  return run.then(
    (rows) => ({ data: sortValves([...rows.values()].map((row) => ({ ...row })), order), error: null }),
    (error: unknown) => ({ data: [], error: error instanceof Error ? error : new Error(String(error)) }),
  )
}

export function resetValveCacheForTests() {
  cache = null
  queue = Promise.resolve()
}
