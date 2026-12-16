import { calculateEstimate, laborBalance, laborKey, type Trip } from './rfqEstimate'
import { nonNegativeError, quantityError } from './rfqSave'
import { applyAutomaticValues, jobFieldApplies, newLineId, PARTS_JOB_TYPES, REPAIR_JOB_TYPES, type RfqActuatorLine, type RfqEstimate, type RfqHourFields, type RfqPartLine, type RfqPayload, type RfqQuoteValve, type RfqTrip, type RfqValveEstimate, type RfqValveLine } from './rfqShared'
import {
  emptyActuatorLine,
  emptyPartLine,
  emptyQuoteValve,
  emptyRfqPayload,
  emptyValveLine,
} from './salesForms'

export const VALVE_CAP = 200

export const RFQ_HELP = {
  plantId: 'Just the PID number. Be exact and consistent.',
  size: 'The valve size, not the pipe size. Actuator size goes in the actuator fields.',
  identity: 'The valve, not the actuator.',
  unit: "Match how this customer's units are already written.",
  unknown: 'Leave blank if unknown. N/A means not applicable, not "I don\'t know".',
  billing: 'Every job is Fixed unless the customer demands T&M.',
  siteRole: 'Customer is the normal choice. Choose JS only if we are hiring or supplying it.',
  partsBy: 'JS = we provide all required parts. Cust = customer has spares. Notes = explain below.',
  calibrations: 'Calibrate = check stroke and run autocal. Tune w/ I&C = stay for in-depth calibration and startup. Customer = do not touch positioners.',
  qty: 'Whole number, 1 or more.',
} as const

const ADDRESS_KEYS = [
  'siteName', 'street', 'city', 'state', 'zip', 'contactName', 'jobTitle', 'email', 'phone',
  'accountManager', 'hoursToSite', 'milesToSite',
] as const

export const ADDRESS_LOCK_KEYS: string[] = [...ADDRESS_KEYS]

const JOB_DEFAULT_KEYS = [
  'billing', 'safetyHours', 'screening', 'preVisit', 'specialEquipment',
  'crane', 'scaffold', 'rigPoints', 'machining', 'calibrations', 'partsDelivery',
] as const

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

export function emptyTrip(): RfqTrip {
  return {
    id: newLineId(),
    startDate: '',
    crew: '2',
    hoursPerDay: '10',
    days: '1',
    supervisors: '1',
    standbyDays: '0',
    flightHours: '',
    dayFlags: [],
    dayAdjust: [],
  }
}

export function emptyEstimate(): RfqEstimate {
  return {
    jsQuote: '', fieldWo: '', hoursToSite: '', milesToSite: '', mobileShop: '',
    existingPartsOrder: '', runners: '0', trainingHoursPerTech: '0', coordinatorNotes: '',
    trips: [], valves: [], tripsTouched: false,
  }
}

function withLineId<T extends { id?: string; touched?: string[] }>(line: T, blank: T): T {
  return { ...blank, ...line, id: line.id || newLineId(), touched: Array.isArray(line.touched) ? line.touched : [] }
}

export function isValveBlank(line: RfqValveLine): boolean {
  return valveFieldEntries(line).every(([, value]) => !value.trim())
}

export function valveFieldEntries(line: RfqValveLine): Array<[string, string]> {
  return [
    ['plantId', line.plantId], ['size', line.size], ['valveClass', line.valveClass], ['type', line.type],
    ['oem', line.oem], ['model', line.model], ['serial', line.serial], ['application', line.application],
    ['system', line.system], ['unit', line.unit], ['partsBy', line.partsBy], ['workScope', line.workScope],
    ['bonnetType', line.bonnetType], ['bodyMaterial', line.bodyMaterial], ['setPressure', line.setPressure],
    ['capacity', line.capacity], ['asmeStamp', line.asmeStamp], ['springNumber', line.springNumber],
    ['springRange', line.springRange], ['actOem', line.actOem], ['actModel', line.actModel],
    ['actSize', line.actSize], ['actSerial', line.actSerial], ['shopWo', line.shopWo ?? ''],
  ]
}

export const VALVE_COUNTED_FIELDS = [
  'plantId', 'size', 'valveClass', 'type', 'oem', 'model', 'serial',
  'application', 'system', 'unit', 'partsBy', 'workScope',
] as const

export function valveBlankCount(line: RfqValveLine): number {
  return VALVE_COUNTED_FIELDS.filter((key) => !line[key].trim()).length
}

