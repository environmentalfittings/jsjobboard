import { saveRefusal } from './rfqSave'
import { emptyValveLine, type RfqValveLine } from './salesForms'
import { supabase } from './supabase'

export type ValveAsset = {
  id?: number
  customer_id: number
  plant_id: string
  size: string
  valve_class: string
  type: string
  oem: string
  model: string
  serial: string
  application: string
  system: string
  unit: string
  bonnet_type: string
  body_material: string
  set_pressure: string
  capacity: string
  asme_stamp: string
  spring_number: string
  spring_range: string
  act_oem: string
  act_model: string
  act_size: string
  act_serial: string
  source: string
  admin_edited?: boolean
  updated_at?: string
  updated_by_name?: string
}

export type FoundValve = RfqValveLine & { source: string; recordId?: number }

export function emptyAsset(customerId: number): ValveAsset {
  return {
    customer_id: customerId,
    plant_id: '', size: '', valve_class: '', type: '', oem: '', model: '', serial: '',
    application: '', system: '', unit: '', bonnet_type: '', body_material: '',
    set_pressure: '', capacity: '', asme_stamp: '', spring_number: '', spring_range: '',
    act_oem: '', act_model: '', act_size: '', act_serial: '', source: 'setup',
  }
}

export function assetToLine(asset: ValveAsset): FoundValve {
  return {
    ...emptyValveLine(),
    plantId: asset.plant_id,
    size: asset.size,
    valveClass: asset.valve_class,
    type: asset.type,
    oem: asset.oem,
    model: asset.model,
    serial: asset.serial,
    application: asset.application,
    system: asset.system,
    unit: asset.unit,
    bonnetType: asset.bonnet_type,
    bodyMaterial: asset.body_material,
    setPressure: asset.set_pressure,
    capacity: asset.capacity,
    asmeStamp: asset.asme_stamp,
    springNumber: asset.spring_number,
    springRange: asset.spring_range,
    actOem: asset.act_oem,
    actModel: asset.act_model,
    actSize: asset.act_size,
    actSerial: asset.act_serial,
    source: asset.source,
    recordId: asset.id,
  }
}

function lineToAsset(customerId: number, line: RfqValveLine, source: string): ValveAsset {
  return {
    customer_id: customerId,
    plant_id: line.plantId.trim(),
    size: line.size, valve_class: line.valveClass, type: line.type, oem: line.oem,
    model: line.model, serial: line.serial, application: line.application, system: line.system,
    unit: line.unit, bonnet_type: line.bonnetType, body_material: line.bodyMaterial,
    set_pressure: line.setPressure, capacity: line.capacity, asme_stamp: line.asmeStamp,
    spring_number: line.springNumber, spring_range: line.springRange, act_oem: line.actOem,
    act_model: line.actModel, act_size: line.actSize, act_serial: line.actSerial,
    source,
  }
}

type PageQuery = {
  eq: (column: string, value: unknown) => PageQuery
  in: (column: string, values: string[]) => PageQuery
  range: (from: number, to: number) => PromiseLike<{ data: Record<string, unknown>[] | null; error: { message: string } | null }>
}

async function pageRows(table: string, columns: string, apply: (query: PageQuery) => PageQuery): Promise<Record<string, unknown>[]> {
  const rows: Record<string, unknown>[] = []
  const size = 1000
  let from = 0
  for (;;) {
    const query = apply(supabase.from(table).select(columns) as unknown as PageQuery)
    const { data, error } = await query.range(from, from + size - 1)
    if (error) throw new Error(error.message)
    const page = data ?? []
    rows.push(...page)
    if (page.length < size) break
    from += size
  }
  return rows
}

