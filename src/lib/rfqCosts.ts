import type { Rates } from './rfqEstimate'
import { saveRefusal } from './rfqSave'
import { supabase } from './supabase'

export type VendorLine = { id: string; vendor: string; notes: string; po: string }

export type RfqCostDoc = {
  partsCost: Record<string, string>
  otherCharges: string
  priceToQuote: string
  priceLocked: boolean
  rates: Rates
  rateStamp: string
  partsMargin: number | null
  flightRates: Partial<Record<'flight_1' | 'flight_2' | 'flight_3' | 'flight_4', number | null>>
  frozen: boolean
  vendors: VendorLine[]
}

export function emptyCostDoc(): RfqCostDoc {
  return {
    partsCost: {},
    otherCharges: '',
    priceToQuote: '',
    priceLocked: false,
    rates: {},
    rateStamp: '',
    partsMargin: null,
    flightRates: {},
    frozen: false,
    vendors: [],
  }
}

export function normalizeCostDoc(raw: unknown): RfqCostDoc {
  const source = raw && typeof raw === 'object' ? raw as Partial<RfqCostDoc> : {}
  return {
    ...emptyCostDoc(),
    ...source,
    partsCost: source.partsCost ?? {},
    rates: source.rates ?? {},
    flightRates: source.flightRates ?? {},
    partsMargin: source.partsMargin ?? null,
    frozen: Boolean(source.frozen),
    vendors: Array.isArray(source.vendors) ? source.vendors : [],
  }
}

export async function loadFormCosts(formId: number): Promise<{ doc: RfqCostDoc | null; error: string | null; hidden: boolean }> {
  const { data, error } = await supabase.from('sales_form_costs').select('costs').eq('form_id', formId).maybeSingle()
  if (error) {
    const hidden = /permission|row-level|not authorized|42501/i.test(error.message)
    return { doc: null, error: hidden ? null : error.message, hidden }
  }
  if (!data) return { doc: emptyCostDoc(), error: null, hidden: false }
  return { doc: normalizeCostDoc((data as { costs: unknown }).costs), error: null, hidden: false }
}

export async function saveFormCosts(formId: number, doc: RfqCostDoc, actorName: string): Promise<string | null> {
  const { data, error } = await supabase.from('sales_form_costs').upsert({
    form_id: formId,
    costs: doc,
    updated_at: new Date().toISOString(),
    updated_by_name: actorName,
  }).select('form_id').maybeSingle()
  return saveRefusal(data, error)
}

export const RATE_LABELS: Record<string, string> = {
  tech_reg: 'tech regular rate',
  tech_ot: 'tech overtime rate',
  tech_dt: 'tech double-time rate',
  super_reg: 'supervisor regular rate',
  super_ot: 'supervisor overtime rate',
  super_dt: 'supervisor double-time rate',
  shop_mechanic: 'shop mechanic rate',
  shop_machinist: 'shop machinist rate',
  runner: 'runner rate',
  mile: 'mile rate',
  hotel: 'hotel rate',
  per_diem: 'per diem rate',
  flight_1: 'first flight allowance',
  flight_2: 'second flight allowance',
  flight_3: 'third flight allowance',
  flight_4: 'fourth flight allowance',
}
