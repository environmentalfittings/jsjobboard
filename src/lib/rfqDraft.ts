import { isValveBlank, normalizeRfqPayload } from './rfqForm'
import type { RfqPayload } from './salesForms'

export const NEW_RFQ_DRAFT_KEY = 'jsjb-sales-rfq-draft'

export type DraftStore = {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export type StoredRfqDraft = {
  payload: RfqPayload
  rowUpdatedAt: string | null
  draftedAt: string
}

export function rfqDraftKey(id: number | null): string {
  return id == null ? NEW_RFQ_DRAFT_KEY : `${NEW_RFQ_DRAFT_KEY}-${id}`
}

export function rfqHasEnteredWork(payload: RfqPayload): boolean {
  if (payload.customerName.trim()) return true
  return payload.valves.some((line) => !isValveBlank(line))
}

export function blocksBlankOverwrite(loaded: RfqPayload, next: RfqPayload, clearedByHand: boolean): boolean {
  if (clearedByHand) return false
  return rfqHasEnteredWork(loaded) && !rfqHasEnteredWork(next)
}

export function customerPickNeedsConfirm(name: string, currentName: string, knownNames: string[], addressLocked: boolean): boolean {
  if (!addressLocked || name.trim() === currentName.trim()) return false
  const key = name.trim().toLowerCase()
  if (!key) return false
  return knownNames.some((item) => item.trim().toLowerCase() === key)
}

export function readStoredRfqDraft(raw: string | null): StoredRfqDraft | null {
  if (!raw) return null
  try {
    const data = JSON.parse(raw) as Partial<StoredRfqDraft> | null
    if (!data || typeof data !== 'object' || typeof data.draftedAt !== 'string' || !data.payload || typeof data.payload !== 'object') return null
    return {
      payload: normalizeRfqPayload(data.payload),
      rowUpdatedAt: data.rowUpdatedAt == null ? null : String(data.rowUpdatedAt),
      draftedAt: data.draftedAt,
    }
  } catch {
    return null
  }
}

export function writeBrowserDraft(store: DraftStore, id: number | null, payload: RfqPayload, rowUpdatedAt: string | null, draftedAt = new Date().toISOString()): void {
  const body: StoredRfqDraft = { payload, rowUpdatedAt, draftedAt }
  store.setItem(rfqDraftKey(id), JSON.stringify(body))
}

export function clearBrowserDraft(store: DraftStore, id: number | null): void {
  store.removeItem(rfqDraftKey(id))
}

export function moveNewDraftToId(store: DraftStore, id: number, payload: RfqPayload, rowUpdatedAt: string | null, draftedAt = new Date().toISOString()): void {
  writeBrowserDraft(store, id, payload, rowUpdatedAt, draftedAt)
  clearBrowserDraft(store, null)
}

export function finishSuccessfulSave(store: DraftStore, id: number, payload: RfqPayload, rowUpdatedAt: string): void {
  moveNewDraftToId(store, id, payload, rowUpdatedAt, rowUpdatedAt)
  clearBrowserDraft(store, id)
  clearBrowserDraft(store, null)
}

export function openRfqDraft(store: DraftStore, id: number, rowPayload: RfqPayload, rowUpdatedAt: string): { payload: RfqPayload; restore: boolean } {
  const row = normalizeRfqPayload(rowPayload)
  const raw = store.getItem(rfqDraftKey(id))
  const stored = readStoredRfqDraft(raw)
  const drop = () => {
    clearBrowserDraft(store, id)
    return { payload: row, restore: false }
  }
  if (!stored) return raw ? drop() : { payload: row, restore: false }
  if (stored.rowUpdatedAt !== rowUpdatedAt) return drop()
  if (!(stored.draftedAt > rowUpdatedAt)) return drop()
  if (JSON.stringify(stored.payload) === JSON.stringify(row)) return drop()
  if (blocksBlankOverwrite(row, stored.payload, false)) return drop()
  return { payload: stored.payload, restore: true }
}

export function planDraftWrite(input: { loaded: boolean; restoreHold: boolean; payloadJson: string; baselineJson: string | null }): { write: boolean; save: boolean } {
  if (!input.loaded || input.baselineJson == null) return { write: false, save: false }
  if (input.payloadJson === input.baselineJson) return { write: false, save: false }
  return { write: true, save: !input.restoreHold }
}
