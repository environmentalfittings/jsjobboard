import { describe, expect, it } from 'vitest'
import { emptyRfqPayload, emptyValveLine } from './salesForms'
import type { RfqPayload } from './salesForms'
import {
  blocksBlankOverwrite, clearBrowserDraft, customerPickNeedsConfirm, finishSuccessfulSave,
  moveNewDraftToId, openRfqDraft, planDraftWrite, rfqDraftKey, writeBrowserDraft, type DraftStore,
} from './rfqDraft'

function memoryStore(): DraftStore & { dump: () => Record<string, string> } {
  const items = new Map<string, string>()
  return {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => { items.set(key, value) },
    removeItem: (key) => { items.delete(key) },
    dump: () => Object.fromEntries(items),
  }
}

function filledPayload(): RfqPayload {
  const valve = emptyValveLine()
  valve.plantId = 'XV-1'
  valve.type = 'Gate'
  return { ...emptyRfqPayload('Alex'), customerName: 'Acme', valves: [valve] }
}

describe('rfq browser draft', () => {
  it('creates, fills, submits, unmounts, and remounts without saving again', async () => {
    const store = memoryStore()
    const saves: RfqPayload[] = []
    const save = async (payload: RfqPayload, status: 'draft' | 'submitted') => {
      saves.push(payload)
      return {
        id: 2,
        status,
        payload,
        updated_at: '2026-12-15T21:14:01.000Z',
      }
    }

    let id: number | null = null
    let loaded = true
    let restoreHold = false
    let payload = emptyRfqPayload('Alex')
    let baseline: string | null = JSON.stringify(payload)
    let rowUpdatedAt: string | null = null

    function change(next: RfqPayload) {
      payload = next
      const plan = planDraftWrite({ loaded, restoreHold, payloadJson: JSON.stringify(payload), baselineJson: baseline })
      if (plan.write) writeBrowserDraft(store, id, payload, rowUpdatedAt, '2026-12-15T21:13:00.000Z')
      return plan.save
    }

    expect(change({ ...payload, customerName: 'Acme' })).toBe(true)
    payload = filledPayload()
    writeBrowserDraft(store, null, payload, null, '2026-12-15T21:13:30.000Z')
    const submitted = await save(payload, 'submitted')
    id = submitted.id
    rowUpdatedAt = submitted.updated_at
    finishSuccessfulSave(store, submitted.id, payload, submitted.updated_at)
    baseline = JSON.stringify(payload)
    expect(store.dump()).toEqual({})
    expect(saves).toHaveLength(1)

    loaded = false
    restoreHold = false
    payload = emptyRfqPayload('Alex')
    baseline = null
    const before = saves.length
    const opened = openRfqDraft(store, submitted.id, submitted.payload as RfqPayload, submitted.updated_at)
    loaded = true
    payload = opened.payload
    restoreHold = opened.restore
    baseline = JSON.stringify(payload)
    const plan = planDraftWrite({ loaded, restoreHold, payloadJson: JSON.stringify(payload), baselineJson: baseline })
    if (plan.save && !blocksBlankOverwrite(submitted.payload as RfqPayload, payload, false)) saves.push(payload)
    expect(payload.customerName).toBe('Acme')
    expect(payload.valves[0]?.plantId).toBe('XV-1')
    expect(plan.save).toBe(false)
    expect(saves).toHaveLength(before)
    expect(opened.restore).toBe(false)
  })

  it('moves the filled form onto the new id and drops a blank leftover', () => {
    const store = memoryStore()
    const filled = filledPayload()
    writeBrowserDraft(store, null, emptyRfqPayload(), null, '2026-12-15T21:14:28.000Z')
    moveNewDraftToId(store, 2, filled, '2026-12-15T21:14:01.000Z', '2026-12-15T21:14:01.000Z')
    const moved = JSON.parse(store.getItem(rfqDraftKey(2)) ?? '{}') as { payload: RfqPayload }
    expect(moved.payload.customerName).toBe('Acme')
    expect(store.getItem(rfqDraftKey(null))).toBeNull()
    clearBrowserDraft(store, 2)
    store.setItem(rfqDraftKey(2), JSON.stringify(emptyRfqPayload()))
    const opened = openRfqDraft(store, 2, filled, '2026-12-15T21:14:01.000Z')
    expect(opened.payload.customerName).toBe('Acme')
    expect(opened.restore).toBe(false)
    expect(store.getItem(rfqDraftKey(2))).toBeNull()
  })

  it('offers a newer draft and does not save it until it is kept', () => {
    const store = memoryStore()
    const saved = filledPayload()
    const newer = { ...saved, comments: 'typed after the save' }
    writeBrowserDraft(store, 2, newer, '2026-12-15T21:14:01.000Z', '2026-12-15T21:20:00.000Z')
    const opened = openRfqDraft(store, 2, saved, '2026-12-15T21:14:01.000Z')
    expect(opened.restore).toBe(true)
    expect(opened.payload.comments).toBe('typed after the save')
    const plan = planDraftWrite({
      loaded: true,
      restoreHold: true,
      payloadJson: JSON.stringify(opened.payload),
      baselineJson: JSON.stringify(opened.payload),
    })
    expect(plan.save).toBe(false)
  })

  it('refuses a blank save over a filled row unless it was cleared by hand', () => {
    const filled = filledPayload()
    const blank = emptyRfqPayload('Alex')
    expect(blocksBlankOverwrite(filled, blank, false)).toBe(true)
    expect(blocksBlankOverwrite(filled, blank, true)).toBe(false)
    expect(blocksBlankOverwrite(filled, filled, false)).toBe(false)
  })

  it('asks to replace the address only when a listed customer is picked', () => {
    expect(customerPickNeedsConfirm('A', 'Acme', ['Acme', 'Bravo'], true)).toBe(false)
    expect(customerPickNeedsConfirm('Acme', 'Acme', ['Acme'], true)).toBe(false)
    expect(customerPickNeedsConfirm('Bravo', 'Acme', ['Acme', 'Bravo'], true)).toBe(true)
    expect(customerPickNeedsConfirm('Bravo', 'Acme', ['Acme', 'Bravo'], false)).toBe(false)
  })
})
