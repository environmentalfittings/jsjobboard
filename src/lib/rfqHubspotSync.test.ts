import { describe, expect, it } from 'vitest'
import { createHubspot } from '../../supabase/functions/hubspot-sync/hubspot.ts'
import { NEW_PROPERTIES, ticketFields, toTicketValues, twoWayToSend, type RfqForForm } from '../../supabase/functions/hubspot-sync/mapping.ts'
import { checkSetup, openContext, readBack, syncForm, type Config, type FileRow, type Link, type Store } from '../../supabase/functions/hubspot-sync/sync.ts'

const config: Config = { mode: 'test', pipelineId: '', stageId: '', portalId: '', teamId: '', appUrl: 'https://app.test/' }

function rfq(over: Partial<RfqForForm> = {}): RfqForForm {
  return {
    id: 7, rfqNumber: 'RFQ-1007', title: '', status: 'submitted', source: 'job_board', submittedBy: 'Pat Doe', priceToQuote: null,
    payload: { customerName: 'Acme Power', siteName: 'Unit 7', jobType: 'Field Repair', email: 'Buyer@acme.test', contactName: 'Sam Lee', requiredQuoteDate: '2027-01-05', competitivePricing: 'YES', valves: [{ id: 'a', plantId: 'MS-1', size: '8' }, { id: 'b' }] },
    ...over,
  }
}

type Obj = { id: string; properties: Record<string, string> }

/** Stand-in for HubSpot that answers the same addresses and keeps what it was sent. */
function fakeHubspot(accountType = 'SANDBOX') {
  const state = {
    tickets: [] as Obj[], contacts: [] as Obj[], notes: [] as Obj[],
    companies: [{ id: '500', properties: { name: 'Acme Power' } }] as Obj[],
    links: [] as string[], uploads: 0, writes: 0, refuse: 0,
    properties: [
      ...NEW_PROPERTIES.map((p) => ({ name: p.name, type: p.type, hasUniqueValue: Boolean(p.unique), options: p.options?.map((v) => ({ label: v, value: v.toLowerCase() })) })),
      ...['subject', 'content', 'netsuite_estimate'].map((name) => ({ name, type: 'string', hasUniqueValue: false, options: undefined })),
      { name: 'quote_amount', type: 'number', hasUniqueValue: false, options: undefined },
      { name: 'resolved_outcome', type: 'enumeration', hasUniqueValue: false, options: [{ label: 'Quote', value: 'Quote' }] },
    ],
  }
  let next = 1000
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })
  const fetcher = (async (input: string, init: RequestInit) => {
    const url = new URL(input)
    const path = url.pathname.replace('/2026-09', '')
    const method = init.method ?? 'GET'
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : null
    if (state.refuse > 0) { state.refuse -= 1; return reply(429, { message: 'slow down' }) }
    if (path === '/account-info/details') return reply(200, { portalId: 42, accountType, uiDomain: 'app.hubspot.test' })
    if (path === '/crm/properties/tickets' && method === 'GET') return reply(200, { results: state.properties })
    if (path === '/crm/pipelines/tickets') return reply(200, { results: [{ id: 'p1', label: 'Support', stages: [{ id: 's2', label: 'Done', displayOrder: 2, metadata: { ticketState: 'CLOSED' } }, { id: 's1', label: 'New', displayOrder: 1 }] }] })
    if (path.startsWith('/crm/owners/')) return reply(200, { firstName: 'Lee', lastName: 'Ray' })
    if (path.endsWith('/tickets/batch/read')) return reply(200, { results: state.tickets.filter((t) => body.inputs.some((i: { id: string }) => i.id === t.id)) })
    if (path.endsWith('/search')) {
      const kind = path.includes('companies') ? state.companies : state.contacts
      const filter = body.filterGroups?.[0]?.filters?.[0]
      return reply(200, { results: kind.filter((o) => o.properties[filter.propertyName] === filter.value) })
    }
    if (method === 'GET') {
      const id = decodeURIComponent(path.split('/').pop() ?? '')
      const by = url.searchParams.get('idProperty')
      const ticket = state.tickets.find((t) => (by ? t.properties[by] === id : t.id === id))
      return ticket ? reply(200, ticket) : reply(404, { message: 'not found' })
    }
    state.writes += 1
    if (path === '/files/files') { state.uploads += 1; return reply(201, { id: `f${state.uploads}` }) }
    if (path === '/crm/properties/tickets') { state.properties.push({ hasUniqueValue: false, options: undefined, ...body }); return reply(201, {}) }
    if (path === '/crm/properties/tickets/groups') return reply(409, { message: 'exists' })
    if (path.includes('/associations/')) { state.links.push(path.replace('/crm/objects/', '')); return new Response(null, { status: 204 }) }
    const kind = path.split('/')[3] as 'tickets' | 'contacts' | 'notes'
    if (method === 'PATCH') {
      const row = state[kind].find((o) => path.endsWith(`/${o.id}`))
      if (!row) return reply(404, { message: 'not found' })
      Object.assign(row.properties, body.properties)
      return reply(200, row)
    }
    const row = { id: String(next++), properties: body.properties }
    state[kind].push(row)
    return reply(201, row)
  }) as unknown as typeof fetch
  return { state, hubspot: createHubspot({ key: 'k', fetcher, wait: async () => {} }) }
}

