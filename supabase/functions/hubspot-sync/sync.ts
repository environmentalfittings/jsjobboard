import type { Account, Hubspot } from './hubspot.ts'
import { HubspotError } from './hubspot.ts'
import {
  NEW_PROPERTIES,
  PROPERTY_GROUP,
  TWO_WAY,
  contactName,
  looksLikeEmail,
  ticketFields,
  toTicketValues,
  twoWayFields,
  twoWayToSend,
  type RfqForForm,
} from './mapping.ts'

export type Mode = 'off' | 'test' | 'live'

export type Config = {
  mode: Mode
  /** Blank uses the first pipeline and its first stage in test. Live needs both. */
  pipelineId: string
  stageId: string
  /** Live only: the account the key must belong to. */
  portalId: string
  /** Optional HubSpot team id, for reports that filter by team. */
  teamId: string
  appUrl: string
}

export type Link = {
  form_id: number
  portal_id: string | null
  ticket_id: string | null
  ticket_url: string | null
  company_id: string | null
  contact_id: string | null
  note_id: string | null
  /** sales_form_files.id to HubSpot file id */
  files: Record<string, string>
  /** Last value we sent for each two-way field */
  sent: Record<string, string>
  dirty_at: string | null
}

export type FileRow = { id: string; name: string; storage_path: string }

export type Store = {
  /** False when another run has it. */
  claim(formId: number): Promise<boolean>
  release(formId: number): Promise<void>
  link(formId: number): Promise<Link | null>
  save(formId: number, values: Record<string, unknown>): Promise<void>
  /** Clears dirty_at only if nothing changed since it was read. */
  clearDirty(formId: number, dirtyAt: string | null): Promise<void>
  form(formId: number): Promise<RfqForForm | null>
  files(formId: number): Promise<FileRow[]>
  download(path: string): Promise<Blob | null>
  companyFor(portalId: string, customer: string): Promise<string | null>
  rememberCompany(portalId: string, customer: string, companyId: string, companyName: string, by: string): Promise<void>
  /** Form ids waiting to send, oldest first. */
  waiting(limit: number): Promise<number[]>
  /** Linked tickets in this account, least recently read first. */
  linked(portalId: string, limit: number): Promise<Array<{ form_id: number; ticket_id: string }>>
}

export type SyncResult = { status: 'synced' | 'busy' | 'off' | 'skipped' | 'failed'; error?: string }

/** Files sent in one run. The rest go on the next run, so a big RFQ cannot run out of time. */
export const FILES_PER_RUN = 6

export class SetupError extends Error {}

/** Refuses to write to the wrong HubSpot account. Test only ever touches a sandbox. */
export function checkAccount(config: Config, account: Account): void {
  const sandbox = account.accountType === 'SANDBOX' || account.accountType === 'DEVELOPER_TEST'
  if (config.mode === 'test' && !sandbox) {
    throw new SetupError('Test mode only writes to a HubSpot sandbox, and this key belongs to a live account. Nothing was sent.')
  }
  if (config.mode === 'live') {
    if (sandbox) throw new SetupError('Live mode is on, but this key belongs to a sandbox. Nothing was sent.')
    if (!config.portalId || config.portalId !== account.portalId) {
      throw new SetupError('Live mode needs HUBSPOT_PORTAL_ID to match the account this key belongs to. Nothing was sent.')
    }
    if (!config.pipelineId || !config.stageId) {
      throw new SetupError('Live mode needs HUBSPOT_PIPELINE_ID and HUBSPOT_STAGE_ID. Nothing was sent.')
    }
  }
}

type Context = {
  account: Account
  definitions: Awaited<ReturnType<Hubspot['ticketProperties']>>
  pipelines: Awaited<ReturnType<Hubspot['pipelines']>>
  pipelineId: string
  stageId: string
}

