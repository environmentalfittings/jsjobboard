import { supabase } from './supabase'

export type RfqHubspotRow = {
  form_id: number
  ticket_id: string | null
  ticket_url: string | null
  company_id: string | null
  stage: string
  stage_closed: boolean
  owner_name: string
  netsuite_estimate: string
  outcome: string
  warnings: string[]
  error: string | null
  dirty_at: string | null
  synced_at: string | null
}

export type HubspotCompany = { id: string; name: string; domain: string; city: string }

export type HubspotSetupResult = {
  mode: 'test' | 'live'
  portalId: string
  accountType: string
  missing: string[]
  missingExisting: string[]
  rfqNumberUnique: boolean
  pipelines: Array<{ id: string; label: string; stages: Array<{ id: string; label: string; closed: boolean }> }>
  pipelineId: string
  stageId: string
}

type Reply = {
  status?: 'ok' | 'synced' | 'busy' | 'off' | 'skipped' | 'failed'
  error?: string
  companies?: HubspotCompany[]
  setup?: HubspotSetupResult
}

// Named one by one: staff cannot read every column, so "*" would be refused.
const COLUMNS = 'form_id,ticket_id,ticket_url,company_id,stage,stage_closed,owner_name,netsuite_estimate,outcome,warnings,error,dirty_at,synced_at'

async function call(body: Record<string, unknown>): Promise<Reply> {
  const { data, error } = await supabase.functions.invoke('hubspot-sync', { body })
  if (!error) return (data ?? {}) as Reply
  const context = (error as { context?: unknown }).context
  if (context instanceof Response) {
    if (context.status === 404) {
      const reply = await context.json().catch(() => null) as Reply | null
      return { status: 'failed', error: reply?.error ?? 'The HubSpot connection is not installed yet.' }
    }
    const reply = await context.json().catch(() => null) as Reply | null
    if (reply?.error) return { ...reply, status: 'failed' }
  }
  return { status: 'failed', error: 'The HubSpot connection did not answer.' }
}

/** Never throws, so it cannot get in the way of saving an RFQ. */
export async function sendRfqToHubspot(formId: number): Promise<Reply> {
  return call({ action: 'sync', formId }).catch(() => ({ status: 'failed' as const, error: 'The HubSpot connection did not answer.' }))
}

export const searchHubspotCompanies = (formId: number, query: string) => call({ action: 'companies', formId, query })

export const matchHubspotCompany = (formId: number, company: HubspotCompany) =>
  call({ action: 'match', formId, companyId: company.id, companyName: company.name })

export const checkHubspotSetup = (create: boolean) => call({ action: 'setup', create })

/** ready is false until the SQL has been run. */
export async function loadRfqHubspot(formId: number): Promise<{ ready: boolean; row: RfqHubspotRow | null }> {
  const { data, error } = await supabase.from('sales_form_hubspot').select(COLUMNS).eq('form_id', formId).maybeSingle()
  return error ? { ready: false, row: null } : { ready: true, row: data as RfqHubspotRow | null }
}

export async function loadHubspotAmount(formId: number): Promise<number | null> {
  const { data, error } = await supabase.rpc('rfq_hubspot_amount', { p_form_id: formId })
  return error || data == null ? null : Number(data)
}

export function hubspotState(row: RfqHubspotRow | null): { label: string; tone: '' | 'ok' | 'w' } {
  if (row?.error) return { label: 'Not sent', tone: 'w' }
  if (!row?.ticket_id) return { label: row?.dirty_at ? 'Waiting to send' : 'Not in HubSpot', tone: '' }
  if (row.dirty_at) return { label: 'Changes waiting', tone: '' }
  return { label: 'Up to date', tone: 'ok' }
}
