import { describe, expect, it } from 'vitest'
import {
  authCustomerVisible,
  companyTagLabel,
  customerVisibleForCompany,
  pickOwnCompany,
  planCustomerImport,
  rejectMillenniumWorkbook,
  sharedCompanyNote,
} from './customerCompanies'

const js = { id: 'js', name: 'JS Valve', slug: 'js-valve' }
const vsi = { id: 'vsi', name: 'VSI', slug: 'vsi' }
const allied = { id: 'allied', name: 'Allied Valve', slug: 'allied-valve' }

describe('customer visibility', () => {
  it('lets a member see a shared customer and hides it from everyone else', () => {
    expect(authCustomerVisible({ orgIds: ['js', 'vsi'], memberOf: ['js'], isSuperAdmin: false })).toBe(true)
    expect(authCustomerVisible({ orgIds: ['js', 'vsi'], memberOf: ['allied'], isSuperAdmin: false })).toBe(false)
    expect(authCustomerVisible({ orgIds: ['vsi'], memberOf: ['js'], isSuperAdmin: false })).toBe(false)
  })

  it('lets a super admin see a customer with no company, and hides that row from a member', () => {
    expect(authCustomerVisible({ orgIds: [], memberOf: ['js'], isSuperAdmin: true })).toBe(true)
    expect(authCustomerVisible({ orgIds: [], memberOf: ['js'], isSuperAdmin: false })).toBe(false)
    expect(customerVisibleForCompany([], 'js', { includeUnassigned: false })).toBe(false)
    expect(customerVisibleForCompany([], 'js', { includeUnassigned: true })).toBe(true)
  })

  it('follows the selected company, including a customer shared by both', () => {
    expect(customerVisibleForCompany(['js', 'vsi'], 'js')).toBe(true)
    expect(customerVisibleForCompany(['js', 'vsi'], 'vsi')).toBe(true)
    expect(customerVisibleForCompany(['js'], 'vsi')).toBe(false)
  })
})

describe('customer import', () => {
  it('adds the company onto an existing name instead of creating another customer', () => {
    const existing = [{ id: 4, name: 'Acme', organizationIds: ['js'] }]
    expect(planCustomerImport(existing, '  acme ', 'vsi')).toEqual({
      action: 'add-company',
      id: 4,
      organizationIds: ['js', 'vsi'],
    })
    expect(planCustomerImport(existing, 'New Plant', 'vsi')).toEqual({
      action: 'create',
      organizationIds: ['vsi'],
    })
  })

  it('allows the Millennium workbook only for Millennium', () => {
    expect(rejectMillenniumWorkbook(true, { name: 'Millennium', slug: 'millennium' })).toBeNull()
    expect(rejectMillenniumWorkbook(true, js)).toBe("This is Millennium's copy. Use the J-S workbook.")
    expect(rejectMillenniumWorkbook(false, js)).toBeNull()
  })
})

describe('company labels', () => {
  it('picks the one company a person belongs to when the header switcher is off', () => {
    expect(pickOwnCompany([vsi])?.id).toBe('vsi')
    expect(pickOwnCompany([vsi, js])?.slug).toBe('js-valve')
  })

  it('shows the other companies on a shared customer', () => {
    expect(sharedCompanyNote(['js', 'vsi', 'allied'], [js, vsi, allied], 'js')).toBe('Shared with VSI, Allied Valve')
    expect(sharedCompanyNote(['js'], [js, vsi], 'js')).toBe('')
    expect(companyTagLabel([], [js])).toBe('Needs a company')
  })
})