export function valveSummary(line: RfqValveLine): string {
  const sizeClass = [
    line.size.trim() ? `${line.size.trim()} in` : '',
    line.valveClass.trim() ? `${line.valveClass.trim()} class` : '',
    line.type.trim(),
  ].filter(Boolean).join(' ')
  const bits = [line.plantId.trim(), sizeClass, line.oem.trim()].filter(Boolean)
  return bits.join(', ') || 'New valve'
}

export function applyRfqDerived(payload: RfqPayload): RfqPayload {
  return applyAutomaticValues(payload)
}

export function normalizeRfqPayload(raw: unknown): RfqPayload {
  const source = raw && typeof raw === 'object' ? raw as Partial<RfqPayload> : {}
  const hadLocked = Array.isArray(source.locked)
  const base = emptyRfqPayload(text(source.submittedBy))
  const merged: RfqPayload = {
    ...base,
    ...source,
    valves: Array.isArray(source.valves) ? source.valves.map((line) => withLineId(line, emptyValveLine())) : [],
    quoteValves: Array.isArray(source.quoteValves) ? source.quoteValves.map((line) => withLineId(line, emptyQuoteValve())) : [],
    actuators: Array.isArray(source.actuators) ? source.actuators.map((line) => withLineId(line, emptyActuatorLine())) : [],
    parts: Array.isArray(source.parts) ? source.parts.map((line) => withLineId(line, emptyPartLine())) : [],
    locked: hadLocked ? source.locked : undefined,
    estimate: source.estimate ? { ...emptyEstimate(), ...source.estimate, trips: source.estimate.trips ?? [], valves: source.estimate.valves ?? [] } : null,
  }
  if (!hadLocked) {
    const inferred: string[] = []
    for (const key of Object.keys(base) as Array<keyof RfqPayload>) {
      if (key === 'locked' || key === 'valves' || key === 'quoteValves' || key === 'actuators' || key === 'parts' || key === 'estimate') continue
      const value = source[key]
      if (typeof value === 'string' && value.trim()) inferred.push(key)
    }
    for (const key of JOB_DEFAULT_KEYS) {
      if (typeof source[key] === 'string' && source[key].trim()) inferred.push(key)
    }
    merged.locked = [...new Set(inferred)]
  }
  return applyRfqDerived(merged)
}

export function setPayloadField(payload: RfqPayload, key: keyof RfqPayload, value: string): RfqPayload {
  const locked = new Set(payload.locked ?? [])
  locked.add(key)
  const next = { ...payload, [key]: value, locked: [...locked] }
  return applyRfqDerived(next)
}

export function unlockAddress(payload: RfqPayload): RfqPayload {
  return {
    ...payload,
    locked: (payload.locked ?? []).filter((key) => !ADDRESS_KEYS.includes(key as typeof ADDRESS_KEYS[number])),
  }
}

export type CustomerFill = {
  accountManager?: string
  street?: string
  city?: string
  state?: string
  zip?: string
  contactName?: string
  jobTitle?: string
  email?: string
  phone?: string
  hoursToSite?: string
  milesToSite?: string
}

export function applyCustomerFill(payload: RfqPayload, fill: CustomerFill): RfqPayload {
  const locked = new Set(payload.locked ?? [])
  const next: RfqPayload = { ...payload }
  let changed = false
  for (const [key, value] of Object.entries(fill) as Array<[keyof CustomerFill, string | undefined]>) {
    if (!value || locked.has(key)) continue
    if (next[key] === value) continue
    ;(next as Record<string, unknown>)[key] = value
    changed = true
  }
  return changed ? next : payload
}

const CUSTOMER_FILL_KEYS = [
  'siteName', 'street', 'city', 'state', 'zip', 'contactName', 'jobTitle', 'email', 'phone',
  'accountManager', 'hoursToSite', 'milesToSite',
] as const
const SITE_FILL_KEYS = ['street', 'city', 'state', 'zip', 'hoursToSite', 'milesToSite'] as const
const CONTACT_FILL_KEYS = ['jobTitle', 'email', 'phone'] as const

function refillKeys(payload: RfqPayload, keys: readonly (keyof RfqPayload)[], fill: Record<string, string | undefined>): RfqPayload {
  const locked = new Set(payload.locked ?? [])
  const next: RfqPayload = { ...payload }
  for (const key of keys) {
    if (locked.has(key)) continue
    const value = fill[key] ?? ''
    ;(next as Record<string, unknown>)[key] = value
  }
  return next
}

