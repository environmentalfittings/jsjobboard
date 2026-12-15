import { supabase } from './supabase'
import {
  isFieldJobType,
  RFQ_VALVE_TYPE_OPTIONS,
  todayIsoDate,
  type RfqPayload,
} from './rfqShared'

export type {
  RfqActuatorLine,
  RfqEstimate,
  RfqHourFields,
  RfqPartLine,
  RfqPayload,
  RfqQuoteValve,
  RfqTrip,
  RfqValveEstimate,
  RfqValveLine,
} from './rfqShared'
export {
  addDaysIso,
  applyAutomaticValues,
  emptyActuatorLine,
  emptyPartLine,
  emptyQuoteValve,
  emptyRfqPayload,
  emptyValveLine,
  isFieldJobType,
  newLineId,
  RFQ_CLASSES,
  RFQ_SIZES,
  RFQ_VALVE_TYPE_OPTIONS,
  todayIsoDate,
} from './rfqShared'

export type SalesFormKind = 'rfq' | 'new_customer'
export type SalesFormStatus = 'draft' | 'submitted' | 'done'

export type NewCustomerPayload = {
  jobName: string
  jobLocation: string
  contactName: string
  phone: string
  email: string
  date: string
  billingCompany: string
  billingAddress: string
  billingCity: string
  billingState: string
  billingZip: string
  apContactName: string
  apPhone: string
  apEmail: string
  billingMethod: string
  paymentMethod: string
  paymentTerms: string
  taxStatus: string
  taxCertificateName: string
  taxCertificatePath: string
  shipSameAsBilling: boolean
  shipCompany: string
  shipAddress: string
  shipCity: string
  shipState: string
  shipZip: string
  adminCheck: string
  adminNotes: string
  contactTitle: string
  previousNames: string
  billingSuite: string
  shipSuite: string
  taxNumber: string
  jsRep: string
  customerRecordId?: number | null
}

export type SalesFormRow = {
  id: number
  form_kind: SalesFormKind
  title: string
  status: SalesFormStatus
  payload: RfqPayload | NewCustomerPayload
  created_by_user_id?: string | null
  created_by_name: string
  updated_by_user_id?: string | null
  updated_by_name: string
  created_at: string
  updated_at: string
  rfq_number?: string | null
  submitted_at?: string | null
  submitted_by_user_id?: string | null
  submitted_by_name?: string | null
  client_id?: string | null
  source?: 'job_board' | 'field' | null
  captured_at?: string | null
  received_at?: string | null
  files_expected?: number | null
}

export const JS_REPS = [
  'AEF', 'Allied', 'AJF', 'BA', 'Camp Associates', 'CD', 'CPL', 'DMH', 'Dane Diversified',
  'HPM', 'JAC', 'JPO', 'JRS', 'MES', 'MJB', 'MK', 'MPL', 'MP1', 'NC', 'RAE', 'RG', 'SDF',
  'SEM', 'SM', 'SMF', 'Sugar Mnf. Supply', 'TC', 'Viking', 'WIG',
]

export const RFQ_SUBMITTERS = [
  'Aaron Florek', 'Bernadette L', 'Bill Carson', 'Chris Luckern', 'Cole Dawson', 'Dave Hawn',
  'Jason Ordanoff', 'Jay Swink', 'Joe Camut', 'Justin Pulling', 'Mike Bedard', 'Mike Kelsey',
  'Mike Lahey', 'Mike Pellegrini', 'Nick Cranshaw', 'Parker Morrison', 'Richard Gorczynski',
  'Ryan Erskine', 'Steve Marden', 'Wolseley',
]

