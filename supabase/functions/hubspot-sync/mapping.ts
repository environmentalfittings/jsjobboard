// RFQ to HubSpot ticket mapping. Pure code: no Deno, no network, so vitest can run it.

export type Line = Record<string, unknown>
export type RfqPayloadLike = Record<string, unknown> & {
  valves?: Line[]
  quoteValves?: Line[]
  actuators?: Line[]
  parts?: Line[]
  estimate?: { jsQuote?: string } | null
}

export type RfqForForm = {
  id: number
  rfqNumber: string
  title: string
  status: string
  source: string
  submittedBy: string
  payload: RfqPayloadLike
  /** Price to quote from the estimate. Null when it is blank. */
  priceToQuote: number | null
}

export const PROPERTY_GROUP = { name: 'quote_request', label: 'Quote request' }

export type PropertySpec = {
  name: string
  label: string
  type: 'string' | 'number' | 'date' | 'enumeration'
  fieldType: 'text' | 'textarea' | 'number' | 'date' | 'select'
  options?: string[]
  unique?: boolean
}

/** The 17 ticket properties the connection needs. The setup button creates the missing ones in a sandbox. */
export const NEW_PROPERTIES: PropertySpec[] = [
  { name: 'rfq_number', label: 'RFQ number', type: 'string', fieldType: 'text', unique: true },
  { name: 'rfq_link', label: 'RFQ link', type: 'string', fieldType: 'text' },
  { name: 'rfq_request_source', label: 'Request source', type: 'enumeration', fieldType: 'select', options: ['Job board', 'Field app', 'HubSpot form', 'Email'] },
  { name: 'rfq_quote_due', label: 'Quote due', type: 'date', fieldType: 'date' },
  { name: 'rfq_job_type', label: 'Job type', type: 'enumeration', fieldType: 'select', options: ['Field Repair', 'Shop Repair', 'Field + Shop', 'Inspect at JS', 'Parts (buy)', 'Parts (make)'] },
  { name: 'rfq_site', label: 'Site', type: 'string', fieldType: 'text' },
  { name: 'rfq_outage_start', label: 'Outage start', type: 'date', fieldType: 'date' },
  { name: 'rfq_outage_end', label: 'Outage end', type: 'date', fieldType: 'date' },
  { name: 'rfq_valve_count', label: 'Valve count', type: 'number', fieldType: 'number' },
  { name: 'rfq_actuator_count', label: 'Actuator count', type: 'number', fieldType: 'number' },
  { name: 'rfq_part_line_count', label: 'Part line count', type: 'number', fieldType: 'number' },
  { name: 'rfq_competitive_pricing', label: 'Competitive pricing', type: 'enumeration', fieldType: 'select', options: ['Yes', 'No', 'Allied'] },
  { name: 'rfq_billing', label: 'Billing', type: 'enumeration', fieldType: 'select', options: ['Fixed', 'T&M'] },
  { name: 'rfq_submitted_by', label: 'Submitted by', type: 'string', fieldType: 'text' },
  { name: 'rfq_trim', label: 'Trim', type: 'string', fieldType: 'textarea' },
  { name: 'rfq_line_summary', label: 'Line summary', type: 'string', fieldType: 'textarea' },
  { name: 'rfq_lost_reason', label: 'Lost reason', type: 'enumeration', fieldType: 'select', options: ['Price', 'Lead time', 'Scope', 'No decision', 'Went elsewhere', 'Other'] },
]

/** People can also change these in HubSpot, so a value typed there is never replaced. */
export const TWO_WAY = ['netsuite_estimate', 'quote_amount', 'resolved_outcome'] as const

const PARTS_JOBS = ['Parts (buy)', 'Parts (make)']
const TEXT_LIMIT = 60000

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : ''
}

function lineFilled(line: Line): boolean {
  return Object.entries(line ?? {}).some(([key, value]) => key !== 'id' && key !== 'touched' && text(value) !== '')
}

function filled(lines: unknown): Line[] {
  return Array.isArray(lines) ? (lines as Line[]).filter(lineFilled) : []
}

function isoDate(value: unknown): string {
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(text(value))
  return match ? match[1] : ''
}

function clip(value: string): string {
  return value.length > TEXT_LIMIT ? `${value.slice(0, TEXT_LIMIT)}\n(cut short, see the RFQ)` : value
}

function join(parts: unknown[], separator = ', '): string {
  return parts.map(text).filter(Boolean).join(separator)
}

function sized(size: unknown, valveClass: unknown): string {
  return join([text(size) ? `${text(size)} in` : '', text(valveClass) ? `class ${text(valveClass)}` : ''], ' ')
}

export function lineSummary(payload: RfqPayloadLike): string {
  const qty = (line: Line) => (text(line.qty) ? `qty ${text(line.qty)}` : '')
  const rows = [
    ...filled(payload.valves).map((line) => `Valve: ${join([line.plantId, sized(line.size, line.valveClass), line.type, line.oem, line.model, line.workScope])}`),
    ...filled(payload.quoteValves).map((line) => `New valve: ${join([line.plantId, qty(line), sized(line.size, line.valveClass), line.type, line.oem || line.preferredBrand, line.details])}`),
    ...filled(payload.actuators).map((line) => `Actuator: ${join([line.plantId, qty(line), line.type, line.oem || line.preferredBrand, line.sizeModel])}`),
    ...filled(payload.parts).map((line) => `Part: ${join([line.plantId, qty(line), line.description, line.size, line.oem || line.preferredBrand, line.oemPartNumber])}`),
  ]
  return clip(rows.join('\n'))
}