export function refillCustomer(payload: RfqPayload, fill: CustomerFill): RfqPayload {
  return refillKeys(payload, CUSTOMER_FILL_KEYS, fill)
}

export function refillSite(payload: RfqPayload, fill: Pick<CustomerFill, 'street' | 'city' | 'state' | 'zip' | 'hoursToSite' | 'milesToSite'>): RfqPayload {
  return refillKeys(payload, SITE_FILL_KEYS, fill)
}

export function refillContact(payload: RfqPayload, fill: Pick<CustomerFill, 'jobTitle' | 'email' | 'phone'>): RfqPayload {
  return refillKeys(payload, CONTACT_FILL_KEYS, fill)
}

export type HourStandard = {
  labor_key: string
  disassemble: number | string | null
  machine: number | string | null
  shop_repair: number | string | null
  field_repair: number | string | null
  assemble: number | string | null
  actuator: number | string | null
  tool_desc: string
  tool_pn: string
}

const HOUR_COLUMNS: Array<[keyof RfqHourFields, keyof HourStandard]> = [
  ['disassemble', 'disassemble'],
  ['machine', 'machine'],
  ['shopRepair', 'shop_repair'],
  ['fieldRepair', 'field_repair'],
  ['assemble', 'assemble'],
  ['actuator', 'actuator'],
]

export function estimateAsKey(type: string, size: string, valveClass: string, keys: string[]): string {
  let lookup = type
  if (type === 'Check Tilt') lookup = 'Check Tilting Disc'
  if (type === 'Desuperheater') lookup = 'Control DS'
  const key = laborKey(lookup, size, valveClass)
  return keys.includes(key) ? key : ''
}

function blankValveEstimate(lineId: string): RfqValveEstimate {
  return {
    lineId,
    estimateAs: '',
    hours: { disassemble: '', machine: '', shopRepair: '', fieldRepair: '', assemble: '', actuator: '' },
    lockedHours: [],
    tooling: '',
    toolPn: '',
  }
}

function applyStandard(row: RfqValveEstimate, standard: HourStandard | undefined): RfqValveEstimate {
  const hours = { ...row.hours }
  if (!standard) {
    for (const [field] of HOUR_COLUMNS) {
      if (!row.lockedHours.includes(field)) hours[field] = ''
    }
    return { ...row, estimateAs: '', hours }
  }
  for (const [field, column] of HOUR_COLUMNS) {
    if (row.lockedHours.includes(field)) continue
    const value = standard[column]
    hours[field] = value == null ? '' : String(value)
  }
  return {
    ...row,
    hours,
    tooling: row.tooling || standard.tool_desc,
    toolPn: row.toolPn || standard.tool_pn,
  }
}

export function syncEstimateDraft(payload: RfqPayload, standards: HourStandard[]): RfqPayload {
  const estimate: RfqEstimate = {
    ...(payload.estimate ?? emptyEstimate()),
    valves: (payload.estimate?.valves ?? []).map((row) => ({ ...row, hours: { ...row.hours }, lockedHours: [...row.lockedHours] })),
  }
  let changed = !payload.estimate
  if (!estimate.hoursToSiteTouched && estimate.hoursToSite !== (payload.hoursToSite ?? '')) {
    estimate.hoursToSite = payload.hoursToSite ?? ''
    changed = true
  }
  if (!estimate.milesToSiteTouched && estimate.milesToSite !== (payload.milesToSite ?? '')) {
    estimate.milesToSite = payload.milesToSite ?? ''
    changed = true
  }
  if (!estimate.tripsTouched && estimate.trips.length === 0 && payload.jobType && !shopOnlyJob(payload.jobType)) {
    const trip = emptyTrip()
    trip.startDate = payload.firstDay
    estimate.trips = [trip]
    changed = true
  }
  const keys = standards.map((row) => row.labor_key)
  const valves = payload.valves.filter((line) => line.id).map((line) => {
    const existing = estimate.valves.find((row) => row.lineId === line.id) ?? blankValveEstimate(line.id ?? '')
    if (!estimate.valves.some((row) => row.lineId === line.id)) changed = true
    if (existing.estimateAsTouched) return existing
    const guess = estimateAsKey(line.type, line.size, line.valveClass, keys)
    const standard = standards.find((row) => row.labor_key === guess)
    const next = applyStandard({ ...existing, estimateAs: guess }, standard)
    if (JSON.stringify(next) !== JSON.stringify(existing)) changed = true
    return next
  })
  if (valves.length !== estimate.valves.length) changed = true
  estimate.valves = valves
  if (!changed) return payload
  return { ...payload, estimate }
}