function memoryStore(form: RfqForForm, files: FileRow[] = []) {
  const row = { form_id: form.id, portal_id: null, ticket_id: null, ticket_url: null, company_id: null, contact_id: null, note_id: null, files: {}, sent: {}, dirty_at: 'd1' } as Link & Record<string, unknown>
  const companies = new Map<string, string>()
  const state = { form, files, row, claimed: false }
  const store: Store = {
    claim: async () => (state.claimed ? false : (state.claimed = true)),
    release: async () => { state.claimed = false },
    link: async () => ({ ...row }),
    save: async (_id, values) => { Object.assign(row, structuredClone(values)) },
    clearDirty: async (_id, at) => { if (row.dirty_at === at) row.dirty_at = null },
    form: async () => state.form,
    files: async () => state.files,
    download: async () => new Blob(['x']),
    companyFor: async (portal, name) => companies.get(`${portal}/${name}`) ?? null,
    rememberCompany: async (portal, name, id) => { companies.set(`${portal}/${name}`, id) },
    waiting: async () => [form.id],
    linked: async () => (row.ticket_id ? [{ form_id: form.id, ticket_id: row.ticket_id }] : []),
  }
  return { state, store }
}

async function send(fake: ReturnType<typeof fakeHubspot>, memory: ReturnType<typeof memoryStore>, over: { config?: Config; byHand?: boolean } = {}) {
  const used = over.config ?? config
  const context = await openContext(fake.hubspot, used)
  return syncForm({ formId: memory.state.form.id, store: memory.store, hubspot: fake.hubspot, config: used, context, byHand: over.byHand })
}

const file = (id: string): FileRow => ({ id, name: `${id}.pdf`, storage_path: id })

