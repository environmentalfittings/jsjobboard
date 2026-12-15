import { saveRefusal } from './rfqSave'
import { supabase } from './supabase'

export type RfqSetting = {
  key: string
  label: string
  group_name: string
  number_value: number | string | null
  text_value: string | null
  unit: string
  sort_order: number
  admin_edited: boolean
  updated_at: string
  updated_by_name: string
}

export async function loadRfqSettings(): Promise<{ rows: RfqSetting[]; error: string | null }> {
  const { data, error } = await supabase.from('rfq_settings').select('*').order('sort_order')
  if (error) return { rows: [], error: error.message }
  return {
    rows: (data ?? []) as RfqSetting[],
    error: null,
  }
}

export async function saveRfqSetting(row: RfqSetting, actorName: string): Promise<string | null> {
  const { data, error } = await supabase.from('rfq_settings').update({
    label: row.label,
    number_value: row.number_value,
    text_value: row.text_value,
    admin_edited: true,
    updated_at: new Date().toISOString(),
    updated_by_name: actorName,
  }).eq('key', row.key).select('key').maybeSingle()
  return saveRefusal(data, error)
}

export function settingNumber(rows: RfqSetting[], key: string): number | null {
  const row = rows.find((item) => item.key === key)
  if (!row || row.number_value == null || row.number_value === '') return null
  const value = Number(row.number_value)
  if (!Number.isFinite(value)) return null
  return value
}

export async function nextNumberIsFree(prefix: string, nextNumber: number): Promise<string | null> {
  const { data, error } = await supabase.from('sales_forms').select('rfq_number').not('rfq_number', 'is', null).limit(5000)
  if (error) return error.message
  let max = 0
  for (const row of (data ?? []) as Array<{ rfq_number: string | null }>) {
    const value = row.rfq_number ?? ''
    if (!value.startsWith(`${prefix}-`)) continue
    const number = Number(value.slice(prefix.length + 1))
    if (Number.isFinite(number) && number > max) max = number
  }
  if (nextNumber <= max) return `Next number must be higher than ${max}. Deleted numbers are not reused.`
  return null
}

export type LaborStandard = {
  id: number
  valve_type: string
  size: string
  valve_class: string
  labor_key: string
  valve_info: string
  disassemble: number | string | null
  machine: number | string | null
  shop_repair: number | string | null
  field_repair: number | string | null
  assemble: number | string | null
  actuator: number | string | null
  tool_desc: string
  tool_pn: string
  admin_edited: boolean
  updated_at: string
  updated_by_name: string
}

export async function loadLaborStandards(): Promise<{ rows: LaborStandard[]; error: string | null }> {
  const rows: LaborStandard[] = []
  const size = 1000
  let from = 0
  for (;;) {
    const { data, error } = await supabase.from('rfq_labor_standards').select('*').order('labor_key').range(from, from + size - 1)
    if (error) return { rows, error: error.message }
    const page = (data ?? []) as LaborStandard[]
    rows.push(...page)
    if (page.length < size) break
    from += size
  }
  return { rows, error: null }
}

export async function saveLaborStandard(row: Omit<LaborStandard, 'id' | 'updated_at'> & { id?: number }, actorName: string, markEdited = true): Promise<string | null> {
  const body = {
    ...row,
    labor_key: `${row.valve_type} ${row.size} ${row.valve_class}`.trim().toLowerCase(),
    admin_edited: markEdited,
    updated_at: new Date().toISOString(),
    updated_by_name: actorName,
  }
  if (row.id) {
    const { data, error } = await supabase.from('rfq_labor_standards').update(body).eq('id', row.id).select('id').maybeSingle()
    return saveRefusal(data, error)
  }
  const { data, error } = await supabase.from('rfq_labor_standards').insert(body).select('id').maybeSingle()
  return saveRefusal(data, error)
}

export async function deleteLaborStandard(id: number): Promise<string | null> {
  const { data, error } = await supabase.from('rfq_labor_standards').delete().eq('id', id).select('id').maybeSingle()
  return saveRefusal(data, error)
}