export const RFQ_PRICING = ['Fixed', 'T&M']
export const RFQ_JOB_TYPES = [
  'Field Repair', 'Shop Repair', 'Field + Shop', 'Inspect at JS', 'Parts (buy)', 'Parts (make)',
]
export const RFQ_JOB_NOTES: Record<string, string> = {
  'Field Repair': 'Work at the customer site',
  'Shop Repair': 'All work in our shop',
  'Field + Shop': 'Some of each',
  'Inspect at JS': 'Evaluate now, quote later',
  'Parts (buy)': 'Buy and resell',
  'Parts (make)': 'We machine them',
}
export const RFQ_PARTS_BY = ['JS', 'Cust', 'Notes', 'N/A']
export const RFQ_SITE_ROLE = ['JS', 'Customer', 'Notes', 'N/A']
export const RFQ_OLD_PARTS = ['Scrap', 'To Cust', 'To JS', 'TBD', 'N/A', 'See Notes']
export const RFQ_BILLING = ['Fixed', 'T&M']
export const RFQ_YES_NO = ['YES', 'NO', 'Allied']
export const RFQ_SCREENING = ['NONE', 'Drug', 'Background', 'Drug+Background', 'See Notes']
export const RFQ_PREVISIT = ['NONE', 'Walkdown', 'Online Training', 'See Notes', 'N/A']
export const RFQ_SPECIAL_EQUIPMENT = [
  'None', 'Air Comp', 'Forklift', 'Generator', 'Lull', 'Profiler', 'Scissor Lift',
  'Test Stand', 'Torches (hotwork)', 'Torches (cutting)', 'Welder', 'N/A',
]
export const RFQ_SYSTEMS = [
  'BFP', 'Boiler Drains & Vents', 'Cooling Tower', 'CRH Steam', 'CT', 'Fuel Gas', 'HP FW',
  'HP Steam', 'HRH Steam', 'IP FW', 'IP Steam', 'LP FW', 'LP Steam', 'Process Steam',
  'Safety Valve ASME V', 'Safety Valve ASME UV', 'Turbine',
]
export const RFQ_CALIBRATION = ['JS Calibrate', 'JS Tune w/ I&C', 'Customer', 'N/A']
export const RFQ_MACHINING = ['Site Shop Available', 'JS shop', 'JS mobile', 'N/A']
export const RFQ_PARTS_TYPES = RFQ_VALVE_TYPE_OPTIONS
export const RFQ_WORK_SCOPES = [
  'VALVE open, inspect, assem',
  'VALVE+ACT open, inspect, assem',
  'VALVE open, inspect, repair, assem',
  'VALVE+ACT open, inspect, repair, assem',
  'TRIM - Install New',
  'ACTUATOR Rebuild',
  'ACTUATOR PM [Basic Report]',
  'Act Elect Shop Repair',
  'Act Elect Field Repair',
  'REPLACE - install new valve [Basic Report]',
  'Profiler Testing [Basic Report]',
  'REPACK ONLY [Basic Report]',
  'SRV - Shop VR',
  'SRV - Field VR/AVK (quote AVK also)',
  'SRV - Field VR (no quote AVK)',
  'SRV - Testing (VR follow-up)',
  'SRV - Testing (standalone)',
  'REMOVED FROM SCOPE',
  'PARTS INSPECT',
]
export const RFQ_SERVICE_TYPES = ['Steam', 'Water', 'Gas', 'Solid', 'LNG', 'Other']
export const RFQ_MANUAL_AUTO = ['Manual', 'Auto']
export const RFQ_END_TYPES = ['Butt', 'Sock', 'RF', 'RJF', 'Thrd']
export const RFQ_TAG_PIC = ['Yes', 'No', 'none', 'n/a']
export const RFQ_AC_DC = ['AC', 'DC']
export const RFQ_ACTUATOR_TYPES = [
  'Diaphr', 'Piston', 'Hydr', 'Hand', '3/60/460', '3/60/208', '3/60/230', '1/60/115', '1/60/230',
]
export const RFQ_FAIL_MODES = ['Spring Close', 'Spring Open', 'Fail in Place']
export const RFQ_TRIM_QUOTE = ['Together as a Set', 'as Individual Parts', 'N/A']
export const RFQ_TRIM_KIT = ['Yes', 'No', 'N/A']
export const RFQ_DELIVERY = ['To Cust', 'To JS', 'See Notes', 'N/A']
export const RFQ_SCHEDULES = ['5', '10', '20', '40', '80', '120', '160', 'STD', 'XS', 'XXS']
export const US_STATES = [
  'AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'FL', 'GA', 'HI', 'ID', 'IL', 'IN', 'IA', 'KS',
  'KY', 'LA', 'ME', 'MD', 'MA', 'MI', 'MN', 'MS', 'MO', 'MT', 'NE', 'NV', 'NH', 'NJ', 'NM', 'NY',
  'NC', 'ND', 'OH', 'OK', 'OR', 'PA', 'RI', 'SC', 'SD', 'TN', 'TX', 'UT', 'VT', 'VA', 'WA', 'WV',
  'WI', 'WY',
]
export const BILLING_METHODS = ['Mail', 'Email', 'Fax']
export const PAYMENT_METHODS = ['Check', 'Credit Card', 'ACH', 'Wire']
export const PAYMENT_TERMS = ['Due on receipt', 'Net 15', 'Net 30', 'Net 45', 'Net 60', 'COD']
export const RFQ_BONNET = ['Bolted Bonnet', 'Pressure Seal', 'Packing Only']
export const RFQ_ASME = ['U', 'UV', 'Non-Code', 'N/A']
export const RFQ_VALVE_TYPES = RFQ_VALVE_TYPE_OPTIONS
export const TAX_STATUSES = ['Taxable', 'Tax Exempt', 'Resale']