export function lineCounts(payload: RfqPayloadLike) {
  return {
    valves: filled(payload.valves).length + filled(payload.quoteValves).length,
    actuators: filled(payload.actuators).length,
    parts: filled(payload.parts).length,
  }
}

export function rfqLink(appUrl: string, formId: number): string {
  return `${appUrl.replace(/\/+$/, '')}/resources/sales/rfq/${formId}/job`
}

/** Every value here is a label. toTicketValues() turns dropdown labels into HubSpot's own values. */
export function ticketFields(form: RfqForForm, appUrl: string): Record<string, string> {
  const p = form.payload
  const counts = lineCounts(p)
  const jobType = text(p.jobType)
  const customer = text(p.customerName)
  const site = join([p.siteName, p.city, p.state])
  const link = rfqLink(appUrl, form.id)
  const competitive = text(p.competitivePricing)
  const describe = (label: string, value: string) => (value ? `${label}: ${value}` : '')
  const content = [
    describe('Customer', customer),
    describe('Site', site),
    describe('Job type', jobType),
    describe('Quote due', isoDate(p.requiredQuoteDate)),
    describe('Outage', join([isoDate(p.outageStart), isoDate(p.outageStop)], ' to ')),
    `Valves: ${counts.valves}. Actuators: ${counts.actuators}. Part lines: ${counts.parts}.`,
    describe('Known issues', text(p.knownIssues)),
    describe('Comments', text(p.comments)),
    describe('Notes for quoting', text(p.quoteNotes)),
    describe('Parts comments', text(p.partsComments)),
    describe('Full RFQ', link),
  ].filter(Boolean).join('\n')

  return {
    subject: join([form.rfqNumber, customer, text(p.opportunityTitle) || jobType], ' - '),
    content: clip(content),
    source_account: 'JS Machine',
    ticket_type: 'Quote',
    ticket_team: PARTS_JOBS.includes(jobType) ? 'JS - General Valve & Actuation' : 'JS - Service & Repair',
    rfq_number: form.rfqNumber,
    rfq_link: link,
    rfq_request_source: form.source === 'field' ? 'Field app' : 'Job board',
    rfq_quote_due: isoDate(p.requiredQuoteDate),
    rfq_job_type: jobType,
    rfq_site: site,
    rfq_outage_start: isoDate(p.outageStart),
    rfq_outage_end: isoDate(p.outageStop),
    rfq_valve_count: String(counts.valves),
    rfq_actuator_count: String(counts.actuators),
    rfq_part_line_count: String(counts.parts),
    rfq_competitive_pricing: competitive === 'YES' ? 'Yes' : competitive === 'NO' ? 'No' : competitive,
    rfq_billing: text(p.billing),
    rfq_submitted_by: text(p.submittedBy) || form.submittedBy,
    rfq_trim: [describe('Quote trim', text(p.quoteTrim)), describe('Trim kit', text(p.quoteTrimKit))].filter(Boolean).join('\n'),
    rfq_line_summary: lineSummary(p),
  }
}

/** Our value for each two-way field. Blank means we have nothing to say. */
export function twoWayFields(form: RfqForForm): Record<string, string> {
  const done = form.status === 'done'
  const amount = done && form.priceToQuote != null && form.priceToQuote > 0 ? String(form.priceToQuote) : ''
  return {
    netsuite_estimate: text(form.payload.estimate?.jsQuote),
    quote_amount: amount,
    resolved_outcome: done ? 'Quote' : '',
  }
}

export type PropertyDefinition = {
  name: string
  type?: string
  hasUniqueValue?: boolean
  options?: Array<{ label: string; value: string }>
}

const key = (value: string) => value.trim().toLowerCase()

/** Drops fields this account does not have and maps dropdown labels to values. Each drop is reported. */
export function toTicketValues(
  fields: Record<string, string>,
  definitions: PropertyDefinition[],
): { values: Record<string, string>; warnings: string[] } {
  const byName = new Map(definitions.map((row) => [row.name, row]))
  const values: Record<string, string> = {}
  const warnings: string[] = []
  for (const [name, value] of Object.entries(fields)) {
    const definition = byName.get(name)
    if (!definition) {
      if (value) warnings.push(`HubSpot has no ticket property named ${name}.`)
      continue
    }
    if (value && definition.type === 'enumeration') {
      const option = definition.options?.find((row) => key(row.value) === key(value) || key(row.label) === key(value))
      if (!option) {
        warnings.push(`${name} has no choice "${value}" in HubSpot.`)
        continue
      }
      values[name] = option.value
      continue
    }
    if (value && definition.type === 'number' && !Number.isFinite(Number(value))) {
      warnings.push(`${name} needs a number, so "${value}" was not sent.`)
      continue
    }
    values[name] = value
  }
  return { values, warnings }
}

function same(a: string, b: string): boolean {
  if (key(a) === key(b)) return true
  return a.trim() !== '' && b.trim() !== '' && Number(a) === Number(b)
}

/** Send ours only when HubSpot is blank or still holds what we last sent. */
export function twoWayToSend(
  ours: Record<string, string>,
  current: Record<string, string | null | undefined>,
  lastSent: Record<string, string>,
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [name, value] of Object.entries(ours)) {
    if (!value) continue
    const now = current[name] ?? ''
    if (same(now, value)) continue
    if (now.trim() === '' || (lastSent[name] && same(now, lastSent[name]))) out[name] = value
  }
  return out
}

export function contactName(full: string): { firstname: string; lastname: string } {
  const parts = full.trim().split(/\s+/).filter(Boolean)
  return { firstname: parts[0] ?? '', lastname: parts.slice(1).join(' ') }
}

export function looksLikeEmail(value: unknown): string {
  const email = text(value).toLowerCase()
  return /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(email) ? email : ''
}
