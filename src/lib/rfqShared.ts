// Shared with the field app. This file imports nothing from the job board.

export const PAYLOAD_VERSION = 1

export type RfqValveLine = {
  plantId: string
  size: string
  valveClass: string
  type: string
  oem: string
  model: string
  serial: string
  application: string
  system: string
  unit: string
  partsBy: string
  workScope: string
  bonnetType: string
  bodyMaterial: string
  setPressure: string
  capacity: string
  asmeStamp: string
  springNumber: string
  springRange: string
  actOem: string
  actModel: string
  actSize: string
  actSerial: string
  id?: string
  shopWo?: string
  touched?: string[]
}

export type RfqQuoteValve = {
  plantId: string
  qty: string
  tagPic: string
  oem: string
  preferredBrand: string
  size: string
  valveClass: string
  type: string
  endType: string
  schedule: string
  manualAuto: string
  details: string
  serviceType: string
  id?: string
  touched?: string[]
}

export type RfqActuatorLine = {
  plantId: string
  qty: string
  tagPic: string
  oem: string
  preferredBrand: string
  sizeModel: string
  type: string
  acDc: string
  systemTemp: string
  systemPres: string
  feedback: string
  failMode: string
  seconds: string
  stem: string
  id?: string
  touched?: string[]
}

export type RfqPartLine = {
  plantId: string
  qty: string
  tagPic: string
  oem: string
  preferredBrand: string
  description: string
  size: string
  oemPartNumber: string
  details: string
  customerPartNumber: string
  rma: string
  id?: string
  shopWo?: string
  touched?: string[]
}

export type RfqHourFields = {
  disassemble: string
  machine: string
  shopRepair: string
  fieldRepair: string
  assemble: string
  actuator: string
}

export type RfqTrip = {
  id: string
  startDate: string
  crew: string
  hoursPerDay: string
  days: string
  supervisors: string
  standbyDays: string
  flightHours: string
  dayFlags: Array<'' | 'OT' | 'HOL'>
  dayAdjust: string[]
}

export type RfqValveEstimate = {
  lineId: string
  estimateAs: string
  estimateAsTouched?: boolean
  hours: RfqHourFields
  lockedHours: string[]
  tooling: string
  toolPn: string
}

export type RfqEstimate = {
  jsQuote: string
  fieldWo: string
  hoursToSite: string
  milesToSite: string
  mobileShop: '' | 'yes' | 'no'
  existingPartsOrder: string
  runners: string
  trainingHoursPerTech: string
  coordinatorNotes: string
  trips: RfqTrip[]
  valves: RfqValveEstimate[]
  tripsTouched: boolean
  hoursToSiteTouched?: boolean
  milesToSiteTouched?: boolean
}

export type RfqPayload = {
  payloadVersion: number
  firstDay: string
  firstTime: string
  lastDay: string
  lastTime: string
  requiredQuoteDate: string
  outageStart: string
  outageStop: string
  oldParts: string
  rep: string
  competitivePricing: string
  billing: string
  customerName: string
  accountManager: string
  siteName: string
  street: string
  city: string
  state: string
  zip: string
  contactName: string
  jobTitle: string
  email: string
  phone: string
  partsDelivery: string
  safetyHours: string
  screening: string
  preVisit: string
  specialEquipment: string
  jobType: string
  crane: string
  scaffold: string
  rigPoints: string
  machining: string
  calibrations: string
  valves: RfqValveLine[]
  partsRequestedDelivery: string
  partsRep: string
  partsCompetitive: string
  needQuoteBy: string
  quoteValves: RfqQuoteValve[]
  actuators: RfqActuatorLine[]
  quoteTrim: string
  quoteTrimKit: string
  parts: RfqPartLine[]
  knownIssues: string
  comments: string
  quoteNotes: string
  partsComments: string
  submittedBy: string
  dateSubmitted: string
  /** Short name for the list, search, and reports. Optional. */
  opportunityTitle?: string
  locked?: string[]
  hoursToSite?: string
  milesToSite?: string
  estimate?: RfqEstimate | null
}

export const RFQ_SIZES = [
  '0.25', '0.375', '0.5', '0.75', '1', '1.5', '2', '2.5', '3', '4', '5', '6', '8', '10',
  '12', '14', '16', '18', '20', '22', '24', '30', '32', '36', '42', '48', '54', '60',
]
export const RFQ_CLASSES = ['150', '300', '600', '900', '1500', '2500', '4500']
export const RFQ_VALVE_TYPE_OPTIONS = [
  'ARC', 'Ball', 'Butterfly', 'Check Lift/Swing', 'Check Tilt', 'Control', 'Desuperheater',
  'Gate', 'Gate Expanding', 'Gate Twin Seal', 'Globe', 'Orbit', 'SRV', 'Stop Check',
  'Hyd Cyl', 'Misc', 'Labor', 'Act Diaph', 'Act Hydr', 'Act Manual', 'Act Piston',
]