export function lastDayLabel(jobType: string): string {
  return isFieldJobType(jobType) || !jobType ? 'Last possible day of work?' : 'Requested Delivery?'
}

export function emptyNewCustomerPayload(): NewCustomerPayload {
  return {
    jobName: '', jobLocation: '', contactName: '', phone: '', email: '', date: todayIsoDate(),
    billingCompany: '', billingAddress: '', billingCity: '', billingState: '', billingZip: '',
    apContactName: '', apPhone: '', apEmail: '', billingMethod: '', paymentMethod: '',
    paymentTerms: '', taxStatus: '', taxCertificateName: '', taxCertificatePath: '',
    shipSameAsBilling: false, shipCompany: '', shipAddress: '', shipCity: '', shipState: '',
    shipZip: '', adminCheck: '', adminNotes: '',
    contactTitle: '', previousNames: '', billingSuite: '', shipSuite: '', taxNumber: '', jsRep: '',
    customerRecordId: null,
  }
}

export function rfqTitle(payload: RfqPayload): string {
  const customer = payload.customerName.trim() || payload.siteName.trim() || 'Untitled RFQ'
  const job = payload.jobType.trim()
  return job ? `${customer} · ${job}` : customer
}

export function newCustomerTitle(payload: NewCustomerPayload): string {
  return payload.billingCompany.trim() || payload.jobName.trim() || 'Untitled new customer'
}

export function salesFormMissingTable(message: string): boolean {
  return /sales_forms|client_id|files_expected/i.test(message) && /does not exist|schema cache|could not find/i.test(message)
}

export function fieldArrivalNote(row: Pick<SalesFormRow, 'source' | 'submitted_at' | 'received_at'>, format: (iso: string) => string): string | null {
  if (row.source !== 'field' || !row.submitted_at || !row.received_at) return null
  const gap = new Date(row.received_at).getTime() - new Date(row.submitted_at).getTime()
  if (!Number.isFinite(gap) || gap <= 60 * 60 * 1000) return null
  return `Submitted ${format(row.submitted_at)}. Arrived ${format(row.received_at)}.`
}

export const SALES_FORM_COLUMNS =
  'id,form_kind,title,status,payload,created_by_user_id,created_by_name,updated_by_user_id,updated_by_name,created_at,updated_at,rfq_number,submitted_at,submitted_by_user_id,submitted_by_name,client_id,source,captured_at,received_at,files_expected'

export type SalesListView = 'submitted' | 'drafts' | 'mine' | 'customers'
export type SalesDateRange = '30' | 'year' | 'all'

export async function loadSalesForms(): Promise<{ rows: SalesFormRow[]; error: string | null }> {
  return loadSalesFormPage({ view: 'submitted', search: '', submitter: '', dateRange: 'all', userId: null, offset: 0, limit: 40 })
    .then((result) => ({ rows: result.rows, error: result.error }))
}

