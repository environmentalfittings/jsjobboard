import { useEffect, useState } from 'react'
import { useAuth } from '../contexts/AuthContext'
import { useEmployees } from '../hooks/useEmployees'
import { supabase } from './supabase'

/**
 * Same rule as public.auth_is_salesman():
 * employees.is_salesman, or technicians.role = sales.
 * The app maps the sales role to technician, so this checks the employee flag
 * and the technician row, not the mapped app role.
 */
export function isSalesmanAccount(input: {
  employeeIsSalesman: boolean
  technicianRole: string | null
}): boolean {
  if (input.employeeIsSalesman) return true
  return (input.technicianRole ?? '').trim().toLowerCase() === 'sales'
}

export function useSalesAccess() {
  const { user, role, username } = useAuth()
  const { employees } = useEmployees()
  const [technicianRole, setTechnicianRole] = useState<string | null>(null)

  useEffect(() => {
    if (!user?.id) {
      setTechnicianRole(null)
      return
    }
    let cancelled = false
    void supabase
      .from('technicians')
      .select('role')
      .eq('user_id', user.id)
      .maybeSingle()
      .then(({ data }) => {
        if (!cancelled) setTechnicianRole(data?.role ? String(data.role) : null)
      })
    return () => {
      cancelled = true
    }
  }, [user?.id])

  const employee = employees.find((row) => row.auth_user_id === user?.id && row.is_active)
  const salesman = isSalesmanAccount({
    employeeIsSalesman: Boolean(employee?.is_salesman),
    technicianRole,
  })
  const isAdmin = role === 'admin'
  const isManager = role === 'manager'
  const signedInName = employee?.full_name?.trim() || username || ''

  return {
    userId: user?.id ?? null,
    actorName: signedInName,
    role,
    canFill: role !== 'viewer',
    isAdmin,
    isManager,
    isSalesman: salesman,
    canReadCosts: isAdmin || isManager || salesman,
    canEditSalesRecords: isAdmin || isManager || salesman,
    canEditSetup: isAdmin,
    canCreateCustomer: isAdmin || isManager,
    reps: employees.filter((row) => row.is_active && row.is_salesman).map((row) => row.full_name).filter(Boolean),
    people: employees.filter((row) => row.is_active && row.full_name.trim()).map((row) => row.full_name),
  }
}