export function safetyHoursError(value: string): string | null {
  if (!value.trim()) return null
  const number = Number(value)
  if (!Number.isFinite(number) || number < 0 || number > 100) return 'Safety hours must be a number from 0 to 100.'
  return null
}

export function partsRequestCount(payload: RfqPayload): number {
  const lines = [...payload.quoteValves, ...payload.actuators, ...payload.parts]
  return lines.filter((line) => {
    const qty = line.qty.trim()
    return qty !== '' && qty !== '0'
  }).length
}

/** Grey note for Job and Estimate. Null when this RFQ has no parts request. */
export function partsRequestNote(count: number): string | null {
  if (count <= 0) return null
  return `Includes a parts request (${countLabel(count, 'line', 'lines')})`
}

export type AddressParts = { street: string; city: string; state: string; zip: string }

const ADDRESS_LABELS: Array<[keyof AddressParts, string]> = [
  ['street', 'Street'],
  ['city', 'City'],
  ['state', 'State'],
  ['zip', 'ZIP'],
]

function addressComplete(address: AddressParts): boolean {
  return ADDRESS_LABELS.every(([key]) => address[key].trim())
}

function addressStarted(address: AddressParts): boolean {
  return ADDRESS_LABELS.some(([key]) => address[key].trim())
}

function addressKey(address: AddressParts): string {
  return ADDRESS_LABELS.map(([key]) => address[key].trim().toLowerCase()).join('|')
}

export function missingAddressParts(address: AddressParts): string[] {
  return ADDRESS_LABELS.filter(([key]) => !address[key].trim()).map(([, label]) => label)
}

export type ShipToNotice =
  | { kind: 'none' }
  | { kind: 'missing'; missing: string[] }
  | { kind: 'different' }

/**
 * none: neither address has been started.
 * missing: the ship-to (or the billing address, when it is the ship-to) is started and still short a piece.
 * different: both addresses are complete and they do not match.
 * null: nothing to say (same address, or the address on file is present and the ship-to was left blank).
 */
export function shipToNotice(bill: AddressParts, ship: AddressParts, sameAsBilling = false): ShipToNotice | null {
  const shipAddress = sameAsBilling ? bill : ship
  const billOk = addressComplete(bill)
  const shipOk = addressComplete(shipAddress)
  if (billOk && shipOk) {
    if (sameAsBilling || addressKey(bill) === addressKey(shipAddress)) return null
    return { kind: 'different' }
  }
  if (addressStarted(shipAddress)) {
    const missing = missingAddressParts(shipAddress)
    if (missing.length) return { kind: 'missing', missing }
    return null
  }
  if (!addressStarted(bill)) return { kind: 'none' }
  return null
}

export const NO_ADDRESS_ON_FILE = 'No address on file for this customer. Add one with Edit address.'

export function shipToNote(notice: ShipToNotice | null, emptyText = NO_ADDRESS_ON_FILE): string | null {
  if (!notice) return null
  if (notice.kind === 'none') return emptyText
  if (notice.kind === 'missing') return `Ship-to address is missing: ${notice.missing.join(', ')}`
  return 'Shipping address is different'
}

const JOB_LABELS: Array<[keyof RfqPayload, string]> = [
  ['customerName', 'Customer'],
  ['siteName', 'Site'],
  ['contactName', 'Contact'],
  ['jobType', 'Job type'],
  ['firstDay', 'First day'],
  ['lastDay', 'Last day'],
  ['requiredQuoteDate', 'Required quote date'],
  ['rep', 'JS rep'],
  ['billing', 'Billing'],
  ['competitivePricing', 'Competitive pricing'],
  ['oldParts', 'Old parts'],
  ['partsDelivery', 'Parts delivery'],
  ['safetyHours', 'Safety hours'],
  ['screening', 'Screening'],
  ['preVisit', 'Pre-visit'],
  ['specialEquipment', 'Special equipment'],
  ['crane', 'Crane'],
  ['scaffold', 'Scaffold'],
  ['rigPoints', 'Rig points'],
  ['machining', 'Machining'],
  ['calibrations', 'Calibrations'],
  ['street', 'Street'],
  ['city', 'City'],
  ['state', 'State'],
  ['zip', 'ZIP'],
  ['email', 'Email'],
  ['phone', 'Phone'],
  ['submittedBy', 'Submitted by'],
]

