import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { createHubspot } from './hubspot.ts'
import type { RfqForForm } from './mapping.ts'
import { checkSetup, isPermanent, openContext, readBack, recordFailure, syncForm, type Config, type Link, type Mode, type Store } from './sync.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

function json(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
}

function readConfig(): Config {
  const mode = (Deno.env.get('HUBSPOT_MODE') ?? 'off').trim().toLowerCase()
  return {
    mode: (['test', 'live'].includes(mode) ? mode : 'off') as Mode,
    pipelineId: (Deno.env.get('HUBSPOT_PIPELINE_ID') ?? '').trim(),
    stageId: (Deno.env.get('HUBSPOT_STAGE_ID') ?? '').trim(),
    portalId: (Deno.env.get('HUBSPOT_PORTAL_ID') ?? '').trim(),
    teamId: (Deno.env.get('HUBSPOT_TEAM_ID') ?? '').trim(),
    appUrl: (Deno.env.get('APP_PUBLIC_URL') ?? 'https://jsjobboard.vercel.app').trim(),
  }
}

function must<T>(result: { data: T; error: { message: string } | null }): T {
  if (result.error) throw new Error(result.error.message)
  return result.data
}

function customerKey(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ')
}

function createStore(db: SupabaseClient): Store {
  return {
    async claim(formId) {
      return must(await db.rpc('hubspot_claim', { p_form_id: formId })) === true
    },
    async release(formId) {
      await db.from('sales_form_hubspot').update({ claimed_until: null }).eq('form_id', formId)
    },
    async link(formId) {
      return must(await db.from('sales_form_hubspot').select('*').eq('form_id', formId).maybeSingle()) as Link | null
    },
    async save(formId, values) {
      must(await db.from('sales_form_hubspot').update(values).eq('form_id', formId))
    },
    async clearDirty(formId, dirtyAt) {
      if (!dirtyAt) return
      must(await db.from('sales_form_hubspot').update({ dirty_at: null }).eq('form_id', formId).eq('dirty_at', dirtyAt))
    },
    async form(formId) {
      const row = must(await db.from('sales_forms')
        .select('id,form_kind,rfq_number,title,status,source,submitted_by_name,payload')
        .eq('id', formId).maybeSingle())
      if (!row || row.form_kind !== 'rfq') return null
      const costs = must(await db.from('sales_form_costs').select('costs').eq('form_id', formId).maybeSingle())
      const price = Number(String(costs?.costs?.priceToQuote ?? '').replace(/[$,\s]/g, '') || NaN)
      return {
        id: row.id,
        rfqNumber: row.rfq_number ?? '',
        title: row.title ?? '',
        status: row.status,
        source: row.source ?? 'job_board',
        submittedBy: row.submitted_by_name ?? '',
        payload: row.payload ?? {},
        priceToQuote: Number.isFinite(price) ? price : null,
      } satisfies RfqForForm
    },
    async files(formId) {
      return must(await db.from('sales_form_files').select('id,name,storage_path').eq('form_id', formId).order('uploaded_at')) ?? []
    },
    async download(path) {
      const { data } = await db.storage.from('sales-documents').download(path)
      return data ?? null
    },
    async companyFor(portalId, customer) {
      const row = must(await db.from('customer_hubspot_links').select('company_id')
        .eq('portal_id', portalId).eq('customer_key', customerKey(customer)).maybeSingle())
      return row?.company_id ?? null
    },
    async rememberCompany(portalId, customer, companyId, companyName, by) {
      must(await db.from('customer_hubspot_links').upsert({
        portal_id: portalId,
        customer_key: customerKey(customer),
        customer_name: customer.trim(),
        company_id: companyId,
        company_name: companyName,
        matched_by_name: by,
        matched_at: new Date().toISOString(),
      }))
    },
    async waiting(limit) {
      const rows = must(await db.from('sales_form_hubspot').select('form_id')
        .not('dirty_at', 'is', null)
        .or(`next_try_at.is.null,next_try_at.lte.${new Date().toISOString()}`)
        .order('dirty_at').limit(limit)) ?? []
      return rows.map((row: { form_id: number }) => row.form_id)
    },
    async linked(portalId, limit) {
      return must(await db.from('sales_form_hubspot').select('form_id,ticket_id')
        .eq('portal_id', portalId).not('ticket_id', 'is', null)
        .order('read_at', { ascending: true, nullsFirst: true }).limit(limit)) ?? []
    },
  }
}

function sameSecret(given: string, wanted: string): boolean {
  if (!wanted || given.length !== wanted.length) return false
  let diff = 0
  for (let i = 0; i < wanted.length; i += 1) diff |= given.charCodeAt(i) ^ wanted.charCodeAt(i)
  return diff === 0
}

