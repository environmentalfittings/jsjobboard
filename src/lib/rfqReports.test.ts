import { describe, expect, it } from 'vitest'
import { agingBucket, fileSyncStatus, filesMissing, type RfqReportRow } from './rfqReports'

const now = new Date('2026-12-15T21:00:00.000Z')

function row(patch: Partial<RfqReportRow>): RfqReportRow {
  return {
    id: 1, rfq_number: 'RFQ-1', status: 'submitted', source: 'field', customer: 'Acme', site: 'Acme',
    rep: 'AEF', job_type: 'Field Repair', submitted_by_name: 'Alex', submitted_by_user_id: null,
    created_by_user_id: null, created_by_name: 'Alex', created_at: '2026-12-01T00:00:00.000Z',
    submitted_at: '2026-12-10T00:00:00.000Z', done_at: null, done_by_name: null, quote_due: '2026-12-20', valve_count: 1,
    part_line_count: 0, valves: [], captured_at: null, received_at: '2026-12-15T12:00:00.000Z',
    sync_delay_minutes: null, files_expected: 3, files_received: 1, files_missing: 2, emailed_at: null,
    price_to_quote: null, updated_at: '2026-12-15T12:00:00.000Z', updated_by_name: 'Alex',
    ...patch,
  }
}

describe('sales report buckets', () => {
  it('counts missing files and never goes below zero', () => {
    expect(filesMissing(3, 1)).toBe(2)
    expect(filesMissing(1, 4)).toBe(0)
    expect(filesMissing(0, 0)).toBe(0)
  })

  it('marks files late only after two hours with files still missing', () => {
    expect(fileSyncStatus(row({ files_missing: 0, received_at: '2026-12-15T12:00:00.000Z' }), now)).toBe('synced')
    expect(fileSyncStatus(row({ files_missing: 2, received_at: '2026-12-15T20:00:00.000Z' }), now)).toBe('waiting')
    expect(fileSyncStatus(row({ files_missing: 2, received_at: '2026-12-15T12:00:00.000Z' }), now)).toBe('late')
  })

  it('buckets open RFQs by days since submitted', () => {
    expect(agingBucket('2026-12-14T21:00:00.000Z', now)).toBe('0-2')
    expect(agingBucket('2026-12-10T21:00:00.000Z', now)).toBe('3-7')
    expect(agingBucket('2026-12-05T21:00:00.000Z', now)).toBe('8-14')
    expect(agingBucket('2026-11-01T21:00:00.000Z', now)).toBe('15+')
  })
})