export function jobBlanks(payload: RfqPayload): Array<{ id: string; label: string }> {
  return JOB_LABELS.filter(([key]) => jobFieldApplies(payload.jobType, key) && !String(payload[key] ?? '').trim()).map(([key, label]) => ({
    id: `rfq-${key}`,
    label,
  }))
}

function partLineFilled(line: { plantId?: string; qty?: string; oem?: string; description?: string; details?: string; oemPartNumber?: string; type?: string; size?: string; sizeModel?: string }): boolean {
  return [line.plantId, line.qty, line.oem, line.description, line.details, line.oemPartNumber, line.type, line.size, line.sizeModel].some((value) => (value ?? '').trim())
}

export function countPartLines(payload: RfqPayload): number {
  return [...payload.quoteValves, ...payload.actuators, ...payload.parts].filter(partLineFilled).length
}

export function countLabel(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`
}

export function rfqListSummary(payload: RfqPayload): string {
  const job = payload.jobType.trim()
  if ((PARTS_JOB_TYPES as readonly string[]).includes(job)) {
    return `${job} - ${countLabel(countPartLines(payload), 'part line', 'part lines')}`
  }
  const valves = payload.valves.filter((line) => !isValveBlank(line)).length
  const label = countLabel(valves, 'valve', 'valves')
  return job ? `${job} - ${label}` : label
}

export function submitBlockers(payload: RfqPayload): string[] {
  const missing: string[] = []
  const job = payload.jobType.trim()
  if (!payload.customerName.trim()) missing.push('Customer')
  if (!job) missing.push('Job type')
  if (!payload.requiredQuoteDate.trim()) missing.push('Required quote date')
  if ((PARTS_JOB_TYPES as readonly string[]).includes(job) && countPartLines(payload) === 0) missing.push('At least one part line')
  if ((REPAIR_JOB_TYPES as readonly string[]).includes(job) && !payload.valves.some((line) => !isValveBlank(line))) missing.push('At least one valve')
  return missing
}

function pushNumber(errors: string[], value: string | undefined, label: string) {
  const problem = nonNegativeError(value ?? '')
  if (problem) errors.push(`${label}: ${problem}`)
}

export function rfqValueErrors(payload: RfqPayload): string[] {
  const errors: string[] = []
  const safety = safetyHoursError(payload.safetyHours)
  if (jobFieldApplies(payload.jobType, 'safetyHours') && safety) errors.push(safety)
  if (jobFieldApplies(payload.jobType, 'firstDay')) pushNumber(errors, payload.hoursToSite, 'Hours to site')
  pushNumber(errors, payload.milesToSite, 'Miles to site')
  const checkQty = (value: string, label: string, line: Parameters<typeof partLineFilled>[0]) => {
    const problem = quantityError(value, partLineFilled({ ...line, qty: '' }))
    if (problem) errors.push(`${label}: ${problem}`)
  }
  payload.quoteValves.forEach((line, index) => checkQty(line.qty, `Quote valve ${index + 1} quantity`, line))
  payload.actuators.forEach((line, index) => checkQty(line.qty, `Actuator ${index + 1} quantity`, line))
  payload.parts.forEach((line, index) => checkQty(line.qty, `Part ${index + 1} quantity`, line))
  const estimate = payload.estimate
  if (estimate) {
    pushNumber(errors, estimate.hoursToSite, 'Hours to site')
    pushNumber(errors, estimate.milesToSite, 'Miles to site')
    pushNumber(errors, estimate.runners, 'Runners')
    pushNumber(errors, estimate.trainingHoursPerTech, 'Training hours')
    estimate.trips.forEach((trip, index) => {
      pushNumber(errors, trip.crew, `Trip ${index + 1} crew`)
      pushNumber(errors, trip.hoursPerDay, `Trip ${index + 1} hours per day`)
      pushNumber(errors, trip.days, `Trip ${index + 1} days`)
      pushNumber(errors, trip.supervisors, `Trip ${index + 1} supervisors`)
      pushNumber(errors, trip.standbyDays, `Trip ${index + 1} standby days`)
      pushNumber(errors, trip.flightHours, `Trip ${index + 1} flight hours`)
    })
    estimate.valves.forEach((row) => {
      for (const [field, value] of Object.entries(row.hours)) pushNumber(errors, value, field)
    })
  }
  return errors
}

export function crewShortHours(payload: RfqPayload): number {
  const estimate = payload.estimate
  if (!estimate || estimate.trips.length === 0) return 0
  const num = (value: string) => {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : 0
  }
  const trips: Trip[] = estimate.trips.map((trip) => {
    const days = Math.min(28, Math.max(0, Math.round(num(trip.days))))
    const dayOverrides: Trip['dayOverrides'] = {}
    for (let index = 0; index < days; index += 1) {
      const flag = trip.dayFlags[index] ?? ''
      const adjust = num(trip.dayAdjust[index] ?? '')
      if (flag || adjust) dayOverrides[index] = { flag, adjust }
    }
    return {
      startDate: trip.startDate,
      crew: num(trip.crew),
      hoursPerDay: num(trip.hoursPerDay),
      days,
      supervisors: num(trip.supervisors),
      standbyDays: num(trip.standbyDays),
      dayOverrides,
    }
  })
  const result = calculateEstimate({
    trips,
    hoursToSite: num(estimate.hoursToSite),
    milesToSite: num(estimate.milesToSite),
    runners: num(estimate.runners),
    trainingHoursPerTech: num(estimate.trainingHoursPerTech),
    mobileShop: estimate.mobileShop === 'yes',
    siteShopAvailable: payload.machining === 'Site Shop Available',
    valves: estimate.valves.map((row) => ({
      hours: {
        disassemble: num(row.hours.disassemble),
        machine: num(row.hours.machine),
        shopRepair: num(row.hours.shopRepair),
        fieldRepair: num(row.hours.fieldRepair),
        assemble: num(row.hours.assemble),
        actuator: num(row.hours.actuator),
      },
      partsCost: 0,
    })),
    partsMargin: 0,
  })
  return laborBalance(result).shortBy
}

export function parseValvePaste(text: string): RfqValveLine[] {
  const keys = ['plantId', 'size', 'valveClass', 'type', 'oem', 'model', 'serial', 'application', 'system', 'unit', 'partsBy', 'workScope'] as const
  return text.split(/\r?\n/).map((row) => row.split('\t')).filter((cols) => cols.some((col) => col.trim())).slice(0, VALVE_CAP).map((cols) => {
    const line = emptyValveLine()
    keys.forEach((key, index) => {
      line[key] = (cols[index] ?? '').trim()
    })
    return line
  })
}

export function addPastedValves(payload: RfqPayload, lines: RfqValveLine[]): RfqPayload {
  const valves = payload.valves.map((line) => ({ ...line }))
  for (const line of lines) {
    if (valves.length >= VALVE_CAP && !valves.some(isValveBlank)) break
    const emptyAt = valves.findIndex(isValveBlank)
    if (emptyAt >= 0) valves[emptyAt] = line
    else if (valves.length < VALVE_CAP) valves.push(line)
  }
  return { ...payload, valves }
}

export function copyValveLine(line: RfqValveLine): RfqValveLine {
  return {
    ...line,
    id: newLineId(),
    plantId: '',
    serial: '',
    touched: (line.touched ?? []).filter((key) => key !== 'plantId' && key !== 'serial'),
  }
}

export function copyValvesOntoRfq(payload: RfqPayload, picked: RfqValveLine[]): { payload: RfqPayload; added: number; skipped: number } {
  const valves = payload.valves.map((line) => ({ ...line }))
  const seen = new Set(valves.map((line) => line.plantId.trim().toLowerCase()).filter(Boolean))
  let added = 0
  let skipped = 0
  for (const source of picked) {
    const pid = source.plantId.trim().toLowerCase()
    if (pid && seen.has(pid)) {
      skipped += 1
      continue
    }
    if (valves.length >= VALVE_CAP && !valves.some(isValveBlank)) break
    const copy = { ...emptyValveLine(), ...source, id: newLineId(), touched: [] }
    const emptyAt = valves.findIndex(isValveBlank)
    if (emptyAt >= 0) valves[emptyAt] = copy
    else valves.push(copy)
    if (pid) seen.add(pid)
    added += 1
  }
  return { payload: { ...payload, valves }, added, skipped }
}

function touchLine<T extends { touched?: string[]; oem?: string; preferredBrand?: string }>(line: T, key: string, value: string): T {
  const touched = new Set(line.touched ?? [])
  touched.add(key)
  const next = { ...line, [key]: value, touched: [...touched] }
  if (key === 'oem' && !touched.has('preferredBrand') && 'preferredBrand' in next) {
    next.preferredBrand = value
  }
  return next
}

export function setQuoteField(line: RfqQuoteValve, key: keyof RfqQuoteValve, value: string): RfqQuoteValve {
  return touchLine(line, key, value)
}
export function setActuatorField(line: RfqActuatorLine, key: keyof RfqActuatorLine, value: string): RfqActuatorLine {
  return touchLine(line, key, value)
}
export function setPartField(line: RfqPartLine, key: keyof RfqPartLine, value: string): RfqPartLine {
  return touchLine(line, key, value)
}

export function fillFromServiceValve<T extends { touched?: string[]; plantId: string; oem?: string; preferredBrand?: string; rma?: string }>(
  line: T,
  valve: RfqValveLine | undefined,
  kind: 'quote' | 'actuator' | 'part',
): T {
  if (!valve) return line
  const touched = new Set(line.touched ?? [])
  const next = { ...line }
  const set = (key: string, value: string) => {
    if (touched.has(key) || !value) return
    ;(next as Record<string, unknown>)[key] = value
  }
  if (kind === 'quote') {
    set('oem', valve.oem)
    set('size', valve.size)
    set('valveClass', valve.valveClass)
    set('type', valve.type)
    const details = [valve.model, valve.serial].filter((part) => part.trim()).join(', ')
    set('details', details)
    set('preferredBrand', valve.oem)
  } else if (kind === 'actuator') {
    set('oem', valve.actOem)
    const sizeModel = [valve.actModel, valve.actSize].filter((part) => part.trim()).join(', ')
    set('sizeModel', sizeModel)
    set('preferredBrand', valve.actOem || valve.oem)
  } else {
    set('oem', valve.oem)
    set('size', valve.size)
    const details = [valve.serial, valve.model, valve.application].filter((part) => part.trim()).join(' ')
    set('details', details)
    set('preferredBrand', valve.oem)
    next.rma = valve.shopWo ?? ''
  }
  return next
}

export function markTagPhotos(payload: RfqPayload, plantId: string): RfqPayload {
  const pid = plantId.trim().toLowerCase()
  if (!pid) return payload
  const apply = <T extends { plantId: string; tagPic: string; touched?: string[] }>(line: T): T => {
    if (line.plantId.trim().toLowerCase() !== pid) return line
    if ((line.touched ?? []).includes('tagPic')) return line
    return { ...line, tagPic: 'Yes' }
  }
  return {
    ...payload,
    quoteValves: payload.quoteValves.map(apply),
    actuators: payload.actuators.map(apply),
    parts: payload.parts.map(apply),
  }
}

export function retargetCopiedPayload(payload: RfqPayload): RfqPayload {
  const map = new Map<string, string>()
  const valves = payload.valves.map((line) => {
    const id = newLineId()
    if (line.id) map.set(line.id, id)
    return { ...line, id }
  })
  const estimate = payload.estimate
    ? {
        ...payload.estimate,
        valves: payload.estimate.valves.map((row) => ({ ...row, lineId: map.get(row.lineId) ?? row.lineId })),
      }
    : null
  return { ...payload, valves, estimate }
}

export function shopOnlyJob(jobType: string): boolean {
  return jobType === 'Shop Repair' || jobType === 'Inspect at JS'
}

export function workDayCount(firstDay: string, lastDay: string): number | null {
  if (!firstDay || !lastDay) return null
  const start = new Date(`${firstDay}T12:00:00`)
  const end = new Date(`${lastDay}T12:00:00`)
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return null
  return Math.round((end.getTime() - start.getTime()) / 86400000) + 1
}

export function formatWhen(iso: string | null | undefined): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

export function submitterLabel(pickListName: string, recordedName: string): string {
  const pick = pickListName.trim()
  const recorded = recordedName.trim()
  if (pick && recorded && pick.toLowerCase() !== recorded.toLowerCase()) return `${pick}, for ${recorded}`
  return recorded || pick
}

export function withCurrentOption(options: string[], current: string): string[] {
  const value = current.trim()
  if (!value) return options
  if (options.some((option) => option.toLowerCase() === value.toLowerCase())) return options
  return [value, ...options]
}
