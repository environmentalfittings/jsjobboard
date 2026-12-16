import { useEffect, useMemo, useState } from 'react'
import { useAuth } from '../contexts/AuthContext'
import { useOrganization } from '../contexts/OrganizationContext'
import { loadCustomersWithSalesRep, normalizeCustomerNameKey } from '../lib/customers'
import { pickOwnCompany, sharedCompanyNote, type CompanyRef } from '../lib/customerCompanies'
import { supabase } from '../lib/supabase'

type OwnCompany = {
  company: CompanyRef | null
  companies: CompanyRef[]
  memberCompanyIds: string[]
  isSuperAdmin: boolean
}

function asCompany(value: unknown): CompanyRef | null {
  const row = Array.isArray(value) ? value[0] : value
  if (!row || typeof row !== 'object') return null
  const record = row as { id?: unknown; name?: unknown; slug?: unknown; is_active?: unknown }
  const id = String(record.id ?? '').trim()
  if (!id || record.is_active === false) return null
  return {
    id,
    name: String(record.name ?? '').trim() || 'Company',
    slug: String(record.slug ?? '').trim(),
  }
}

async function loadOwnCompany(userId: string): Promise<OwnCompany> {
  const [directory, memberships] = await Promise.all([
    supabase.from('organizations').select('id,name,slug,is_active').eq('is_active', true).order('name'),
    supabase
      .from('organization_members')
      .select('organization_id,role,can_access,organization:organizations(id,name,slug,is_active)')
      .eq('user_id', userId)
      .eq('can_access', true),
  ])
  const companies = ((directory.data ?? []) as unknown[])
    .map((row) => asCompany(row))
    .filter((row): row is CompanyRef => Boolean(row))
  const memberCompanies: CompanyRef[] = []
  let isSuperAdmin = false
  for (const row of (memberships.data ?? []) as { role?: string; organization?: unknown; organization_id?: string }[]) {
    if (String(row.role ?? '') === 'super_admin') isSuperAdmin = true
    const company = asCompany(row.organization) ?? companies.find((item) => item.id === row.organization_id) ?? null
    if (company && !memberCompanies.some((item) => item.id === company.id)) memberCompanies.push(company)
  }
  return {
    company: pickOwnCompany(memberCompanies),
    companies,
    memberCompanyIds: memberCompanies.map((company) => company.id),
    isSuperAdmin,
  }
}

const EMPTY: OwnCompany = { company: null, companies: [], memberCompanyIds: [], isSuperAdmin: false }

/**
 * The company whose customers should be listed.
 * When the header switcher is on, that is the company selected there.
 * When it is off, that is the person's own company. The production flag is left as it is.
 */
export function useCustomerCompany() {
  const { user } = useAuth()
  const org = useOrganization()
  const [own, setOwn] = useState<OwnCompany>(EMPTY)
  const [ownLoading, setOwnLoading] = useState(false)

  useEffect(() => {
    if (org.loading || org.orgsEnabled) {
      setOwnLoading(false)
      return
    }
    if (!user?.id) {
      setOwn(EMPTY)
      setOwnLoading(false)
      return
    }
    let cancelled = false
    setOwnLoading(true)
    void loadOwnCompany(user.id).then((result) => {
      if (cancelled) return
      setOwn(result)
      setOwnLoading(false)
    })
    return () => {
      cancelled = true
    }
  }, [org.loading, org.orgsEnabled, user?.id])

  return useMemo(() => {
    if (org.orgsEnabled) {
      const memberCompanyIds = org.memberships.filter((row) => row.can_access).map((row) => row.organization_id)
      const companies = org.organizations.map((company) => ({
        id: company.id,
        name: company.name,
        slug: company.slug,
      }))
      return {
        loading: org.loading,
        multiCompanyOn: true,
        companyId: org.activeOrganization?.id ?? null,
        companyName: org.activeOrganization?.name ?? null,
        companySlug: org.activeOrganization?.slug ?? null,
        companies,
        memberCompanyIds,
        isSuperAdmin: org.isOrgSuperAdmin,
      }
    }
    return {
      loading: org.loading || ownLoading,
      multiCompanyOn: false,
      companyId: own.company?.id ?? null,
      companyName: own.company?.name ?? null,
      companySlug: own.company?.slug ?? null,
      companies: own.companies,
      memberCompanyIds: own.memberCompanyIds,
      isSuperAdmin: own.isSuperAdmin,
    }
  }, [org, own, ownLoading])
}

export function useCustomerShareNotes() {
  const company = useCustomerCompany()
  const [notes, setNotes] = useState<Map<string, string>>(new Map())
  const companyKey = company.companies.map((item) => item.id).join(',')
  useEffect(() => {
    if (company.loading) return
    let cancelled = false
    void loadCustomersWithSalesRep().then((result) => {
      if (cancelled) return
      const next = new Map<string, string>()
      for (const row of result.data) {
        const note = sharedCompanyNote(row.organizationIds, company.companies, company.companyId)
        if (note) next.set(normalizeCustomerNameKey(row.name), note)
      }
      setNotes(next)
    })
    return () => {
      cancelled = true
    }
  }, [company.loading, company.companyId, company.companies, companyKey])
  return (name: string | null | undefined) => notes.get(normalizeCustomerNameKey(name)) ?? ''
}
