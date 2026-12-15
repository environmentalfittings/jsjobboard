import { describe, expect, it } from 'vitest'
import { emptyRfqPayload, emptyValveLine } from './salesForms'
import { refillContact, refillCustomer, refillSite, syncEstimateDraft, valveBlankCount } from './rfqForm'
import { closeCustomerMatch, createSaveLane, keptFormStatus, numberAsTyped, parseSetupNumber, saveRefusal } from './rfqSave'

describe('rfq fixes', () => {
  it('runs one save at a time and then the change that arrived during it', async () => {
    const enqueue = createSaveLane()
    const order: string[] = []
    let release: (() => void) | undefined
    const first = enqueue(async () => {
      order.push('start')
      await new Promise<void>((resolve) => { release = resolve })
      order.push('end')
      return 1
    })
    const second = enqueue(async () => {
      order.push('next')
      return 2
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    release?.()
    await expect(first).resolves.toBe(1)
    await expect(second).resolves.toBe(2)
    expect(order).toEqual(['start', 'end', 'next'])
  })

  it('says a save failed when the database changes no rows', () => {
    expect(saveRefusal(null, null)).toBe('Not saved. You may not have permission.')
    expect(saveRefusal([], null)).toBe('Not saved. You may not have permission.')
    expect(saveRefusal({ id: 1 }, null)).toBeNull()
    expect(saveRefusal(null, { message: 'offline' })).toBe('offline')
  })

  it('keeps a submitted RFQ submitted when save is asked for a draft', () => {
    expect(keptFormStatus('submitted', 'draft')).toBe('submitted')
    expect(keptFormStatus('submitted')).toBe('submitted')
    expect(keptFormStatus('draft', 'submitted')).toBe('submitted')
    expect(keptFormStatus('draft', 'draft')).toBe('draft')
  })

  it('keeps 1.50 as one and a half, and refuses letters and negatives', () => {
    expect(numberAsTyped('1.50')).toBe('1.50')
    expect(numberAsTyped(1.5)).toBe('1.5')
    expect(parseSetupNumber('1.50')).toEqual({ value: 1.5, error: null })
    expect(parseSetupNumber('4.5')).toEqual({ value: 4.5, error: null })
    expect(parseSetupNumber('')).toEqual({ value: null, error: null })
    expect(parseSetupNumber('1.')?.error).toBeTruthy()
    expect(parseSetupNumber('-1')?.error).toBeTruthy()
    expect(parseSetupNumber('abc')?.error).toBeTruthy()
  })

  it('clears the previous customer contact when the customer changes', () => {
    const filled = {
      ...emptyRfqPayload(),
      customerName: 'Acme',
      street: '1 Acme St',
      contactName: 'Ada',
      email: 'ada@acme.test',
      phone: '111',
      jobTitle: 'Buyer',
    }
    const next = refillCustomer(filled, {
      street: '2 Bravo Rd',
      contactName: 'Bea',
      email: '',
      phone: '222',
    })
    expect(next.street).toBe('2 Bravo Rd')
    expect(next.contactName).toBe('Bea')
    expect(next.email).toBe('')
    expect(next.phone).toBe('222')
    expect(next.jobTitle).toBe('')
  })

  it('keeps a hand-typed address and still replaces the site hours', () => {
    const typed = { ...emptyRfqPayload(), street: 'Mine', city: 'Old', locked: ['street'] }
    const next = refillSite(typed, { street: 'New', city: 'Town', hoursToSite: '4' })
    expect(next.street).toBe('Mine')
    expect(next.city).toBe('Town')
    expect(next.hoursToSite).toBe('4')
  })

  it('replaces only the contact fields when the contact changes', () => {
    const current = { ...emptyRfqPayload(), street: 'Stay', email: 'old@test', phone: '1', jobTitle: 'Old' }
    const next = refillContact(current, { email: 'new@test', phone: '', jobTitle: 'New' })
    expect(next.street).toBe('Stay')
    expect(next.email).toBe('new@test')
    expect(next.phone).toBe('')
    expect(next.jobTitle).toBe('New')
  })

  it('counts the main valve fields and not the optional details', () => {
    const line = { ...emptyValveLine(), plantId: 'XV-1', bonnetType: '', shopWo: '', springNumber: '' }
    expect(valveBlankCount(line)).toBe(11)
  })

  it('looks up hours again when the valve changes, and keeps hours a person typed', () => {
    const valve = { ...emptyValveLine(), id: 'v1', type: 'Gate', size: '6', valveClass: '600' }
    const payload = { ...emptyRfqPayload(), valves: [valve], hoursToSite: '4', milesToSite: '10' }
    const standards = [{
      labor_key: 'gate 6 600',
      disassemble: 6, machine: 1, shop_repair: 1, field_repair: 1, assemble: 1, actuator: 0,
      tool_desc: 'Wrench', tool_pn: 'W-1',
    }]
    const first = syncEstimateDraft(payload, standards)
    expect(first.estimate?.valves[0].hours.disassemble).toBe('6')
    expect(first.estimate?.hoursToSite).toBe('4')
    const changed = syncEstimateDraft({
      ...first,
      valves: [{ ...valve, type: 'Ball' }],
      hoursToSite: '9',
    }, standards)
    expect(changed.estimate?.valves[0].estimateAs).toBe('')
    expect(changed.estimate?.valves[0].hours.disassemble).toBe('')
    expect(changed.estimate?.hoursToSite).toBe('9')
    const typed = syncEstimateDraft({
      ...first,
      valves: [{ ...valve, type: 'Ball' }],
      estimate: {
        ...first.estimate!,
        valves: [{ ...first.estimate!.valves[0], lockedHours: ['disassemble'], hours: { ...first.estimate!.valves[0].hours, disassemble: '3' } }],
      },
    }, standards)
    expect(typed.estimate?.valves[0].hours.disassemble).toBe('3')
    expect(typed.estimate?.valves[0].hours.machine).toBe('')
  })

  it('warns when a new customer name is close to one we have', () => {
    expect(closeCustomerMatch('Acme Valve', ['Acme Valves Inc'])).toBe('Acme Valves Inc')
    expect(closeCustomerMatch('Bravo', ['Acme'])).toBeNull()
  })
})
