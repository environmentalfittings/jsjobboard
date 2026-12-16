import { findCustomerByName, loadCustomersWithSalesRep, normalizeCustomerNameKey, type CustomerSalesRepRow } from './customers'
import { saveRefusal } from './rfqSave'
import { supabase } from './supabase'

export type CustomerContact = { name: string; jobTitle: string; email: string; phone: string }

export type CustomerDetails = {
  customer_id: number
  bill_street: string
  bill_suite: string
  bill_city: string
  bill_state: string
  bill_zip: string
  bill_country: string
  ship_street: string
  ship_suite: string
  ship_city: string
  ship_state: string
  ship_zip: string
  ship_street_2: string
  ship_city_2: string
  ship_state_2: string
  ship_zip_2: string
  phone: string
  email: string
  attention: string
  salesperson: string
  hours_to_site: number | string | null
  miles_to_site: number | string | null
  rep_employee_id: string | null
  previous_names: string[]
  tax_status: string
  tax_number: string
  contacts: CustomerContact[]
  admin_edited: boolean
  updated_at: string
  updated_by_name: string
}

export type SalesCustomer = CustomerSalesRepRow & {
  salesRepName: string
  details: CustomerDetails | null
  aliasNames: string[]
}

export function emptyCustomerDetails(customerId: number): CustomerDetails {
  return {
    customer_id: customerId,
    bill_street: '', bill_suite: '', bill_city: '', bill_state: '', bill_zip: '', bill_country: '',
    ship_street: '', ship_suite: '', ship_city: '', ship_state: '', ship_zip: '',
    ship_street_2: '', ship_city_2: '', ship_state_2: '', ship_zip_2: '',
    phone: '', email: '', attention: '', salesperson: '',
    hours_to_site: null, miles_to_site: null, rep_employee_id: null,
    previous_names: [], tax_status: '', tax_number: '', contacts: [],
    admin_edited: false, updated_at: '', updated_by_name: '',
  }
}

function asDetails(row: Record<string, unknown>): CustomerDetails {
  const contacts = Array.isArray(row.contacts) ? row.contacts as CustomerContact[] : []
  return {
    ...(emptyCustomerDetails(Number(row.customer_id))),
    ...row,
    customer_id: Number(row.customer_id),
    previous_names: Array.isArray(row.previous_names) ? row.previous_names.map(String) : [],
    contacts: contacts.map((item) => ({
      name: String(item?.name ?? ''),
      jobTitle: String(item?.jobTitle ?? ''),
      email: String(item?.email ?? ''),
      phone: String(item?.phone ?? ''),
    })),
    hours_to_site: row.hours_to_site == null || row.hours_to_site === '' ? null : row.hours_to_site as number | string,
    miles_to_site: row.miles_to_site == null || row.miles_to_site === '' ? null : row.miles_to_site as number | string,
    rep_employee_id: row.rep_employee_id ? String(row.rep_employee_id) : null,
    admin_edited: Boolean(row.admin_edited),
    updated_at: String(row.updated_at ?? ''),
    updated_by_name: String(row.updated_by_name ?? ''),
  } as CustomerDetails
}

async function fetchAll<T>(table: string, columns: string): Promise<{ rows: T[]; error: string | null }> {
  const rows: T[] = []
  const size = 1000
  let from = 0
  for (;;) {
    const { data, error } = await supabase.from(table).select(columns).range(from, from + size - 1)
    if (error) return { rows, error: error.message }
    const page = (data ?? []) as T[]
    rows.push(...page)
    if (page.length < size) break
    from += size
  }
  return { rows, error: null }
}

export async function loadSalesCustomers(repNames: Map<string, string>): Promise<{ customers: SalesCustomer[]; error: string | null }> {
  const loaded = await loadCustomersWithSalesRep()
  if (loaded.error) return { customers: [], error: loaded.error }
  const details = await fetchAll<Record<string, unknown>>('customer_details', '*')
  const aliases = await fetchAll<{ alias_text: string; customer_id: number }>('customer_aliases', 'alias_text,customer_id')
  const detailById = new Map<number, CustomerDetails>()
  if (!details.error) {
    for (const row of details.rows) detailById.set(Number(row.customer_id), asDetails(row))
  }
  const aliasById = new Map<number, string[]>()
  if (!aliases.error) {
    for (const row of aliases.rows) {
      const list = aliasById.get(Number(row.customer_id)) ?? []
      list.push(row.alias_text)
      aliasById.set(Number(row.customer_id), list)
    }
  }
  const customers = loaded.data.map((row) => ({
    ...row,
    salesRepName: row.sales_rep_employee_id ? repNames.get(row.sales_rep_employee_id) ?? '' : '',
    details: detailById.get(row.id) ?? null,
    aliasNames: aliasById.get(row.id) ?? [],
  }))
  return { customers, error: details.error }
}

