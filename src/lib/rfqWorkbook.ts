import * as XLSX from 'xlsx'
import type { CustomerDetails } from './rfqCustomers'
import { emptyCustomerDetails } from './rfqCustomers'
import type { ValveAsset } from './rfqAssets'
import { rejectMillenniumWorkbook } from './customerCompanies'

export type LaborImportRow = {
  laborKey: string
  valveType: string
  size: string
  valveClass: string
  valveInfo: string
  disassemble: number | null
  machine: number | null
  shopRepair: number | null
  fieldRepair: number | null
  assemble: number | null
  actuator: number | null
  toolDesc: string
  toolPn: string
}

export type CustomerImportRow = {
  name: string
  details: CustomerDetails
}

function cellText(value: unknown): string {
  return String(value ?? '').replace(/^mailto:/i, '').trim()
}

function headerKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '')
}

function rowMap(row: Record<string, unknown>): Map<string, string> {
  const map = new Map<string, string>()
  for (const [key, value] of Object.entries(row)) map.set(headerKey(key), cellText(value))
  return map
}

function num(value: string): number | null {
  if (!value) return null
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

export async function readRfqWorkbook(file: File, options?: {
  companyName?: string | null
  companySlug?: string | null
}): Promise<{
  labor: LaborImportRow[]
  customers: CustomerImportRow[]
  error: string | null
}> {
  const data = await file.arrayBuffer()
  const book = XLSX.read(data, { sheets: ['DD', 'Cust'] })
  const dd = book.Sheets.DD
  const cust = book.Sheets.Cust
  if (!dd || !cust) return { labor: [], customers: [], error: 'The workbook needs DD and Cust sheets.' }
  const millenniumBlock = rejectMillenniumWorkbook(JSON.stringify(dd).includes('MPS REPS'), {
    name: options?.companyName,
    slug: options?.companySlug,
  })
  if (millenniumBlock) return { labor: [], customers: [], error: millenniumBlock }
  const laborRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(dd, { defval: '' })
  const labor: LaborImportRow[] = []
  for (const raw of laborRows) {
    const map = rowMap(raw)
    const valveType = map.get('valvetype') ?? ''
    if (!valveType) continue
    const size = map.get('size') ?? ''
    const valveClass = map.get('class') ?? ''
    labor.push({
      laborKey: `${valveType} ${size} ${valveClass}`.trim().toLowerCase(),
      valveType,
      size,
      valveClass,
      valveInfo: map.get('valveinfo') ?? '',
      disassemble: num(map.get('disassem') ?? ''),
      machine: num(map.get('machine') ?? ''),
      shopRepair: num(map.get('shoprepair') ?? ''),
      fieldRepair: num(map.get('fieldrepair') ?? ''),
      assemble: num(map.get('assem') ?? ''),
      actuator: num(map.get('act') ?? ''),
      toolDesc: map.get('tooldesc') ?? '',
      toolPn: map.get('toolpn') ?? '',
    })
  }
  const customerRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(cust, { range: 1, defval: '' })
  const customers: CustomerImportRow[] = []
  for (const raw of customerRows) {
    const map = rowMap(raw)
    const name = map.get('companyname') ?? ''
    if (!name) continue
    const details = emptyCustomerDetails(0)
    details.attention = map.get('attention') ?? ''
    details.email = map.get('email') ?? ''
    details.phone = map.get('phone') ?? ''
    details.bill_city = map.get('city') ?? ''
    details.bill_state = map.get('state') ?? ''
    details.bill_zip = map.get('zip') ?? ''
    details.bill_country = map.get('country') ?? ''
    details.salesperson = map.get('salesperson') ?? ''
    details.ship_street = map.get('addressship') ?? ''
    details.ship_city = map.get('cityship') ?? ''
    details.ship_state = map.get('stateship') ?? ''
    details.ship_zip = map.get('zipship') ?? ''
    details.ship_street_2 = map.get('addressship2') ?? ''
    details.ship_city_2 = map.get('cityship2') ?? ''
    details.ship_state_2 = map.get('stateship2') ?? ''
    details.ship_zip_2 = map.get('zipship2') ?? ''
    details.hours_to_site = num(map.get('hours') ?? '')
    details.miles_to_site = num(map.get('miles') ?? '')
    customers.push({ name, details })
  }
  return { labor, customers, error: null }
}

export function parseAssetSheet(file: File): Promise<{ rows: ValveAsset[]; error: string | null }> {
  return file.arrayBuffer().then((data) => {
    const book = XLSX.read(data, { type: 'array' })
    const sheet = book.Sheets[book.SheetNames[0]]
    if (!sheet) return { rows: [], error: 'The file has no sheet.' }
    const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '' })
    const assets: ValveAsset[] = rows.map((raw) => {
      const map = rowMap(raw)
      return {
        customer_id: 0,
        plant_id: map.get('plantid') ?? '',
        size: map.get('valvesize') ?? '',
        valve_class: map.get('valveclass') ?? '',
        type: map.get('type') ?? '',
        oem: map.get('oem') ?? '',
        model: map.get('model') ?? '',
        serial: map.get('oemsn') ?? '',
        application: map.get('valveapplication') ?? '',
        system: map.get('system') ?? '',
        unit: map.get('unit') ?? '',
        bonnet_type: map.get('bonnet') ?? '',
        body_material: map.get('bodymatlends') ?? '',
        set_pressure: map.get('setpressure') ?? '',
        capacity: map.get('capacity') ?? '',
        asme_stamp: map.get('asmecodestamp') ?? '',
        spring_number: map.get('spring') ?? '',
        spring_range: map.get('springrange') ?? '',
        act_oem: map.get('actoem') ?? '',
        act_model: map.get('actmodel') ?? '',
        act_size: map.get('actsize') ?? '',
        act_serial: map.get('actserial') ?? '',
        source: 'Import',
      }
    }).filter((row) => row.plant_id)
    return { rows: assets, error: null }
  })
}
