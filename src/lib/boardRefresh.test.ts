import { beforeEach, describe, expect, it, vi } from 'vitest'

type Row = Record<string, unknown>
const db = vi.hoisted(() => ({
  tables: {} as Record<string, Record<string, unknown>[]>,
  requests: [] as { table: string; columns: string; returned: number }[],
  failOn: null as null | ((table: string, columns: string) => boolean),
  userId: 'user-1',
  signCalls: [] as string[][],
}))

vi.mock('./supabase', () => {
  class Query {
    private filters: ((row: Row) => boolean)[] = []
    private columns = '*'
    private head = false
    private counted = false
    private asc = true
    private from = 0
    private to = 999
    private table: string
    constructor(table: string) {
      this.table = table
    }
    select(columns: string, options?: { count?: string; head?: boolean }) {
      this.columns = columns
      this.head = Boolean(options?.head)
      this.counted = Boolean(options?.count)
      return this
    }
    order(_column: string, options: { ascending: boolean }) {
      this.asc = options.ascending
      return this
    }
    range(from: number, to: number) {
      this.from = from
      this.to = to
      return this
    }
    limit(n: number) {
      this.to = n - 1
      return this
    }
    gte(column: string, value: string) {
      this.filters.push((row) => Date.parse(String(row[column])) >= Date.parse(value))
      return this
    }
    in(column: string, values: unknown[]) {
      this.filters.push((row) => values.includes(row[column]))
      return this
    }
    then<T>(resolve: (value: unknown) => T) {
      const failed = db.failOn?.(this.table, this.columns)
      const all = db.tables[this.table].filter((row) => this.filters.every((f) => f(row)))
      all.sort((a, b) => (this.asc ? 1 : -1) * (Number(a.id) - Number(b.id)))
      const data = this.head || failed ? null : all.slice(this.from, this.to + 1).map((row) => ({ ...row }))
      db.requests.push({ table: this.table, columns: this.columns, returned: data?.length ?? 0 })
      return Promise.resolve({
        data,
        count: this.counted && !failed ? all.length : null,
        error: failed ? { message: 'boom' } : null,
      }).then(resolve)
    }
  }
  return {
    supabase: {
      from: (table: string) => new Query(table),
      auth: { getSession: async () => ({ data: { session: { user: { id: db.userId } } } }) },
      storage: {
        from: () => ({
          createSignedUrls: async (paths: string[]) => {
            db.signCalls.push(paths)
            return { data: paths.map((path) => ({ path, signedUrl: `signed:${path}`, error: null })), error: null }
          },
        }),
      },
    },
  }
})

vi.mock('./valveItpStorage', () => ({ extractLibraryPlanFromItpData: (data: unknown) => data }))
vi.mock('../types/itpLibraryPlan', () => ({
  execStats: (plan: { done?: number }) => ({ total: 4, done: plan.done ?? 0, flagged: 0, resolved: 0, open: 0, pct: 0 }),
}))

import { fetchAllValves, resetValveCacheForTests } from './fetchAllValves'
import { loadItpCardSummaries, resetItpSummaryCacheForTests } from './itpCardSummaries'
import { getFileUrl } from './storageLinks'

const OLD = '2026-12-01T00:00:00.123456+00:00'
const later = (minutes: number) => new Date(Date.parse('2026-12-28T12:00:00Z') + minutes * 60_000).toISOString()

beforeEach(() => {
  resetValveCacheForTests()
  resetItpSummaryCacheForTests()
  db.requests = []
  db.signCalls = []
  db.failOn = null
  db.userId = 'user-1'
  db.tables = {
    valves: Array.from({ length: 2500 }, (_, i) => ({ id: i + 1, status: 'In Shop', updated_at: OLD, due_date: null })),
    valve_itp: Array.from({ length: 238 }, (_, i) => ({
      id: i + 1,
      valve_row_id: i + 1,
      updated_at: OLD,
      itp_data: { done: 1 },
    })),
  }
  db.tables.valves[0].updated_at = later(0)
})