export async function findCustomerValves(customerId: number, names: string[]): Promise<{ valves: FoundValve[]; error: string | null }> {
  const cleanNames = [...new Set(names.map((name) => name.trim()).filter(Boolean))]
  try {
    const assets = await pageRows('customer_valve_assets', '*', (query) => query.eq('customer_id', customerId))
    const travelers = cleanNames.length
      ? await pageRows(
          'traveler_basic_info',
          'customer,customer_valve_id,size,pressure,manufacturer_name,manufacturer_sn,figure_number',
          (query) => query.in('customer', cleanNames),
        )
      : []
    const inventory = cleanNames.length
      ? await pageRows(
          'inventory',
          'customer,customer_id_no,size,pressure,manufacturer_name,notes',
          (query) => query.in('customer', cleanNames),
        )
      : []
    const byPid = new Map<string, FoundValve>()
    const put = (line: FoundValve, overwrite: boolean) => {
      const key = line.plantId.trim().toLowerCase()
      if (!key) return
      if (!overwrite && byPid.has(key)) return
      byPid.set(key, line)
    }
    for (const row of inventory) {
      put(assetToLine({
        ...emptyAsset(customerId),
        plant_id: String(row.customer_id_no ?? ''),
        size: String(row.size ?? ''),
        valve_class: String(row.pressure ?? ''),
        oem: String(row.manufacturer_name ?? ''),
        source: 'Inventory',
      }), false)
    }
    for (const row of travelers) {
      put(assetToLine({
        ...emptyAsset(customerId),
        plant_id: String(row.customer_valve_id ?? ''),
        size: String(row.size ?? ''),
        valve_class: String(row.pressure ?? ''),
        oem: String(row.manufacturer_name ?? ''),
        serial: String(row.manufacturer_sn ?? ''),
        model: String(row.figure_number ?? ''),
        source: 'Traveler',
      }), true)
    }
    for (const row of assets) {
      put(assetToLine({ ...(row as unknown as ValveAsset), source: 'Customer valves' }), true)
    }
    const valves = [...byPid.values()].sort((a, b) => a.plantId.localeCompare(b.plantId, undefined, { numeric: true }))
    return { valves, error: null }
  } catch (error) {
    return { valves: [], error: error instanceof Error ? error.message : 'Could not load valves' }
  }
}

export async function saveNewAssetsFromRfq(customerId: number, lines: RfqValveLine[]): Promise<string | null> {
  for (const line of lines) {
    const plantId = line.plantId.trim()
    if (!plantId || line.type.trim() === 'Labor') continue
    const { data, error } = await supabase
      .from('customer_valve_assets')
      .select('id')
      .eq('customer_id', customerId)
      .ilike('plant_id', plantId)
      .limit(1)
    if (error) return error.message
    if (data && data.length) continue
    const { error: insertError } = await supabase.from('customer_valve_assets').insert(lineToAsset(customerId, line, 'RFQ'))
    if (insertError && !/duplicate|unique/i.test(insertError.message)) return insertError.message
  }
  return null
}

export async function saveValveAsset(asset: ValveAsset, actorName: string, adminEdited: boolean): Promise<string | null> {
  const body = {
    ...asset,
    plant_id: asset.plant_id.trim(),
    admin_edited: adminEdited,
    updated_at: new Date().toISOString(),
    updated_by_name: actorName,
  }
  if (asset.id) {
    const { data, error } = await supabase.from('customer_valve_assets').update(body).eq('id', asset.id).select('id').maybeSingle()
    return saveRefusal(data, error)
  }
  const { data, error } = await supabase.from('customer_valve_assets').insert(body).select('id').maybeSingle()
  return saveRefusal(data, error)
}

export async function deleteValveAsset(id: number): Promise<string | null> {
  const { data, error } = await supabase.from('customer_valve_assets').delete().eq('id', id).select('id').maybeSingle()
  return saveRefusal(data, error)
}

export async function loadCustomerAssets(customerId: number): Promise<{ rows: ValveAsset[]; error: string | null }> {
  const { data, error } = await supabase.from('customer_valve_assets').select('*').eq('customer_id', customerId).order('plant_id')
  if (error) return { rows: [], error: error.message }
  return { rows: (data ?? []) as ValveAsset[], error: null }
}
