export const NOT_SAVED = 'Not saved. You may not have permission.'

export function saveRefusal(data: unknown, error: { message: string } | null | undefined): string | null {
  if (error?.message) return error.message
  if (data == null) return NOT_SAVED
  if (Array.isArray(data) && data.length === 0) return NOT_SAVED
  return null
}

export function createSaveLane() {
  let tail: Promise<unknown> = Promise.resolve()
  return function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = tail.then(task, task)
    tail = run.then(() => undefined, () => undefined)
    return run
  }
}

/** Part and quote quantities. Empty is allowed until the line has other details. */
export function quantityError(value: string, required = false): string | null {
  const trimmed = value.trim()
  if (!trimmed) return required ? 'Enter a whole number, 1 or more.' : null
  if (!/^[1-9]\d*$/.test(trimmed)) return 'Enter a whole number, 1 or more.'
  return null
}

/** Hours, rates, costs, prices, and miles. Empty is allowed. */
export function nonNegativeError(value: string): string | null {
  const trimmed = value.trim()
  if (!trimmed) return null
  if (!/^\d+(\.\d+)?$/.test(trimmed)) return 'Enter a number, 0 or more.'
  return null
}

export function parseSetupNumber(text: string): { value: number | null; error: string | null } {
  const trimmed = text.trim()
  if (!trimmed) return { value: null, error: null }
  if (!/^\d+(\.\d+)?$/.test(trimmed)) return { value: null, error: 'Enter a number, zero or greater.' }
  const value = Number(trimmed)
  if (!Number.isFinite(value) || value < 0) return { value: null, error: 'Enter a number, zero or greater.' }
  return { value, error: null }
}

export function keptFormStatus(current: string, requested?: string): string {
  const wanted = requested ?? current
  if (current !== 'draft' && wanted === 'draft') return current
  return wanted
}

export function numberAsTyped(raw: unknown): string {
  if (raw == null || raw === '') return ''
  return String(raw)
}

function compactName(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '')
}

function editDistance(left: string, right: string): number {
  const row = Array.from({ length: right.length + 1 }, (_, index) => index)
  for (let i = 1; i <= left.length; i += 1) {
    let previous = row[0]
    row[0] = i
    for (let j = 1; j <= right.length; j += 1) {
      const current = row[j]
      const cost = left[i - 1] === right[j - 1] ? 0 : 1
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + cost)
      previous = current
    }
  }
  return row[right.length]
}

export function closeCustomerMatch(name: string, existing: string[]): string | null {
  const key = compactName(name)
  if (!key) return null
  let best: { name: string; distance: number } | null = null
  for (const item of existing) {
    const other = compactName(item)
    if (!other || other === key) continue
    if (other.includes(key) || key.includes(other)) return item
    if (Math.abs(other.length - key.length) > 2) continue
    const distance = editDistance(key, other)
    const limit = Math.max(key.length, other.length) <= 6 ? 1 : 2
    if (distance <= limit && (!best || distance < best.distance)) best = { name: item, distance }
  }
  return best?.name ?? null
}