// Deployed with --no-verify-jwt because the schedule has no login. Every path below checks the caller.
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  const supabaseUrl = Deno.env.get('SUPABASE_URL')
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY')
  if (!supabaseUrl || !serviceRoleKey || !anonKey) return json({ error: 'Server misconfigured' }, 500)

  const body = await req.json().catch(() => null) as { action?: string; formId?: number; query?: string; companyId?: string; companyName?: string; create?: boolean } | null
  if (!body) return json({ error: 'Invalid JSON body' }, 400)

  const config = readConfig()
  const hubspotKey = (Deno.env.get('HUBSPOT_SERVICE_KEY') ?? '').trim()
  const db = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false } })
  const store = createStore(db)

  if (body.action === 'run') {
    if (!sameSecret(req.headers.get('x-cron-secret') ?? '', Deno.env.get('HUBSPOT_CRON_SECRET') ?? '')) return json({ error: 'Unauthorized' }, 401)
    if (config.mode === 'off' || !hubspotKey) return json({ status: 'off' })
    const started = Date.now()
    const hubspot = createHubspot({ key: hubspotKey })
    try {
      const context = await openContext(hubspot, config)
      let sent = 0
      let failed = 0
      for (const formId of await store.waiting(15)) {
        if (Date.now() - started > 80000) break
        const attempts = ((await db.from('sales_form_hubspot').select('attempts').eq('form_id', formId).maybeSingle()).data?.attempts ?? 0) as number
        try {
          await syncForm({ formId, store, hubspot, config, context })
          sent += 1
        } catch (error) {
          failed += 1
          await recordFailure(store, formId, attempts, error)
        }
      }
      const read = await readBack({ store, hubspot, context })
      return json({ status: 'ok', sent, failed, read })
    } catch (error) {
      console.error('hubspot-sync run', error)
      return json({ error: error instanceof Error ? error.message : 'HubSpot sync failed' }, 502)
    }
  }

  const authHeader = req.headers.get('Authorization')
  if (!authHeader) return json({ error: 'Unauthorized' }, 401)
  const caller = createClient(supabaseUrl, anonKey, { global: { headers: { Authorization: authHeader } }, auth: { persistSession: false } })
  const { data: userData, error: userError } = await caller.auth.getUser(authHeader.replace(/^Bearer\s+/i, ''))
  if (userError || !userData.user) return json({ error: 'Unauthorized' }, 401)
  const portal = await caller.rpc('auth_is_customer_portal')
  if (portal.error || portal.data !== false) return json({ error: 'Not allowed' }, 403)
  const role = await caller.rpc('auth_sales_role')
  const salesman = await caller.rpc('auth_is_salesman')
  const isAdmin = role.data === 'admin'
  const canMatch = isAdmin || role.data === 'manager' || salesman.data === true

  if (config.mode === 'off') return json({ status: 'off' })
  if (!hubspotKey) return json({ status: 'off', error: 'HUBSPOT_SERVICE_KEY is not set.' })
  const hubspot = createHubspot({ key: hubspotKey })

  try {
    if (body.action === 'setup') {
      if (!isAdmin) return json({ error: 'Only an admin can do this.' }, 403)
      return json({ status: 'ok', setup: await checkSetup({ hubspot, config, create: body.create === true }) })
    }

    const formId = Number(body.formId)
    if (!Number.isSafeInteger(formId) || formId <= 0) return json({ error: 'Bad RFQ' }, 400)
    // Read as the caller, so row security decides whether they can see this RFQ.
    const visible = await caller.from('sales_forms').select('id,form_kind,status,payload').eq('id', formId).maybeSingle()
    if (!visible.data || visible.data.form_kind !== 'rfq') return json({ error: 'That RFQ was not found.' }, 404)

    if (body.action === 'companies') {
      if (!canMatch) return json({ error: 'Only sales, managers, and admins can match a customer.' }, 403)
      const query = String(body.query ?? '').trim()
      if (query.length < 2) return json({ status: 'ok', companies: [] })
      return json({ status: 'ok', companies: await hubspot.companies(query, false) })
    }

    const context = await openContext(hubspot, config)

    if (body.action === 'match') {
      if (!canMatch) return json({ error: 'Only sales, managers, and admins can match a customer.' }, 403)
      const customer = String(visible.data.payload?.customerName ?? '').trim()
      const companyId = String(body.companyId ?? '')
      if (!customer || !/^\d+$/.test(companyId)) return json({ error: 'Pick a company.' }, 400)
      const person = await db.from('employees').select('full_name').eq('auth_user_id', userData.user.id).maybeSingle()
      await store.rememberCompany(context.account.portalId, customer, companyId, String(body.companyName ?? '').slice(0, 200), person.data?.full_name ?? userData.user.email ?? '')
      // Other RFQs for this customer that had no company get it on the next scheduled run.
      const others = must(await db.from('sales_forms').select('id').eq('form_kind', 'rfq').eq('payload->>customerName', visible.data.payload?.customerName)) ?? []
      must(await db.from('sales_form_hubspot').update({ dirty_at: new Date().toISOString(), next_try_at: null })
        .in('form_id', others.map((row: { id: number }) => row.id)).neq('form_id', formId)
        .is('company_id', null).not('ticket_id', 'is', null))
    } else if (body.action !== 'sync') {
      return json({ error: 'Unknown action' }, 400)
    }

    const result = await syncForm({ formId, store, hubspot, config, context, byHand: true })
    if (result.status === 'synced') {
      const link = await store.link(formId)
      if (link?.ticket_id) await readBack({ store, hubspot, context, only: { form_id: formId, ticket_id: link.ticket_id } })
    }
    return json({ status: result.status })
  } catch (error) {
    console.error('hubspot-sync', body.action, body.formId ?? '', error)
    const text = error instanceof Error ? error.message : 'HubSpot sync failed'
    if ((body.action === 'sync' || body.action === 'match') && Number(body.formId) > 0) {
      const row = await db.from('sales_form_hubspot').select('attempts').eq('form_id', Number(body.formId)).maybeSingle()
      if (row.data) await recordFailure(store, Number(body.formId), row.data.attempts ?? 0, error)
    }
    return json({ status: 'failed', error: text, permanent: isPermanent(error) })
  }
})