describe('RFQ to HubSpot', () => {
  it('makes one ticket with its company, contact, and files, then updates the same one', async () => {
    const fake = fakeHubspot()
    const memory = memoryStore(rfq(), [file('a'), file('b')])
    expect(await send(fake, memory)).toEqual({ status: 'synced' })
    const ticket = fake.state.tickets[0]
    expect(ticket.properties).toMatchObject({ rfq_number: 'RFQ-1007', hs_pipeline: 'p1', hs_pipeline_stage: 's1', rfq_job_type: 'field repair', rfq_competitive_pricing: 'yes', rfq_valve_count: '1', rfq_link: 'https://app.test/resources/sales/rfq/7/job' })
    expect(fake.state.contacts[0].properties).toMatchObject({ email: 'buyer@acme.test', firstname: 'Sam', lastname: 'Lee' })
    expect(fake.state.links.map((path) => path.split('/default/')[1].split('/')[0]).sort()).toEqual(['companies', 'contacts', 'tickets'])
    expect(fake.state.notes[0].properties.hs_attachment_ids).toBe('f1;f2')
    expect(memory.state.row).toMatchObject({ company_id: '500', dirty_at: null, error: null })

    ticket.properties.hs_pipeline_stage = 's2'
    memory.state.form = rfq({ payload: { ...rfq().payload, siteName: 'Unit 8' } })
    await send(fake, memory)
    expect(fake.state.tickets).toHaveLength(1)
    expect(fake.state.contacts).toHaveLength(1)
    expect(fake.state.notes).toHaveLength(1)
    expect(fake.state.uploads).toBe(2)
    expect(ticket.properties).toMatchObject({ rfq_site: 'Unit 8', hs_pipeline_stage: 's2' })
  })

  it('finds the ticket by RFQ number when an earlier run stopped before saving it', async () => {
    const fake = fakeHubspot()
    fake.state.tickets.push({ id: '900', properties: { rfq_number: 'RFQ-1007' } })
    const memory = memoryStore(rfq())
    await send(fake, memory)
    expect(fake.state.tickets).toHaveLength(1)
    expect(memory.state.row.ticket_id).toBe('900')
  })

  it('keeps a value typed in HubSpot and replaces only its own', async () => {
    const fake = fakeHubspot()
    const memory = memoryStore(rfq({ status: 'done', priceToQuote: 1500 }))
    await send(fake, memory)
    const { properties } = fake.state.tickets[0]
    expect(properties).toMatchObject({ quote_amount: '1500', resolved_outcome: 'Quote' })
    memory.state.form = rfq({ status: 'done', priceToQuote: 1600 })
    await send(fake, memory)
    expect(properties.quote_amount).toBe('1600')
    properties.quote_amount = '1750'
    memory.state.form = rfq({ status: 'done', priceToQuote: 1900 })
    await send(fake, memory)
    expect(properties.quote_amount).toBe('1750')
  })

  it('refuses a live account in test mode, and the wrong account in live mode', async () => {
    const live = fakeHubspot('STANDARD')
    await expect(send(live, memoryStore(rfq()))).rejects.toThrow(/sandbox/)
    await expect(send(live, memoryStore(rfq()), { config: { ...config, mode: 'live', portalId: '41', pipelineId: 'p1', stageId: 's1' } })).rejects.toThrow(/HUBSPOT_PORTAL_ID/)
    await expect(send(live, memoryStore(rfq()), { config: { ...config, mode: 'live', portalId: '42' } })).rejects.toThrow(/PIPELINE/)
    expect(live.state.writes).toBe(0)
  })

  it('sends nothing for a draft', async () => {
    const fake = fakeHubspot()
    expect(await send(fake, memoryStore(rfq({ status: 'draft' })))).toEqual({ status: 'skipped' })
    expect(fake.state.writes).toBe(0)
  })

  it('does not reuse sandbox ids in another account', async () => {
    const fake = fakeHubspot()
    const memory = memoryStore(rfq(), [file('a')])
    Object.assign(memory.state.row, { portal_id: '1', ticket_id: '55', company_id: '9', note_id: '8', files: { a: 'old' } })
    await send(fake, memory)
    expect(memory.state.row).toMatchObject({ portal_id: '42', company_id: '500', files: { a: 'f1' } })
    expect(fake.state.notes).toHaveLength(1)
  })

  it('remakes a deleted ticket only when a person asks, with everything linked again', async () => {
    const fake = fakeHubspot()
    const memory = memoryStore(rfq(), [file('a')])
    await send(fake, memory)
    fake.state.tickets.length = 0
    await expect(send(fake, memory)).rejects.toThrow(/deleted/)
    expect(memory.state.claimed).toBe(false)
    fake.state.links.length = 0
    await send(fake, memory, { byHand: true })
    expect(fake.state.tickets).toHaveLength(1)
    expect(fake.state.links).toHaveLength(3)
  })

  it('sends many files over several runs into one note', async () => {
    const fake = fakeHubspot()
    const memory = memoryStore(rfq(), Array.from({ length: 8 }, (_, i) => file(`n${i}`)))
    await send(fake, memory)
    expect(memory.state.row.dirty_at).toBe('d1')
    await send(fake, memory)
    expect(memory.state.row.dirty_at).toBeNull()
    expect(fake.state.uploads).toBe(8)
    expect(fake.state.notes).toHaveLength(1)
    expect(fake.state.notes[0].properties.hs_attachment_ids.split(';')).toHaveLength(8)
  })

  it('leaves the company for a person when two share the name', async () => {
    const fake = fakeHubspot()
    fake.state.companies.push({ id: '501', properties: { name: 'Acme Power' } })
    const memory = memoryStore(rfq())
    await send(fake, memory)
    expect(memory.state.row.company_id).toBeNull()
    expect((memory.state.row.warnings as string[]).join()).toMatch(/not matched/)
  })

  it('waits when HubSpot says slow down', async () => {
    const fake = fakeHubspot()
    fake.state.refuse = 2
    expect(await send(fake, memoryStore(rfq()))).toEqual({ status: 'synced' })
    expect(fake.state.tickets).toHaveLength(1)
  })

  it('copies stage, owner, and amount back', async () => {
    const fake = fakeHubspot()
    const memory = memoryStore(rfq())
    await send(fake, memory)
    Object.assign(fake.state.tickets[0].properties, { hs_pipeline_stage: 's2', hubspot_owner_id: '3', quote_amount: '12.5' })
    await readBack({ store: memory.store, hubspot: fake.hubspot, context: await openContext(fake.hubspot, config) })
    expect(memory.state.row).toMatchObject({ stage: 'Done', stage_closed: true, owner_name: 'Lee Ray', quote_amount: 12.5 })
  })

  it('checks setup without writing, and adds properties only when asked', async () => {
    const fake = fakeHubspot()
    fake.state.properties = fake.state.properties.filter((row) => row.name !== 'rfq_number')
    await expect(send(fake, memoryStore(rfq()))).rejects.toThrow(/missing the RFQ properties/)
    expect((await checkSetup({ hubspot: fake.hubspot, config, create: false })).missing).toEqual(['rfq_number'])
    expect(fake.state.writes).toBe(0)
    expect(await checkSetup({ hubspot: fake.hubspot, config, create: true })).toMatchObject({ missing: [], rfqNumberUnique: true })
  })
})

describe('RFQ mapping', () => {
  it('reports values HubSpot cannot take', () => {
    const { values, warnings } = toTicketValues({ a: 'x', b: 'Zed', c: 'many' }, [{ name: 'b', type: 'enumeration', options: [] }, { name: 'c', type: 'number' }])
    expect(values).toEqual({})
    expect(warnings).toHaveLength(3)
  })
  it('never sends a blank over a two-way value', () => {
    expect(twoWayToSend({ quote_amount: '' }, { quote_amount: '5' }, { quote_amount: '5' })).toEqual({})
  })
  it('sends parts jobs to the valve team', () => {
    const form = rfq({ source: 'field' })
    form.payload.jobType = 'Parts (buy)'
    expect(ticketFields(form, 'https://x')).toMatchObject({ ticket_team: 'JS - General Valve & Actuation', rfq_request_source: 'Field app' })
  })
})