export async function loadSalesFormPage(input: {
  view: SalesListView
  search: string
  submitter: string
  dateRange: SalesDateRange
  userId: string | null
  offset: number
  limit: number
}): Promise<{ rows: SalesFormRow[]; count: number | null; error: string | null }> {
  let query = supabase.from('sales_forms').select(SALES_FORM_COLUMNS, { count: 'exact' })
  if (input.view === 'customers') query = query.eq('form_kind', 'new_customer')
  else query = query.eq('form_kind', 'rfq')
  if (input.view === 'drafts') query = query.eq('status', 'draft')
  if (input.view === 'submitted') query = query.in('status', ['submitted', 'sent'])
  if (input.view === 'mine' && input.userId) {
    query = query.or(`submitted_by_user_id.eq.${input.userId},created_by_user_id.eq.${input.userId}`)
  }
  if (input.submitter) query = query.eq('submitted_by_name', input.submitter)
  const stamp = input.view === 'drafts' || input.view === 'customers' ? 'updated_at' : 'submitted_at'
  if (input.dateRange === '30') {
    const since = new Date()
    since.setDate(since.getDate() - 30)
    query = query.gte(stamp, since.toISOString())
  } else if (input.dateRange === 'year') {
    query = query.gte(stamp, `${new Date().getFullYear()}-01-01`)
  }
  const term = input.search.trim().replace(/[%_,]/g, ' ')
  if (term) query = query.or(`search_text.ilike.%${term}%,payload->>opportunityTitle.ilike.%${term}%`)
  const { data, error, count } = await query
    .order(input.view === 'submitted' ? 'submitted_at' : 'updated_at', { ascending: false })
    .range(input.offset, input.offset + input.limit - 1)
  if (error) return { rows: [], count: null, error: error.message }
  return { rows: (data ?? []) as SalesFormRow[], count, error: null }
}

export async function loadSalesForm(id: number): Promise<{ row: SalesFormRow | null; error: string | null }> {
  const { data, error } = await supabase.from('sales_forms').select(SALES_FORM_COLUMNS).eq('id', id).maybeSingle()
  if (error) return { row: null, error: error.message }
  return { row: (data as SalesFormRow | null) ?? null, error: null }
}

export async function loadSubmitterNames(): Promise<string[]> {
  const { data, error } = await supabase
    .from('sales_forms')
    .select('submitted_by_name')
    .eq('form_kind', 'rfq')
    .not('submitted_by_name', 'is', null)
    .order('submitted_by_name')
    .limit(1000)
  if (error) return []
  return [...new Set(((data ?? []) as { submitted_by_name: string | null }[]).map((row) => (row.submitted_by_name ?? '').trim()).filter(Boolean))]
}

export async function loadSalesCustomerNames(): Promise<string[]> {
  const { data, error } = await supabase.from('customers').select('name').order('name').limit(2000)
  if (error) return []
  return ((data ?? []) as { name: string | null }[])
    .map((row) => (row.name ?? '').trim())
    .filter(Boolean)
}

export async function saveSalesForm(input: {
  id?: number | null
  kind: SalesFormKind
  title: string
  status: SalesFormStatus
  payload: RfqPayload | NewCustomerPayload
  actorName: string
  actorUserId: string | null
  expectedUpdatedAt?: string | null
}): Promise<{ row: SalesFormRow | null; error: string | null; conflict: boolean }> {
  const body = {
    form_kind: input.kind,
    title: input.title,
    status: input.status,
    payload: input.payload,
    updated_by_name: input.actorName,
    updated_by_user_id: input.actorUserId,
  }
  if (input.id) {
    let query = supabase.from('sales_forms').update(body).eq('id', input.id)
    if (input.expectedUpdatedAt) query = query.eq('updated_at', input.expectedUpdatedAt)
    const { data, error } = await query.select(SALES_FORM_COLUMNS).maybeSingle()
    if (error) return { row: null, error: error.message, conflict: false }
    if (!data) return { row: null, error: null, conflict: true }
    return { row: data as SalesFormRow, error: null, conflict: false }
  }
  const { data, error } = await supabase
    .from('sales_forms')
    .insert({
      ...body,
      created_by_name: input.actorName,
      created_by_user_id: input.actorUserId,
    })
    .select(SALES_FORM_COLUMNS)
    .single()
  if (error) return { row: null, error: error.message, conflict: false }
  return { row: data as SalesFormRow, error: null, conflict: false }
}

