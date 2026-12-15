import { RFQ_OEMS } from './rfqOems'
import {
  RFQ_ACTUATOR_TYPES,
  RFQ_ASME,
  RFQ_BILLING,
  RFQ_BONNET,
  RFQ_CALIBRATION,
  RFQ_DELIVERY,
  RFQ_END_TYPES,
  RFQ_FAIL_MODES,
  RFQ_JOB_TYPES,
  RFQ_MACHINING,
  RFQ_MANUAL_AUTO,
  RFQ_OLD_PARTS,
  RFQ_PARTS_BY,
  RFQ_PREVISIT,
  RFQ_SCHEDULES,
  RFQ_SCREENING,
  RFQ_SERVICE_TYPES,
  RFQ_SITE_ROLE,
  RFQ_SPECIAL_EQUIPMENT,
  RFQ_SYSTEMS,
  RFQ_TAG_PIC,
  RFQ_TRIM_KIT,
  RFQ_TRIM_QUOTE,
  RFQ_WORK_SCOPES,
  RFQ_YES_NO,
} from './salesForms'
import { saveRefusal } from './rfqSave'
import { supabase } from './supabase'

export const RFQ_LIST_CATEGORIES: Array<{ key: string; label: string; fallback: readonly string[] }> = [
  { key: 'rfq_job_type', label: 'Job type', fallback: RFQ_JOB_TYPES },
  { key: 'rfq_site_role', label: 'Crane, scaffold, rig points', fallback: RFQ_SITE_ROLE },
  { key: 'rfq_competitive', label: 'Competitive pricing', fallback: RFQ_YES_NO },
  { key: 'rfq_billing', label: 'Billing', fallback: RFQ_BILLING },
  { key: 'rfq_old_parts', label: 'Old parts', fallback: RFQ_OLD_PARTS },
  { key: 'rfq_parts_delivery', label: 'Parts delivery', fallback: RFQ_DELIVERY },
  { key: 'rfq_parts_by', label: 'Parts by', fallback: RFQ_PARTS_BY },
  { key: 'rfq_screening', label: 'Screening', fallback: RFQ_SCREENING },
  { key: 'rfq_previsit', label: 'Pre-visit', fallback: RFQ_PREVISIT },
  { key: 'rfq_special_equipment', label: 'Special equipment', fallback: RFQ_SPECIAL_EQUIPMENT },
  { key: 'rfq_machining', label: 'Machining', fallback: RFQ_MACHINING },
  { key: 'rfq_calibration', label: 'Calibrations', fallback: RFQ_CALIBRATION },
  { key: 'rfq_system', label: 'System', fallback: RFQ_SYSTEMS },
  { key: 'rfq_work_scope', label: 'Work scope', fallback: RFQ_WORK_SCOPES },
  { key: 'rfq_bonnet', label: 'Bonnet', fallback: RFQ_BONNET },
  { key: 'rfq_asme', label: 'ASME stamp', fallback: RFQ_ASME },
  { key: 'rfq_trim_quote', label: 'Quote trim', fallback: RFQ_TRIM_QUOTE },
  { key: 'rfq_trim_kit', label: 'Trim kit', fallback: RFQ_TRIM_KIT },
  { key: 'rfq_tag_pic', label: 'Tag picture', fallback: RFQ_TAG_PIC },
  { key: 'rfq_end_type', label: 'End type', fallback: RFQ_END_TYPES },
  { key: 'rfq_service_type', label: 'Service type', fallback: RFQ_SERVICE_TYPES },
  { key: 'rfq_fail_mode', label: 'Fail mode', fallback: RFQ_FAIL_MODES },
  { key: 'rfq_actuator_type', label: 'Actuator type', fallback: RFQ_ACTUATOR_TYPES },
  { key: 'rfq_manual_auto', label: 'Manual or auto', fallback: RFQ_MANUAL_AUTO },
  { key: 'rfq_schedule', label: 'Schedule', fallback: RFQ_SCHEDULES },
]

export type RfqLists = Record<string, string[]>

export function fallbackLists(): RfqLists {
  return Object.fromEntries(RFQ_LIST_CATEGORIES.map((row) => [row.key, [...row.fallback]]))
}

export async function loadRfqLists(): Promise<RfqLists> {
  const lists = fallbackLists()
  const { data, error } = await supabase
    .from('lookup_values')
    .select('category,value,sort_order')
    .like('category', 'rfq_%')
    .order('sort_order')
    .order('id')
    .limit(2000)
  if (error || !data) return lists
  const grouped: Record<string, string[]> = {}
  for (const row of data as Array<{ category: string; value: string }>) {
    if (!row.value) continue
    grouped[row.category] = grouped[row.category] ?? []
    grouped[row.category].push(row.value)
  }
  for (const [key, values] of Object.entries(grouped)) {
    if (values.length) lists[key] = values
  }
  return lists
}

export async function loadOemOptions(): Promise<string[]> {
  const names = new Set<string>(RFQ_OEMS)
  const { data } = await supabase.from('manufacturers').select('name').order('name').limit(2000)
  for (const row of (data ?? []) as Array<{ name: string | null }>) {
    const name = (row.name ?? '').trim()
    if (name) names.add(name)
  }
  return [...names].sort((a, b) => a.localeCompare(b))
}

export type LookupRow = { id: number; category: string; value: string; sort_order: number }

export async function loadLookupCategory(category: string): Promise<{ rows: LookupRow[]; error: string | null }> {
  const { data, error } = await supabase
    .from('lookup_values')
    .select('id,category,value,sort_order')
    .eq('category', category)
    .order('sort_order')
    .order('id')
  if (error) return { rows: [], error: error.message }
  return { rows: (data ?? []) as LookupRow[], error: null }
}

export async function saveLookupRows(rows: LookupRow[]): Promise<string | null> {
  for (const [index, row] of rows.entries()) {
    const { data, error } = await supabase.from('lookup_values').update({ value: row.value, sort_order: index }).eq('id', row.id).select('id').maybeSingle()
    const refusal = saveRefusal(data, error)
    if (refusal) return refusal
  }
  return null
}

export async function addLookupRow(category: string, value: string, sortOrder: number): Promise<string | null> {
  const { data, error } = await supabase.from('lookup_values').insert({ category, value, sort_order: sortOrder }).select('id').maybeSingle()
  return saveRefusal(data, error)
}

export async function deleteLookupRow(id: number): Promise<string | null> {
  const { data, error } = await supabase.from('lookup_values').delete().eq('id', id).select('id').maybeSingle()
  return saveRefusal(data, error)
}
