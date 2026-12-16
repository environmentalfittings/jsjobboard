import { describe, expect, it } from 'vitest'
import { jobBlanks, partsRequestCount, partsRequestNote, rfqListSummary, rfqValueErrors, shipToNote, shipToNotice, submitBlockers } from './rfqForm'
import { applyReportFilters, EMPTY_REPORT_FILTERS, rowsForTile, type RfqReportRow } from './rfqReports'
import { nonNegativeError, quantityError } from './rfqSave'
import { emptyPartLine, emptyRfqPayload, emptyValveLine } from './salesForms'

function reportRow(patch: Partial<RfqReportRow>): RfqReportRow {
  return {
    id: 1, rfq_number: 'RFQ-1', status: 'submitted', source: 'job_board', customer: 'Acme', site: 'Acme',
    rep: 'AEF', job_type: 'Shop Repair', submitted_by_name: 'Alex', submitted_by_user_id: null,
    created_by_user_id: null, created_by_name: 'Alex', created_at: '2026-12-01T00:00:00.000Z',
    submitted_at: '2026-12-10T00:00:00.000Z', done_at: null, done_by_name: null, quote_due: '2026-12-16',
    valve_count: 1, part_line_count: 0, valves: [], captured_at: null, received_at: null,
    sync_delay_minutes: null, files_expected: 0, files_received: 0, files_missing: 0, emailed_at: null,
    opportunity: null, price_to_quote: null, updated_at: '2026-12-10T00:00:00.000Z', updated_by_name: 'Alex',
    ...patch,
  }
}

describe('submit minimum', () => {
  it('refuses a submit that is missing the customer, job, date, or a fitting line', () => {
    const empty = emptyRfqPayload('Alex')
    empty.requiredQuoteDate = ''
    expect(submitBlockers(empty)).toEqual(['Customer', 'Job type', 'Required quote date'])

    const repair = { ...empty, customerName: 'Acme', jobType: 'Field Repair', requiredQuoteDate: '2026-12-20', valves: [] }
    expect(submitBlockers(repair)).toEqual(['At least one valve'])

    const parts = { ...empty, customerName: 'Acme', jobType: 'Parts (buy)', requiredQuoteDate: '2026-12-20', parts: [{ ...emptyPartLine(), description: 'Gasket' }] }
    expect(submitBlockers(parts)).toEqual([])
  })
})

describe('blank checklist by job type', () => {
  it('skips site questions on parts jobs and parts delivery on field repair', () => {
    const parts = jobBlanks({ ...emptyRfqPayload(), jobType: 'Parts (buy)', customerName: 'Acme' }).map((item) => item.label)
    expect(parts).not.toContain('First day')
    expect(parts).not.toContain('Old parts')
    expect(parts).not.toContain('Safety hours')
    expect(parts).not.toContain('Crane')
    expect(parts).toContain('Parts delivery')

    const field = jobBlanks({ ...emptyRfqPayload(), jobType: 'Field Repair', customerName: 'Acme' }).map((item) => item.label)
    expect(field).not.toContain('Parts delivery')
    expect(field).toContain('First day')
  })
})

describe('reports count submitted work', () => {
  const now = new Date('2026-12-15T12:00:00.000Z')
  const rows = [
    reportRow({ id: 1, status: 'draft', quote_due: '2026-12-16' }),
    reportRow({ id: 2, status: 'submitted', quote_due: '2026-12-16' }),
    reportRow({ id: 3, status: 'done', quote_due: '2026-12-01' }),
    reportRow({ id: 4, status: 'submitted', quote_due: '2026-12-01' }),
  ]

  it('hides drafts until the status filter asks for them', () => {
    expect(applyReportFilters(rows, EMPTY_REPORT_FILTERS).map((row) => row.id)).toEqual([2, 3, 4])
    expect(applyReportFilters(rows, { ...EMPTY_REPORT_FILTERS, status: 'draft' }).map((row) => row.id)).toEqual([1])
  })

  it('counts due and overdue quotes only while they are submitted', () => {
    expect(rowsForTile(rows, 'due-soon', now).map((row) => row.id)).toEqual([2])
    expect(rowsForTile(rows, 'overdue', now).map((row) => row.id)).toEqual([4])
    expect(rowsForTile(rows, 'drafts-due', now).map((row) => row.id)).toEqual([1])
  })
})

describe('number validation', () => {
  it('keeps quantities at whole numbers from 1 and other amounts at zero or more', () => {
    expect(quantityError('0')).toBeTruthy()
    expect(quantityError('1.5')).toBeTruthy()
    expect(quantityError('2')).toBeNull()
    expect(quantityError('', true)).toBeTruthy()
    expect(nonNegativeError('-1')).toBeTruthy()
    expect(nonNegativeError('abc')).toBeTruthy()
    expect(nonNegativeError('1.50')).toBeNull()
    expect(nonNegativeError('')).toBeNull()

    const payload = emptyRfqPayload()
    payload.milesToSite = '-3'
    payload.parts = [{ ...emptyPartLine(), description: 'Seat', qty: '0' }]
    const messages = rfqValueErrors(payload)
    expect(messages.some((item) => item.includes('Miles'))).toBe(true)
    expect(messages.some((item) => item.includes('quantity'))).toBe(true)
  })
})

describe('list wording and ship-to', () => {
  it('names the job and uses a singular valve', () => {
    expect(rfqListSummary({ ...emptyRfqPayload(), jobType: 'Parts (buy)', parts: [{ ...emptyPartLine(), description: 'A' }, { ...emptyPartLine(), description: 'B' }] })).toBe('Parts (buy) - 2 part lines')
    expect(rfqListSummary({ ...emptyRfqPayload(), jobType: 'Shop Repair', valves: [{ ...emptyValveLine(), plantId: 'XV-1' }] })).toBe('Shop Repair - 1 valve')
  })

  it('names a missing ship-to piece and a different complete address', () => {
    const bill = { street: '1 Main', city: 'Tulsa', state: 'OK', zip: '74101' }
    const empty = { street: '', city: '', state: '', zip: '' }
    expect(shipToNotice(bill, empty)).toBeNull()
    expect(shipToNotice(empty, empty)).toEqual({ kind: 'none' })
    expect(shipToNote(shipToNotice(empty, empty))).toBe('No address on file for this customer. Add one with Edit address.')
    expect(shipToNotice(empty, { street: '9 Dock', city: '', state: 'OK', zip: '' })).toEqual({ kind: 'missing', missing: ['City', 'ZIP'] })
    expect(shipToNote(shipToNotice(empty, { street: '9 Dock', city: '', state: 'OK', zip: '' }))).toBe('Ship-to address is missing: City, ZIP')
    expect(shipToNotice(bill, { street: '9 Dock', city: 'Tulsa', state: 'OK', zip: '74102' })).toEqual({ kind: 'different' })
    expect(shipToNote({ kind: 'different' })).toBe('Shipping address is different')
    expect(shipToNotice(bill, bill)).toBeNull()
    expect(shipToNotice(empty, empty, true)).toEqual({ kind: 'none' })
    expect(partsRequestNote(0)).toBeNull()
    expect(partsRequestNote(1)).toBe('Includes a parts request (1 line)')
    expect(partsRequestNote(2)).toBe('Includes a parts request (2 lines)')
    expect(partsRequestCount({ ...emptyRfqPayload(), parts: [{ ...emptyPartLine(), qty: '2' }, { ...emptyPartLine(), qty: '0' }, { ...emptyPartLine(), description: 'Seat' }] })).toBe(1)
  })
})