export function todayIsoDate(): string {
  const now = new Date()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${now.getFullYear()}-${month}-${day}`
}

export function addDaysIso(isoDate: string, days: number): string {
  if (!isoDate) return ''
  const date = new Date(`${isoDate}T00:00:00`)
  if (Number.isNaN(date.getTime())) return ''
  date.setDate(date.getDate() + days)
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

export function isFieldJobType(jobType: string): boolean {
  return jobType === 'Field Repair' || jobType === 'Field + Shop'
}

export const PARTS_JOB_TYPES = ['Parts (buy)', 'Parts (make)'] as const
export const REPAIR_JOB_TYPES = ['Field Repair', 'Shop Repair', 'Field + Shop', 'Inspect at JS'] as const

const PARTS_SKIPPED_FIELDS = new Set([
  'firstDay', 'oldParts', 'safetyHours', 'screening', 'preVisit',
  'crane', 'scaffold', 'rigPoints', 'machining', 'calibrations',
])

/**
 * Questions the job page, the blank checklist, and Submit ask.
 * The field app copies this file and uses the same list.
 * Parts jobs skip site-work questions. Field Repair skips parts delivery.
 */
export function jobFieldApplies(jobType: string, field: string): boolean {
  if ((PARTS_JOB_TYPES as readonly string[]).includes(jobType) && PARTS_SKIPPED_FIELDS.has(field)) return false
  if (jobType === 'Field Repair' && field === 'partsDelivery') return false
  return true
}

export function newLineId(): string {
  return crypto.randomUUID()
}

export function emptyValveLine(): RfqValveLine {
  return {
    id: newLineId(),
    plantId: '', size: '', valveClass: '', type: '', oem: '', model: '', serial: '',
    application: '', system: '', unit: '', partsBy: '', workScope: '', bonnetType: '',
    bodyMaterial: '', setPressure: '', capacity: '', asmeStamp: '', springNumber: '',
    springRange: '', actOem: '', actModel: '', actSize: '', actSerial: '',
    shopWo: '', touched: [],
  }
}

export function emptyQuoteValve(): RfqQuoteValve {
  return {
    id: newLineId(),
    plantId: '', qty: '', tagPic: '', oem: '', preferredBrand: '', size: '', valveClass: '',
    type: '', endType: '', schedule: '', manualAuto: '', details: '', serviceType: '',
    touched: [],
  }
}

export function emptyActuatorLine(): RfqActuatorLine {
  return {
    id: newLineId(),
    plantId: '', qty: '', tagPic: '', oem: '', preferredBrand: '', sizeModel: '', type: '',
    acDc: '', systemTemp: '', systemPres: '', feedback: '', failMode: '', seconds: '', stem: '',
    touched: [],
  }
}

export function emptyPartLine(): RfqPartLine {
  return {
    id: newLineId(),
    plantId: '', qty: '', tagPic: '', oem: '', preferredBrand: '', description: '', size: '',
    oemPartNumber: '', details: '', customerPartNumber: '', rma: '',
    shopWo: '', touched: [],
  }
}

export function emptyRfqPayload(submittedBy = ''): RfqPayload {
  const dateSubmitted = todayIsoDate()
  return {
    payloadVersion: PAYLOAD_VERSION,
    firstDay: '', firstTime: '', lastDay: '', lastTime: '',
    requiredQuoteDate: addDaysIso(dateSubmitted, 7),
    outageStart: '', outageStop: '', oldParts: '', rep: '', competitivePricing: '',
    billing: '', customerName: '', accountManager: '', siteName: '', street: '', city: '',
    state: '', zip: '', contactName: '', jobTitle: '', email: '', phone: '', partsDelivery: '',
    safetyHours: '', screening: '', preVisit: '', specialEquipment: '', jobType: '',
    crane: '', scaffold: '', rigPoints: '', machining: '', calibrations: '',
    valves: [],
    partsRequestedDelivery: '', partsRep: '', partsCompetitive: '', needQuoteBy: '',
    quoteValves: [],
    actuators: [],
    quoteTrim: '', quoteTrimKit: '',
    parts: [],
    knownIssues: '', comments: '', quoteNotes: '', partsComments: '',
    submittedBy, dateSubmitted,
    opportunityTitle: '',
    locked: [],
    hoursToSite: '',
    milesToSite: '',
    estimate: null,
  }
}

/** Fields that follow their source until the user types over them. */
export function applyAutomaticValues(payload: RfqPayload): RfqPayload {
  const locked = new Set(payload.locked ?? [])
  const next: RfqPayload = { ...payload, payloadVersion: payload.payloadVersion || PAYLOAD_VERSION, locked: [...locked] }
  const set = (key: keyof RfqPayload, value: string) => {
    if (locked.has(key)) return
    ;(next as Record<string, unknown>)[key] = value
  }
  set('requiredQuoteDate', addDaysIso(next.dateSubmitted, 7))
  set('siteName', next.customerName)
  set('partsRequestedDelivery', next.lastDay)
  set('partsRep', next.rep)
  set('partsCompetitive', next.competitivePricing)
  set('needQuoteBy', next.requiredQuoteDate || '')
  if (next.jobType) {
    if (isFieldJobType(next.jobType)) {
      for (const key of ['billing', 'safetyHours', 'screening', 'preVisit', 'specialEquipment', 'crane', 'scaffold', 'rigPoints', 'machining', 'calibrations'] as const) {
        set(key, '')
      }
    } else {
      set('billing', 'Fixed')
      set('safetyHours', '0')
      set('screening', 'NONE')
      set('preVisit', 'N/A')
      set('specialEquipment', 'N/A')
      set('crane', 'N/A')
      set('scaffold', 'N/A')
      set('rigPoints', 'N/A')
      set('machining', next.jobType === 'Shop Repair' ? 'JS shop' : 'N/A')
      set('calibrations', next.jobType === 'Shop Repair' ? '' : 'N/A')
    }
    set('partsDelivery', next.jobType === 'Parts (buy)' ? '' : 'N/A')
  }
  return next
}