export async function uploadSalesTaxCertificate(file: File): Promise<{ path: string; error: string | null }> {
  const safeName = file.name.replace(/[^\w.\-]+/g, '_')
  const path = `sales-forms/${Date.now()}-${safeName}`
  const { error } = await supabase.storage.from('valve-attachments').upload(path, file, {
    upsert: false,
    contentType: file.type || undefined,
  })
  if (error) return { path: '', error: error.message }
  return { path, error: null }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function cell(value: string): string {
  return `<td>${escapeHtml(value || '—')}</td>`
}

function fieldRow(label: string, value: string): string {
  return `<tr><th>${escapeHtml(label)}</th><td>${escapeHtml(value || '—')}</td></tr>`
}

function lineHasText(line: object): boolean {
  return Object.values(line).some((value) => typeof value === 'string' && value.trim())
}

export function buildRfqPrintHtml(payload: RfqPayload, rfqNumber = ''): string {
  const valves = payload.valves.filter(lineHasText)
  const quoteValves = payload.quoteValves.filter(lineHasText)
  const actuators = payload.actuators.filter(lineHasText)
  const parts = payload.parts.filter(lineHasText)
  const valveRows = valves.map((line) => `<tr>
    ${cell(line.plantId)}${cell(line.size)}${cell(line.valveClass)}${cell(line.type)}${cell(line.oem)}
    ${cell(line.model)}${cell(line.serial)}${cell(line.application)}${cell(line.system)}${cell(line.unit)}
    ${cell(line.partsBy)}${cell(line.workScope)}
  </tr>`).join('')
  const pidRows = valves.map((line) => `<tr>
    ${cell(line.plantId)}${cell(line.bonnetType)}${cell(line.bodyMaterial)}${cell(line.setPressure)}
    ${cell(line.capacity)}${cell(line.asmeStamp)}${cell(line.springNumber)}${cell(line.springRange)}
    ${cell(line.actOem)}${cell(line.actModel)}${cell(line.actSize)}${cell(line.actSerial)}
  </tr>`).join('')
  return `<!doctype html><html><head><meta charset="utf-8"><title>Service RFQ</title>
  <style>
    body{font:13px/1.4 system-ui,sans-serif;color:#0f172a;margin:24px}
    h1{font-size:20px;margin:0 0 4px} h2{font-size:15px;margin:18px 0 8px}
    table{border-collapse:collapse;width:100%;margin:8px 0 14px}
    th,td{border:1px solid #cbd5e1;padding:4px 6px;text-align:left;vertical-align:top}
    th{background:#f8fafc;width:220px}
    .meta{color:#475569}
  </style></head><body>
  <h1>Request for Service Quote (Service RFQ)</h1>
  <p class="meta">${escapeHtml(rfqNumber || 'Draft')} · F-0001 · Version 8.1 · Page 1 of 2</p>
  <table>
    ${fieldRow('First possible day of work?', `${payload.firstDay} ${payload.firstTime}`.trim())}
    ${fieldRow(lastDayLabel(payload.jobType), `${payload.lastDay} ${payload.lastTime}`.trim())}
    ${fieldRow('Required Quote Date', payload.requiredQuoteDate)}
    ${fieldRow('Site outage start / stop', `${payload.outageStart} / ${payload.outageStop}`)}
    ${fieldRow('Old Parts', payload.oldParts)}
    ${fieldRow('Rep', payload.rep)}
    ${fieldRow('Competitive Pricing', payload.competitivePricing)}
    ${fieldRow('Billing', payload.billing)}
    ${fieldRow('Customer Billing Info', payload.customerName)}
    ${fieldRow('Acc Mgr', payload.accountManager)}
    ${fieldRow('Site Name (Shipping)', payload.siteName)}
    ${fieldRow('Street (Shipping)', payload.street)}
    ${fieldRow('City / State / Zip', `${payload.city} ${payload.state} ${payload.zip}`.trim())}
    ${fieldRow('Customer Contact Name', payload.contactName)}
    ${fieldRow("Contact's Job Title", payload.jobTitle)}
    ${fieldRow('Email', payload.email)}
    ${fieldRow('Phone', payload.phone)}
    ${fieldRow('Parts Delivery', payload.partsDelivery)}
    ${fieldRow('Est HRS Safety Training', payload.safetyHours)}
    ${fieldRow('Reqd Screening?', payload.screening)}
    ${fieldRow('Misc Pre-Visit requirements', payload.preVisit)}
    ${fieldRow('Special Equipment', payload.specialEquipment)}
    ${fieldRow('Job Type', payload.jobType)}
    ${fieldRow('Crane', payload.crane)}
    ${fieldRow('Scaffold', payload.scaffold)}
    ${fieldRow('Rig Points', payload.rigPoints)}
    ${fieldRow('Available Machining', payload.machining)}
    ${fieldRow('Calibrations', payload.calibrations)}
  </table>
  <h2>Valves</h2>
  <table><thead><tr>
    <th>Plant ID (Tag #)</th><th>Valve Size</th><th>Valve Class</th><th>Type</th><th>OEM</th>
    <th>Model</th><th>OEM SN</th><th>Valve APPLICATION</th><th>System</th><th>Unit</th>
    <th>Parts by</th><th>Work Scope</th>
  </tr></thead><tbody>${valveRows || '<tr><td colspan="12">No valve lines</td></tr>'}</tbody></table>
  <h2>Additional PID Info</h2>
  <table><thead><tr>
    <th>Plant ID</th><th>Bonnet Type</th><th>Body Matl/Ends</th><th>Set Pressure</th><th>Capacity</th>
    <th>ASME Stamp</th><th>Spring#</th><th>Spring Range</th><th>Act OEM</th><th>Act Model</th>
    <th>Act Size</th><th>Act Serial</th>
  </tr></thead><tbody>${pidRows || '<tr><td colspan="12">No PID details</td></tr>'}</tbody></table>
  <p><strong>Comments / Special Instructions:</strong> ${escapeHtml(payload.comments || '—')}</p>
  <p><strong>Notes for quoting:</strong> ${escapeHtml(payload.quoteNotes || '—')}</p>
  <h1>Request for Whole Equipment or Parts Quote (Parts RFQ)</h1>
  <p class="meta">F-0110 · Page 2 of 2</p>
  <table>
    ${fieldRow('Requested Delivery', payload.partsRequestedDelivery)}
    ${fieldRow('JS Rep', payload.partsRep || payload.rep)}
    ${fieldRow('Competitive Pricing?', payload.partsCompetitive || payload.competitivePricing)}
    ${fieldRow('Need Quote by', payload.needQuoteBy || payload.requiredQuoteDate)}
    ${fieldRow('Quote trim', payload.quoteTrim)}
    ${fieldRow('Quote JS Trim Kit (in case)', payload.quoteTrimKit)}
  </table>
  <h2>Valves</h2>
  <table><thead><tr>
    <th>Plant ID</th><th>QTY</th><th>Got Tag Pic?</th><th>OEM</th><th>Preferred Brand</th><th>Size</th>
    <th>Class</th><th>Type</th><th>End Type</th><th>Schedule</th><th>Manual / Auto</th>
    <th>SN / Misc Details</th><th>Service Type</th>
  </tr></thead><tbody>${quoteValves.map((line) => `<tr>${cell(line.plantId)}${cell(line.qty)}${cell(line.tagPic)}${cell(line.oem)}${cell(line.preferredBrand)}${cell(line.size)}${cell(line.valveClass)}${cell(line.type)}${cell(line.endType)}${cell(line.schedule)}${cell(line.manualAuto)}${cell(line.details)}${cell(line.serviceType)}</tr>`).join('') || '<tr><td colspan="13">No parts-quote valves</td></tr>'}</tbody></table>
  <h2>Actuators</h2>
  <table><thead><tr>
    <th>Plant ID</th><th>QTY</th><th>Got Tag Pic?</th><th>OEM</th><th>Preferred Brand</th>
    <th>Size / Model#</th><th>Type</th><th>AC DC</th><th>System Temp</th><th>System Pres</th>
    <th>Feedback</th><th>Fail Mode</th><th>Seconds to Stroke</th><th>Stem Diameter, Pitch, Lead</th>
  </tr></thead><tbody>${actuators.map((line) => `<tr>${cell(line.plantId)}${cell(line.qty)}${cell(line.tagPic)}${cell(line.oem)}${cell(line.preferredBrand)}${cell(line.sizeModel)}${cell(line.type)}${cell(line.acDc)}${cell(line.systemTemp)}${cell(line.systemPres)}${cell(line.feedback)}${cell(line.failMode)}${cell(line.seconds)}${cell(line.stem)}</tr>`).join('') || '<tr><td colspan="14">No actuators</td></tr>'}</tbody></table>
  <h2>Parts</h2>
  <table><thead><tr>
    <th>Plant ID</th><th>QTY</th><th>Got Tag Pic?</th><th>OEM</th><th>Preferred Brand</th>
    <th>Part Description</th><th>Size</th><th>OEM Part #</th><th>SN / Model / Appl</th>
    <th>CUSTOMER P/N</th><th>RMA#</th>
  </tr></thead><tbody>${parts.map((line) => `<tr>${cell(line.plantId)}${cell(line.qty)}${cell(line.tagPic)}${cell(line.oem)}${cell(line.preferredBrand)}${cell(line.description)}${cell(line.size)}${cell(line.oemPartNumber)}${cell(line.details)}${cell(line.customerPartNumber)}${cell(line.rma)}</tr>`).join('') || '<tr><td colspan="11">No parts</td></tr>'}</tbody></table>
  <p><strong>Detail Any Known Issues with Existing Equipment:</strong> ${escapeHtml(payload.knownIssues || '—')}</p>
  <p><strong>Comments / Special Instructions / Competitive Pricing Notes:</strong> ${escapeHtml(payload.partsComments || '—')}</p>
  <p><strong>Submitted by:</strong> ${escapeHtml(payload.submittedBy || '—')} &nbsp; <strong>Date Submitted:</strong> ${escapeHtml(payload.dateSubmitted || '—')}</p>
  </body></html>`
}

export function buildNewCustomerPrintHtml(payload: NewCustomerPayload): string {
  const ship = payload.shipSameAsBilling
    ? {
        company: payload.billingCompany,
        address: payload.billingAddress,
        suite: payload.billingSuite,
        city: payload.billingCity,
        state: payload.billingState,
        zip: payload.billingZip,
      }
    : {
        company: payload.shipCompany,
        address: payload.shipAddress,
        suite: payload.shipSuite,
        city: payload.shipCity,
        state: payload.shipState,
        zip: payload.shipZip,
      }
  const legacy = [
    payload.jobName ? fieldRow('Job Name', payload.jobName) : '',
    payload.jobLocation ? fieldRow('Job Location', payload.jobLocation) : '',
  ].join('')
  return `<!doctype html><html><head><meta charset="utf-8"><title>New Customer Form</title>
  <style>
    body{font:13px/1.4 system-ui,sans-serif;color:#0f172a;margin:24px}
    h1{font-size:20px;margin:0 0 12px} h2{font-size:15px;margin:18px 0 8px}
    table{border-collapse:collapse;width:100%}
    th,td{border:1px solid #cbd5e1;padding:4px 6px;text-align:left}
    th{background:#f8fafc;width:240px}
  </style></head><body>
  <h1>New Customer Form</h1>
  <h2>Company and contact</h2>
  <table>
    ${fieldRow('Company', payload.billingCompany)}
    ${fieldRow('Contact name', payload.contactName)}
    ${fieldRow('Contact title', payload.contactTitle)}
    ${fieldRow('Phone', payload.phone)}
    ${fieldRow('Email', payload.email)}
    ${fieldRow('Previous names', payload.previousNames)}
    ${fieldRow('Date', payload.date)}
    ${legacy}
  </table>
  <h2>Billing</h2>
  <table>
    ${fieldRow('Street', payload.billingAddress)}
    ${fieldRow('Suite', payload.billingSuite)}
    ${fieldRow('City', payload.billingCity)}
    ${fieldRow('State', payload.billingState)}
    ${fieldRow('Zip', payload.billingZip)}
  </table>
  <h2>Accounts payable</h2>
  <table>
    ${fieldRow('Contact name', payload.apContactName)}
    ${fieldRow('Phone', payload.apPhone)}
    ${fieldRow('Email', payload.apEmail)}
  </table>
  <table>
    <tr><th>Billing method</th><th>Payment method</th><th>Terms</th></tr>
    <tr><td>${escapeHtml(payload.billingMethod || '—')}</td><td>${escapeHtml(payload.paymentMethod || '—')}</td><td>${escapeHtml(payload.paymentTerms || '—')}</td></tr>
  </table>
  <h2>Tax</h2>
  <p>Exempt or Resale needs a certificate.</p>
  <table>
    ${fieldRow('Tax status', payload.taxStatus)}
    ${fieldRow('Tax number', payload.taxNumber)}
    ${fieldRow('Certificate', payload.taxCertificateName)}
  </table>
  <h2>Ship to</h2>
  <table>
    ${fieldRow('Same as billing', payload.shipSameAsBilling ? 'Yes' : 'No')}
    ${fieldRow('Company', ship.company)}
    ${fieldRow('Street', ship.address)}
    ${fieldRow('Suite', ship.suite)}
    ${fieldRow('City', ship.city)}
    ${fieldRow('State', ship.state)}
    ${fieldRow('Zip', ship.zip)}
  </table>
  <h2>JS use</h2>
  <table>
    ${fieldRow('JS rep', payload.jsRep)}
    ${payload.adminCheck ? fieldRow('Check one', payload.adminCheck) : ''}
    ${fieldRow('Notes', payload.adminNotes)}
  </table>
  </body></html>`
}