export async function openContext(hubspot: Hubspot, config: Config): Promise<Context> {
  const account = await hubspot.account()
  checkAccount(config, account)
  const [definitions, pipelines] = await Promise.all([hubspot.ticketProperties(), hubspot.pipelines()])
  const pipeline = config.pipelineId ? pipelines.find((row) => row.id === config.pipelineId) : pipelines[0]
  if (!pipeline) throw new SetupError('That ticket pipeline is not in this HubSpot account.')
  const stage = config.stageId ? pipeline.stages.find((row) => row.id === config.stageId) : pipeline.stages[0]
  if (!stage) throw new SetupError('That first stage is not in the ticket pipeline.')
  return { account, definitions, pipelines, pipelineId: pipeline.id, stageId: stage.id }
}

function requireRfqNumber(context: Context): void {
  const property = context.definitions.find((row) => row.name === 'rfq_number')
  if (!property) throw new SetupError('HubSpot is missing the RFQ properties. An admin can add them on RFQ setup, HubSpot.')
  if (!property.hasUniqueValue) throw new SetupError('rfq_number must be a unique-value property in HubSpot, or duplicate tickets are possible.')
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export async function syncForm(input: {
  formId: number
  store: Store
  hubspot: Hubspot
  config: Config
  context: Context
  /** A person pressed the button. Only then is a ticket that was deleted in HubSpot made again. */
  byHand?: boolean
  actor?: string
}): Promise<SyncResult> {
  const { formId, store, hubspot, config, context } = input
  if (!(await store.claim(formId))) return { status: 'busy' }
  try {
    const form = await store.form(formId)
    if (!form || !['submitted', 'done'].includes(form.status) || !form.rfqNumber) {
      await store.clearDirty(formId, (await store.link(formId))?.dirty_at ?? null)
      return { status: 'skipped' }
    }
    requireRfqNumber(context)

    const stored = await store.link(formId)
    const portalId = context.account.portalId
    // Record ids differ between the sandbox and the live account, so another account's ids are never reused.
    let link = stored && stored.portal_id === portalId ? stored : null
    const warnings: string[] = []

    const mapped = toTicketValues(ticketFields(form, config.appUrl), context.definitions)
    const two = toTicketValues(twoWayFields(form), context.definitions)
    warnings.push(...mapped.warnings, ...two.warnings)

    let ticket = link?.ticket_id ? await hubspot.ticket(link.ticket_id, [...TWO_WAY]) : null
    if (!ticket) {
      const byNumber = await hubspot.ticket(form.rfqNumber, [...TWO_WAY], 'rfq_number')
      if (!byNumber && link?.ticket_id && !input.byHand) {
        throw new SetupError('The ticket was deleted in HubSpot. Press Send again to make a new one.')
      }
      ticket = byNumber
      // Not the ticket we knew, so its company, contact, and files have to be linked again.
      link = null
    }

    const sent = { ...(link?.sent ?? {}) }
    const ours = twoWayToSend(two.values, ticket?.properties ?? {}, sent)
    if (ticket) {
      ticket = await hubspot.updateTicket(ticket.id, { ...mapped.values, ...ours })
    } else {
      const team: Record<string, string> = config.teamId ? { hubspot_team_id: config.teamId } : {}
      ticket = await hubspot.createTicket({
        ...Object.fromEntries(Object.entries(mapped.values).filter(([, value]) => value !== '')),
        ...ours,
        ...team,
        hs_pipeline: context.pipelineId,
        hs_pipeline_stage: context.stageId,
      })
    }
    Object.assign(sent, ours)
    const ticketId = ticket.id
    const base = {
      portal_id: portalId,
      ticket_id: ticketId,
      ticket_url: `https://${context.account.uiDomain}/contacts/${portalId}/record/0-5/${ticketId}`,
      sent,
    }
    // Saved right away, so a later failure still knows which ticket this is.
    await store.save(formId, link ? base : { ...base, company_id: null, contact_id: null, note_id: null, files: {} })

    let companyId = link?.company_id ?? null
    let contactId = link?.contact_id ?? null
    const customer = String(form.payload.customerName ?? '').trim()
    try {
      const wanted = await findCompany(store, hubspot, portalId, customer)
      if (wanted && wanted !== companyId) {
        await hubspot.associate('tickets', ticketId, 'companies', wanted)
        companyId = wanted
      }
      if (!wanted) {
        companyId = null
        warnings.push('This customer is not matched to a HubSpot company yet.')
      }
    } catch (error) {
      warnings.push(`Company was not linked: ${message(error)}`)
    }

    try {
      const email = looksLikeEmail(form.payload.email)
      if (email) {
        let wanted = await hubspot.contactByEmail(email)
        if (!wanted) {
          const name = contactName(String(form.payload.contactName ?? ''))
          const values = { email, ...name, phone: String(form.payload.phone ?? '').trim(), jobtitle: String(form.payload.jobTitle ?? '').trim() }
          wanted = (await hubspot.createContact(Object.fromEntries(Object.entries(values).filter(([, value]) => value)))).id
        }
        if (wanted !== contactId) {
          await hubspot.associate('tickets', ticketId, 'contacts', wanted)
          contactId = wanted
        }
      }
    } catch (error) {
      warnings.push(`Contact was not linked: ${message(error)}`)
    }

    const files = await sendFiles({ ...input, form, ticketId, noteId: link?.note_id ?? null, done: link?.files ?? {} })
    warnings.push(...files.warnings)

    await store.save(formId, {
      company_id: companyId,
      contact_id: contactId,
      warnings,
      error: null,
      attempts: 0,
      next_try_at: null,
      synced_at: new Date().toISOString(),
    })
    if (!files.more) await store.clearDirty(formId, stored?.dirty_at ?? null)
    return { status: 'synced' }
  } finally {
    await store.release(formId)
  }
}

async function findCompany(store: Store, hubspot: Hubspot, portalId: string, customer: string): Promise<string | null> {
  if (!customer) return null
  const known = await store.companyFor(portalId, customer)
  if (known) return known
  const matches = await hubspot.companies(customer, true)
  // Two companies with the same name need a person to choose.
  if (matches.length !== 1) return null
  await store.rememberCompany(portalId, customer, matches[0].id, matches[0].name, 'Exact name')
  return matches[0].id
}

async function sendFiles(input: {
  formId: number
  form: RfqForForm
  store: Store
  hubspot: Hubspot
  ticketId: string
  noteId: string | null
  done: Record<string, string>
}): Promise<{ more: boolean; warnings: string[] }> {
  const { formId, form, store, hubspot, ticketId } = input
  const rows = await store.files(formId)
  const present = new Set(rows.map((row) => row.id))
  const kept = Object.fromEntries(Object.entries(input.done).filter(([id]) => present.has(id)))
  const removed = Object.keys(kept).length !== Object.keys(input.done).length
  const missing = rows.filter((row) => !kept[row.id])
  const warnings: string[] = []
  let added = 0
  for (const row of missing.slice(0, FILES_PER_RUN)) {
    const blob = await store.download(row.storage_path)
    if (!blob) {
      warnings.push(`${row.name} could not be read from the RFQ.`)
      continue
    }
    try {
      kept[row.id] = await hubspot.uploadFile({ name: row.name, blob, folder: `/job-board-rfq/${form.rfqNumber}` })
      added += 1
      await store.save(formId, { files: kept })
    } catch (error) {
      warnings.push(`${row.name} was not attached: ${message(error)}`)
    }
  }
  const more = missing.length > FILES_PER_RUN
  const ids = Object.values(kept)
  // Files can be uploaded by an earlier run that stopped before the note was written.
  if (!added && !removed && (input.noteId || !ids.length)) return { more, warnings }
  const attachments = ids.join(';')
  if (input.noteId) {
    await hubspot.updateNote(input.noteId, { hs_attachment_ids: attachments })
  } else if (ids.length) {
    const note = await hubspot.createNote({
      hs_timestamp: new Date().toISOString(),
      hs_note_body: `Files from ${form.rfqNumber} in the job board`,
      hs_attachment_ids: attachments,
    })
    await store.save(formId, { note_id: note.id })
    await hubspot.associate('notes', note.id, 'tickets', ticketId)
  }
  await store.save(formId, { files: kept })
  return { more, warnings }
}

/** Copies stage, owner, estimate number, amount, and outcome from HubSpot. Never edits the RFQ. */
export async function readBack(input: { store: Store; hubspot: Hubspot; context: Context; limit?: number; only?: { form_id: number; ticket_id: string } }): Promise<number> {
  const { store, hubspot, context } = input
  const rows = input.only ? [input.only] : await store.linked(context.account.portalId, input.limit ?? 100)
  const tickets = await hubspot.readTickets(rows.map((row) => row.ticket_id), ['hs_pipeline', 'hs_pipeline_stage', 'hubspot_owner_id', ...TWO_WAY])
  const byId = new Map(tickets.map((row) => [row.id, row]))
  const stages = new Map(context.pipelines.flatMap((pipeline) => pipeline.stages.map((stage) => [`${pipeline.id}/${stage.id}`, stage] as const)))
  const owners = new Map<string, string>()
  let updated = 0
  for (const row of rows) {
    const ticket = byId.get(row.ticket_id)
    const read_at = new Date().toISOString()
    if (!ticket) {
      await store.save(row.form_id, { read_at })
      continue
    }
    const p = ticket.properties
    const ownerId = p.hubspot_owner_id ?? ''
    if (ownerId && !owners.has(ownerId)) owners.set(ownerId, await hubspot.ownerName(ownerId).catch(() => ''))
    const stage = stages.get(`${p.hs_pipeline}/${p.hs_pipeline_stage}`)
    const amount = Number(p.quote_amount)
    await store.save(row.form_id, {
      read_at,
      stage: stage?.label ?? p.hs_pipeline_stage ?? '',
      stage_closed: stage?.closed ?? false,
      owner_name: owners.get(ownerId) ?? '',
      netsuite_estimate: p.netsuite_estimate ?? '',
      quote_amount: p.quote_amount && Number.isFinite(amount) ? amount : null,
      outcome: p.resolved_outcome ?? '',
    })
    updated += 1
  }
  return updated
}

/** Records a failure and when to try again: 5, 10, 20 minutes and so on, up to 6 hours. */
export async function recordFailure(store: Store, formId: number, attempts: number, error: unknown): Promise<string> {
  const text = message(error)
  const minutes = Math.min(360, 5 * 2 ** Math.min(attempts, 7))
  await store.save(formId, {
    error: text.slice(0, 1000),
    attempts: attempts + 1,
    next_try_at: new Date(Date.now() + minutes * 60000).toISOString(),
  })
  return text
}

/** Setup check. Creates missing properties only when asked, and only in a sandbox. */
export async function checkSetup(input: { hubspot: Hubspot; config: Config; create: boolean }) {
  const { hubspot, config, create } = input
  const account = await hubspot.account()
  checkAccount(config, account)
  let definitions = await hubspot.ticketProperties()
  let missing = NEW_PROPERTIES.filter((spec) => !definitions.some((row) => row.name === spec.name))
  if (create && missing.length) {
    if (config.mode !== 'test') throw new SetupError('Properties are only created from here in a sandbox.')
    await hubspot.createGroup(PROPERTY_GROUP)
    for (const spec of missing) await hubspot.createProperty(spec, PROPERTY_GROUP.name)
    definitions = await hubspot.ticketProperties()
    missing = NEW_PROPERTIES.filter((spec) => !definitions.some((row) => row.name === spec.name))
  }
  const existing = ['source_account', 'ticket_type', 'ticket_team', ...TWO_WAY]
  return {
    mode: config.mode,
    portalId: account.portalId,
    accountType: account.accountType,
    missing: missing.map((spec) => spec.name),
    missingExisting: existing.filter((name) => !definitions.some((row) => row.name === name)),
    rfqNumberUnique: definitions.find((row) => row.name === 'rfq_number')?.hasUniqueValue === true,
    pipelines: await hubspot.pipelines(),
    pipelineId: config.pipelineId,
    stageId: config.stageId,
  }
}

export function isPermanent(error: unknown): boolean {
  return error instanceof SetupError || (error instanceof HubspotError && [401, 403].includes(error.status))
}