describe('fetchAllValves', () => {
  it('reads every page the first time, newest id first', async () => {
    const { data, error } = await fetchAllValves()
    expect(error).toBeNull()
    expect(data).toHaveLength(2500)
    expect(data[0].id).toBe(2500)
    expect(db.requests).toHaveLength(3)
  })

  it('then reads only changed and new jobs', async () => {
    await fetchAllValves()
    db.requests = []
    Object.assign(db.tables.valves[9], { status: 'Completed', updated_at: later(5) })
    db.tables.valves.push({ id: 2501, status: 'New', updated_at: later(6), due_date: null })
    const { data } = await fetchAllValves()
    expect(data).toHaveLength(2501)
    expect(data[0].status).toBe('New')
    expect(data.find((v) => v.id === 10)?.status).toBe('Completed')
    expect(db.requests.reduce((n, r) => n + r.returned, 0)).toBeLessThan(5)
  })

  it('drops deleted jobs, even when one was added at the same time', async () => {
    await fetchAllValves()
    db.tables.valves.splice(4, 1)
    db.tables.valves.push({ id: 2501, status: 'New', updated_at: later(6), due_date: null })
    const { data } = await fetchAllValves()
    expect(data.some((v) => v.id === 5)).toBe(false)
    expect(data.some((v) => v.id === 2501)).toBe(true)
  })

  it('never shows one login the rows loaded for another', async () => {
    await fetchAllValves()
    db.userId = 'user-2'
    db.tables.valves = db.tables.valves.slice(0, 3)
    expect((await fetchAllValves()).data).toHaveLength(3)
  })

  it('reports a failed read and recovers on the next one', async () => {
    await fetchAllValves()
    db.failOn = () => true
    expect((await fetchAllValves()).error?.message).toBe('boom')
    db.failOn = null
    expect((await fetchAllValves()).data).toHaveLength(2500)
  })

  it('sorts by another column with blanks last', async () => {
    db.tables.valves[1].due_date = '2026-12-30'
    db.tables.valves[2].due_date = '2026-12-29'
    const { data } = await fetchAllValves({ column: 'due_date', ascending: true })
    expect(data.slice(0, 2).map((v) => v.id)).toEqual([3, 2])
  })
})

describe('loadItpCardSummaries', () => {
  const ids = Array.from({ length: 2500 }, (_, i) => i + 1)

  it('downloads only ITPs that changed', async () => {
    expect(Object.keys(await loadItpCardSummaries(ids))).toHaveLength(238)
    db.requests = []
    expect(Object.keys(await loadItpCardSummaries(ids))).toHaveLength(238)
    expect(db.requests).toHaveLength(1)
    Object.assign(db.tables.valve_itp[6], { updated_at: later(9), itp_data: { done: 3 } })
    expect((await loadItpCardSummaries(ids))[7].done).toBe(3)
  })

  it('returns only the jobs asked for and forgets deleted ITPs', async () => {
    await loadItpCardSummaries(ids)
    expect(Object.keys(await loadItpCardSummaries([1, 2, 999]))).toEqual(['1', '2'])
    db.tables.valve_itp.shift()
    expect((await loadItpCardSummaries(ids))[1]).toBeUndefined()
  })

  it('keeps the last known progress when a request fails', async () => {
    await loadItpCardSummaries(ids)
    db.failOn = (table) => table === 'valve_itp'
    expect(Object.keys(await loadItpCardSummaries(ids))).toHaveLength(238)
  })

  it('starts over for a different login', async () => {
    await loadItpCardSummaries(ids)
    db.userId = 'user-2'
    db.tables.valve_itp = []
    expect(await loadItpCardSummaries(ids)).toEqual({})
  })
})

describe('getFileUrl', () => {
  it('signs all the links a page needs in one request', async () => {
    const paths = Array.from({ length: 19 }, (_, i) => `received-valves/${i}.jpg`)
    const urls = await Promise.all([...paths, ...paths].map((path) => getFileUrl('valve-attachments', path)))
    expect(urls[18]).toBe('signed:received-valves/18.jpg')
    expect(db.signCalls).toEqual([paths])
  })
})
