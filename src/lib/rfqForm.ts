import { laborKey } from './rfqEstimate'
import { applyAutomaticValues, newLineId, type RfqActuatorLine, type RfqEstimate, type RfqHourFields, type RfqPartLine, type RfqPayload, type RfqQuoteValve, type RfqTrip, type RfqValveEstimate, type RfqValveLine } from './rfqShared'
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
  qty: 'Use 0 if the line is there only for information.',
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

export function partsRequestWarning(payload: RfqPayload): boolean {
  const lines = [...payload.quoteValves, ...payload.actuators, ...payload.parts]
  return lines.some((line) => {
    const qty = line.qty.trim()
    return qty !== '' && qty !== '0'
  })
}

export function shippingWarning(payload: RfqPayload): boolean {
  const site = payload.siteName.trim()
  const customer = payload.customerName.trim()
  return Boolean(site && customer && site.toLowerCase() !== customer.toLowerCase())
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
  return JOB_LABELS.filter(([key]) => !String(payload[key] ?? '').trim()).map(([key, label]) => ({
    id: `rfq-${key}`,
    label,
  }))
}

export function submitBlockers(payload: RfqPayload): string[] {
  const missing: string[] = []
  if (!payload.customerName.trim()) missing.push('Customer')
  if (!payload.jobType.trim()) missing.push('Job type')
  return missing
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
