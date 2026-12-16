import { loadCustomersWithSalesRep, normalizeCustomerNameKey } from './customers'
import { supabase } from './supabase'

export type CompanyRef = {
  id: string
  name: string
  slug: string
}

export type CustomerCompanyRow = {
  id: number
  name: string
  /** Null when the organization_ids column is not in the database yet. */
  organizationIds: string[] | null
}

/** Same rule as public.auth_customer_visible. An empty list is only for a super admin. */
export function authCustomerVisible(input: {
  orgIds: string[]
  memberOf: string[]
  isSuperAdmin: boolean
}): boolean {
  if (input.isSuperAdmin) return true
  if (input.orgIds.length === 0) return false
  return input.orgIds.some((id) => input.memberOf.includes(id))
}

/**
 * Dropdowns follow the company selected in the header.
 * When that company is unknown, keep the row (the database policy already limits it).
 * A missing organization_ids column means the SQL has not been run, so nothing is hidden.
 */
export function customerVisibleForCompany(
  organizationIds: string[] | null | undefined,
  companyId: string | null,
  options?: { includeUnassigned?: boolean },
): boolean {
  if (organizationIds == null) return true
  if (!companyId) return true
  if (organizationIds.length === 0) return Boolean(options?.includeUnassigned)
  return organizationIds.includes(companyId)
}

export function filterCustomersForCompany<T extends { organizationIds?: string[] | null }>(
  rows: T[],
  companyId: string | null,
  options?: { columnReady?: boolean; includeUnassigned?: boolean },
): T[] {
  if (options?.columnReady === false) return rows
  return rows.filter((row) =>
    customerVisibleForCompany(row.organizationIds, companyId, {
      includeUnassigned: options?.includeUnassigned,
    }),
  )
}

/** When the header switcher is off, one membership is that person's company. */
export function pickOwnCompany<T extends CompanyRef>(companies: T[]): T | null {
  if (companies.length === 0) return null
  if (companies.length === 1) return companies[0]
  return companies.find((company) => company.slug === 'js-valve') ?? [...companies].sort((a, b) => a.name.localeCompare(b.name))[0]
}

export function isMillenniumCompany(company: { name?: string | null; slug?: string | null } | null | undefined): boolean {
  const slug = (company?.slug ?? '').trim().toLowerCase()
  const name = (company?.name ?? '').trim().toLowerCase()
  return slug === 'millennium' || name === 'millennium'
}

/** Millennium's workbook is allowed only when that company is the one being imported. */
export function rejectMillenniumWorkbook(
  sheetMarksMillennium: boolean,
  company: { name?: string | null; slug?: string | null } | null | undefined,
): string | null {
  if (sheetMarksMillennium && !isMillenniumCompany(company)) {
    return "This is Millennium's copy. Use the J-S workbook."
  }
  return null
}

/** An existing customer gains the company. A new name starts with that company. */
export function planCustomerImport(
  existing: CustomerCompanyRow[],
  incomingName: string,
  companyId: string,
): { action: 'create'; organizationIds: string[] } | { action: 'add-company'; id: number; organizationIds: string[] } {
  const key = normalizeCustomerNameKey(incomingName)
  const match = existing.find((row) => normalizeCustomerNameKey(row.name) === key)
  if (!match) {
    return { action: 'create', organizationIds: companyId ? [companyId] : [] }
  }
  const current = match.organizationIds ?? []
  const organizationIds = companyId && !current.includes(companyId) ? [...current, companyId] : current
  return { action: 'add-company', id: match.id, organizationIds }
}

export function sharedCompanyNote(
  organizationIds: string[] | null | undefined,
  companies: CompanyRef[],
  selectedCompanyId: string | null,
): string {
  const ids = organizationIds ?? []
  if (ids.length < 2) return ''
  const names = companies
    .filter((company) => ids.includes(company.id) && company.id !== selectedCompanyId)
    .map((company) => company.name)
    .filter(Boolean)
  if (names.length === 0) return ''
  return `Shared with ${names.join(', ')}`
}

/**
 * Every canonical name, including customers of other companies.
 * The year-compare report uses these only to roll spellings together.
 * Reading them through the customer list would hide names and change the totals.
 */
export async function loadCanonicalCustomerNames(): Promise<string[]> {
  const { data, error } = await supabase.rpc('customer_names_for_reports')
  if (!error && Array.isArray(data)) {
    return data
      .map((row) => String((row as { name?: string }).name ?? '').trim())
      .filter(Boolean)
  }
  const loaded = await loadCustomersWithSalesRep()
  return loaded.data.map((row) => row.name.trim()).filter(Boolean)
}

export function companyTagLabel(
  organizationIds: string[] | null | undefined,
  companies: CompanyRef[],
): string {
  if (organizationIds == null) return ''
  if (organizationIds.length === 0) return 'Needs a company'
  const names = organizationIds.map((id) => companies.find((company) => company.id === id)?.name || 'Company')
  return names.join(', ')
}