export function customerByName(customers: SalesCustomer[], name: string): SalesCustomer | null {
  const direct = findCustomerByName(customers, name)
  if (direct) return customers.find((row) => row.id === direct.id) ?? null
  const key = normalizeCustomerNameKey(name)
  if (!key) return null
  return customers.find((row) =>
    row.aliasNames.some((alias) => normalizeCustomerNameKey(alias) === key)
    || (row.details?.previous_names ?? []).some((alias) => normalizeCustomerNameKey(alias) === key),
  ) ?? null
}

export type SiteChoice = {
  label: string
  street: string
  city: string
  state: string
  zip: string
  hours: string
  miles: string
}

export function siteChoices(customer: SalesCustomer): SiteChoice[] {
  const details = customer.details
  const hours = details?.hours_to_site == null ? '' : String(details.hours_to_site)
  const miles = details?.miles_to_site == null ? '' : String(details.miles_to_site)
  const primary: SiteChoice = {
    label: customer.name,
    street: details?.ship_street || details?.bill_street || '',
    city: details?.ship_city || details?.bill_city || '',
    state: details?.ship_state || details?.bill_state || '',
    zip: details?.ship_zip || details?.bill_zip || '',
    hours,
    miles,
  }
  const sites = [primary]
  if (details?.ship_street_2.trim()) {
    sites.push({
      label: details.ship_city_2.trim() ? `${details.ship_city_2.trim()} ship-to` : 'Second ship-to',
      street: details.ship_street_2,
      city: details.ship_city_2,
      state: details.ship_state_2,
      zip: details.ship_zip_2,
      hours,
      miles,
    })
  }
  return sites
}

export function contactChoices(customer: SalesCustomer): CustomerContact[] {
  const details = customer.details
  const contacts = [...(details?.contacts ?? [])]
  if (details?.attention && !contacts.some((row) => row.name.trim().toLowerCase() === details.attention.trim().toLowerCase())) {
    contacts.unshift({ name: details.attention, jobTitle: '', email: details.email, phone: details.phone })
  }
  return contacts.filter((row) => row.name.trim())
}

export async function saveCustomerDetails(details: CustomerDetails, actorName: string, adminEdited: boolean): Promise<string | null> {
  const { data, error } = await supabase.from('customer_details').upsert({
    ...details,
    contacts: details.contacts,
    admin_edited: adminEdited || details.admin_edited,
    updated_at: new Date().toISOString(),
    updated_by_name: actorName,
  }).select('customer_id').maybeSingle()
  return saveRefusal(data, error)
}

export async function insertCustomer(
  name: string,
  salesRepEmployeeId: string | null,
  organizationId?: string | null,
): Promise<{ id: number | null; error: string | null }> {
  const body: { name: string; sales_rep_employee_id?: string | null; organization_ids?: string[] } = { name }
  if (salesRepEmployeeId) body.sales_rep_employee_id = salesRepEmployeeId
  if (organizationId) body.organization_ids = [organizationId]
  let result = await supabase.from('customers').insert(body).select('id').single()
  if (result.error && organizationId && /organization_ids/i.test(result.error.message)) {
    delete body.organization_ids
    result = await supabase.from('customers').insert(body).select('id').single()
  }
  if (result.error) return { id: null, error: result.error.message }
  return { id: Number((result.data as { id: number }).id), error: null }
}

export async function findCustomerIdByName(name: string): Promise<number | null> {
  const { data, error } = await supabase.rpc('customer_id_by_name', { p_name: name })
  if (error || data == null || data === '') return null
  const id = Number(data)
  return Number.isFinite(id) && id > 0 ? id : null
}

export async function addCompanyToCustomer(
  customerId: number,
  organizationId: string,
  currentIds?: string[] | null,
): Promise<string | null> {
  const { error } = await supabase.rpc('customer_add_company', {
    p_customer_id: customerId,
    p_organization_id: organizationId,
  })
  if (!error) return null
  if (!/customer_add_company|schema cache|does not exist|could not find/i.test(error.message)) return error.message
  if (currentIds == null) return null
  const next = currentIds.includes(organizationId) ? currentIds : [...currentIds, organizationId]
  const update = await supabase.from('customers').update({ organization_ids: next }).eq('id', customerId)
  if (!update.error) return null
  if (/organization_ids/i.test(update.error.message)) return null
  return update.error.message
}

export async function saveCustomerCompanies(customerId: number, organizationIds: string[]): Promise<string | null> {
  const { error } = await supabase.from('customers').update({ organization_ids: organizationIds }).eq('id', customerId)
  if (!error) return null
  if (/organization_ids/i.test(error.message)) return 'Run the customer companies SQL in Supabase, then try again.'
  return error.message
}
