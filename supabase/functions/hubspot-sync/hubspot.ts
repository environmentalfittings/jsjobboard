import type { PropertyDefinition, PropertySpec } from './mapping.ts'

// Small HubSpot client. HubSpot ships a dated API version each March and September.
const VERSION = '2026-09'
const BASE = 'https://api.hubapi.com'

export class HubspotError extends Error {
  status: number
  category: string
  constructor(status: number, message: string, category = '') {
    super(message)
    this.status = status
    this.category = category
  }
}

export type Account = { portalId: string; accountType: string; uiDomain: string }
export type Ticket = { id: string; properties: Record<string, string | null> }
export type Stage = { id: string; label: string; closed: boolean }
export type Pipeline = { id: string; label: string; stages: Stage[] }
export type Company = { id: string; name: string; domain: string; city: string }

export type Hubspot = ReturnType<typeof createHubspot>

export function createHubspot(options: {
  key: string
  fetcher?: typeof fetch
  wait?: (ms: number) => Promise<void>
}) {
  const fetcher = options.fetcher ?? fetch
  const wait = options.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))

  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    for (let attempt = 0; ; attempt += 1) {
      const form = body instanceof FormData
      const response = await fetcher(`${BASE}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${options.key}`,
          ...(body !== undefined && !form ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body === undefined ? undefined : form ? body : JSON.stringify(body),
        signal: AbortSignal.timeout(30000),
      })
      if (response.ok) return (response.status === 204 ? undefined : await response.json().catch(() => undefined)) as T
      const problem = await response.json().catch(() => null) as { message?: string; category?: string } | null
      // Only a refused request is repeated. After a 5xx the write may have happened, so the next run looks first.
      if (response.status === 429 && attempt < 3) {
        await wait(1000 * 2 ** attempt)
        continue
      }
      throw new HubspotError(response.status, problem?.message ?? `HubSpot answered ${response.status}`, problem?.category)
    }
  }

  const objects = `/crm/objects/${VERSION}`

  return {
    async account(): Promise<Account> {
      const row = await call<{ portalId: number; accountType: string; uiDomain?: string }>('GET', `/account-info/${VERSION}/details`)
      return { portalId: String(row.portalId), accountType: row.accountType, uiDomain: row.uiDomain || 'app.hubspot.com' }
    },
    async ticketProperties(): Promise<PropertyDefinition[]> {
      return (await call<{ results: PropertyDefinition[] }>('GET', `/crm/properties/${VERSION}/tickets`)).results
    },
    async createGroup(group: { name: string; label: string }): Promise<void> {
      try {
        await call('POST', `/crm/properties/${VERSION}/tickets/groups`, group)
      } catch (error) {
        if (!(error instanceof HubspotError && error.status === 409)) throw error
      }
    },
    async createProperty(spec: PropertySpec, groupName: string): Promise<void> {
      await call('POST', `/crm/properties/${VERSION}/tickets`, {
        groupName,
        name: spec.name,
        label: spec.label,
        type: spec.type,
        fieldType: spec.fieldType,
        ...(spec.unique ? { hasUniqueValue: true } : {}),
        ...(spec.options ? { options: spec.options.map((value, index) => ({ label: value, value, displayOrder: index, hidden: false })) } : {}),
      })
    },
    async pipelines(): Promise<Pipeline[]> {
      const data = await call<{ results: Array<{ id: string; label: string; stages: Array<{ id: string; label: string; displayOrder?: number; metadata?: Record<string, string> }> }> }>('GET', `/crm/pipelines/${VERSION}/tickets`)
      return data.results.map((row) => ({
        id: row.id,
        label: row.label,
        stages: [...row.stages]
          .sort((a, b) => (a.displayOrder ?? 0) - (b.displayOrder ?? 0))
          .map((stage) => ({ id: stage.id, label: stage.label, closed: stage.metadata?.ticketState === 'CLOSED' })),
      }))
    },
    async ownerName(id: string): Promise<string> {
      const row = await call<{ firstName?: string; lastName?: string; email?: string }>('GET', `/crm/owners/${VERSION}/${encodeURIComponent(id)}`)
      return [row.firstName, row.lastName].filter(Boolean).join(' ') || row.email || ''
    },
    async ticket(id: string, properties: string[], idProperty?: string): Promise<Ticket | null> {
      const query = new URLSearchParams({ properties: properties.join(',') })
      if (idProperty) query.set('idProperty', idProperty)
      try {
        return await call<Ticket>('GET', `${objects}/tickets/${encodeURIComponent(id)}?${query}`)
      } catch (error) {
        if (error instanceof HubspotError && error.status === 404) return null
        throw error
      }
    },
    createTicket: (properties: Record<string, string>) => call<Ticket>('POST', `${objects}/tickets`, { properties }),
    updateTicket: (id: string, properties: Record<string, string>) => call<Ticket>('PATCH', `${objects}/tickets/${id}`, { properties }),
    async readTickets(ids: string[], properties: string[]): Promise<Ticket[]> {
      if (!ids.length) return []
      return (await call<{ results: Ticket[] }>('POST', `${objects}/tickets/batch/read`, { properties, inputs: ids.map((id) => ({ id })) })).results
    },
    associate: (from: string, fromId: string, to: string, toId: string) =>
      call<void>('PUT', `${objects}/${from}/${fromId}/associations/default/${to}/${toId}`),
    async companies(name: string, exact: boolean): Promise<Company[]> {
      const data = await call<{ results: Array<{ id: string; properties: Record<string, string | null> }> }>('POST', `${objects}/companies/search`, {
        ...(exact ? { filterGroups: [{ filters: [{ propertyName: 'name', operator: 'EQ', value: name }] }] } : { query: name }),
        properties: ['name', 'domain', 'city'],
        limit: 10,
      })
      return data.results.map((row) => ({ id: row.id, name: row.properties.name ?? '', domain: row.properties.domain ?? '', city: row.properties.city ?? '' }))
    },
    async contactByEmail(email: string): Promise<string | null> {
      const data = await call<{ results: Array<{ id: string }> }>('POST', `${objects}/contacts/search`, {
        filterGroups: [{ filters: [{ propertyName: 'email', operator: 'EQ', value: email }] }],
        properties: ['email'],
        limit: 1,
      })
      return data.results[0]?.id ?? null
    },
    createContact: (properties: Record<string, string>) => call<{ id: string }>('POST', `${objects}/contacts`, { properties }),
    async uploadFile(file: { name: string; blob: Blob; folder: string }): Promise<string> {
      const form = new FormData()
      form.append('file', file.blob, file.name)
      form.append('fileName', file.name)
      form.append('folderPath', file.folder)
      form.append('options', JSON.stringify({ access: 'PRIVATE' }))
      return String((await call<{ id: string }>('POST', `/files/${VERSION}/files`, form)).id)
    },
    createNote: (properties: Record<string, string>) => call<{ id: string }>('POST', `${objects}/notes`, { properties }),
    updateNote: (id: string, properties: Record<string, string>) => call<{ id: string }>('PATCH', `${objects}/notes/${id}`, { properties }),
  }
}
