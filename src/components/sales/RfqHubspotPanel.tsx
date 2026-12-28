import { useCallback, useEffect, useState } from 'react'
import { formatWhen } from '../../lib/rfqForm'
import {
  hubspotState, loadHubspotAmount, loadRfqHubspot, matchHubspotCompany, searchHubspotCompanies, sendRfqToHubspot,
  type HubspotCompany, type RfqHubspotRow,
} from '../../lib/rfqHubspot'

export function RfqHubspotPanel(props: {
  formId: number
  customerName: string
  /** Goes up when the editor has sent this RFQ, so the panel reads again. */
  tick: number
  canSend: boolean
  canMatch: boolean
  canSeeAmount: boolean
}) {
  const { formId, tick, canSeeAmount } = props
  const [ready, setReady] = useState(false)
  const [row, setRow] = useState<RfqHubspotRow | null>(null)
  const [amount, setAmount] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [query, setQuery] = useState(props.customerName)
  const [found, setFound] = useState<HubspotCompany[] | null>(null)

  const load = useCallback(() => Promise.all([
    loadRfqHubspot(formId),
    canSeeAmount ? loadHubspotAmount(formId) : null,
  ]).then(([result, price]) => {
    setReady(result.ready)
    setRow(result.row)
    setAmount(price)
  }), [canSeeAmount, formId])

  useEffect(() => { void load() }, [load, tick])

  if (!ready) return null

  async function run(work: () => ReturnType<typeof sendRfqToHubspot>) {
    setBusy(true)
    setMessage(null)
    const reply = await work()
    if (reply.status === 'off') setMessage('HubSpot is not turned on yet.')
    else if (reply.status === 'busy') setMessage('This RFQ is being sent now.')
    else if (reply.status === 'failed' || reply.error) setMessage(reply.error ?? 'This was not sent.')
    await load()
    setBusy(false)
    return reply
  }

  async function search() {
    setBusy(true)
    setMessage(null)
    const reply = await searchHubspotCompanies(formId, query)
    if (reply.companies) setFound(reply.companies)
    else setMessage(reply.status === 'off' ? 'HubSpot is not turned on yet.' : reply.error ?? 'The search did not work.')
    setBusy(false)
  }

  const state = hubspotState(row)
  const facts = [
    ['Stage', row?.stage],
    ['Owner', row?.ticket_id ? row.owner_name || 'Not assigned' : ''],
    ['NetSuite estimate', row?.netsuite_estimate],
    ['Quote amount', amount == null ? '' : amount.toLocaleString('en-US', { style: 'currency', currency: 'USD' })],
    ['Outcome', row?.outcome],
  ].filter(([, value]) => value)

  return (
    <section className="card" aria-label="HubSpot">
      <div className="spread">
        <h2>HubSpot</h2>
        <span className={`chip ${state.tone}`}>{state.label}</span>
      </div>
      {facts.map(([label, value]) => <p key={label}><span className="mut">{label}:</span> {value}</p>)}
      {row?.synced_at ? <p className="note">Last sent {formatWhen(row.synced_at)}</p> : null}
      {message ?? row?.error ? <p className="banner bad" role="alert">{message ?? row?.error}</p> : null}
      {!row?.error && row?.warnings.length ? <ul className="note">{row.warnings.map((item) => <li key={item}>{item}</li>)}</ul> : null}
      <div className="row">
        {row?.ticket_url ? <a className="btn" href={row.ticket_url} target="_blank" rel="noreferrer">Open in HubSpot</a> : null}
        {props.canSend ? <button type="button" className="btn" disabled={busy} onClick={() => void run(() => sendRfqToHubspot(formId))}>{busy ? 'Working…' : row?.ticket_id ? 'Send again' : 'Send to HubSpot'}</button> : null}
      </div>
      {props.canMatch && row?.ticket_id && !row.company_id && props.customerName.trim() ? (
        <div className="grp">
          <h3>Match the customer</h3>
          <p className="note">Pick the HubSpot company for {props.customerName}. It is remembered for every RFQ from this customer.</p>
          <label className="f"><span>Company name</span><input value={query} onChange={(event) => setQuery(event.target.value)} /></label>
          <button type="button" className="btn" disabled={busy || query.trim().length < 2} onClick={() => void search()}>Search HubSpot</button>
          {found?.length === 0 ? <p className="note">No company found. Try a shorter name.</p> : null}
          {found?.map((company) => (
            <button key={company.id} type="button" className="pick" disabled={busy} onClick={() => void run(() => matchHubspotCompany(formId, company))}>
              <strong>{company.name || 'No name'}</strong>
              <span className="mut">{[company.domain, company.city].filter(Boolean).join(', ')}</span>
            </button>
          ))}
        </div>
      ) : null}
    </section>
  )
}
