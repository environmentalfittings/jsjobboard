import { useState } from 'react'
import { checkHubspotSetup, type HubspotSetupResult } from '../../lib/rfqHubspot'

export function HubspotSetup({ locked }: { locked: boolean }) {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [setup, setSetup] = useState<HubspotSetupResult | null>(null)

  async function check(create: boolean) {
    setBusy(true)
    setMessage(null)
    const reply = await checkHubspotSetup(create).catch(() => null)
    setBusy(false)
    if (reply?.setup) setSetup(reply.setup)
    else {
      setSetup(null)
      setMessage(reply?.error ?? (reply?.status === 'off' ? 'HubSpot is not turned on. Set HUBSPOT_MODE to test in the Supabase secrets.' : 'The check did not work.'))
    }
  }

  const ready = setup && !setup.missing.length && setup.rfqNumberUnique
  return (
    <section className="card">
      <h2>HubSpot connection</h2>
      <p className="mut">Submitted RFQs become HubSpot tickets. Check reads the account and changes nothing.</p>
      <div className="row">
        <button type="button" className="btn p" disabled={locked || busy} onClick={() => void check(false)}>{busy ? 'Working…' : 'Check connection'}</button>
        {setup?.mode === 'test' && setup.missing.length ? (
          <button type="button" className="btn" disabled={locked || busy} onClick={() => void check(true)}>Add {setup.missing.length} missing properties to the sandbox</button>
        ) : null}
      </div>
      {message ? <p className="banner bad" role="alert">{message}</p> : null}
      {setup ? (
        <>
          <p>Connected to {setup.mode === 'test' ? 'the sandbox' : 'live HubSpot'}, account {setup.portalId}. {ready ? 'Ready to send RFQs.' : 'Not ready yet.'}</p>
          {setup.missing.length ? <p className="note">Missing RFQ properties: {setup.missing.join(', ')}</p> : null}
          {!setup.missing.includes('rfq_number') && !setup.rfqNumberUnique ? <p className="banner bad">rfq_number is not set to unique values in HubSpot. It has to be made again as a unique property.</p> : null}
          {setup.missingExisting.length ? <p className="note">This account does not have: {setup.missingExisting.join(', ')}. Those values are skipped.</p> : null}
          <h3>Ticket pipelines</h3>
          {setup.pipelines.map((pipeline, index) => {
            const used = setup.pipelineId ? setup.pipelineId === pipeline.id : index === 0
            return (
              <div key={pipeline.id}>
                <p><strong>{pipeline.label}</strong> <span className="mut">id {pipeline.id}</span> {used ? <span className="chip ok">New RFQs go here</span> : null}</p>
                <p className="note">{pipeline.stages.map((stage, position) => `${stage.label} (${stage.id})${used && (setup.stageId ? setup.stageId === stage.id : position === 0) ? ', first stage' : ''}`).join('; ')}</p>
              </div>
            )
          })}
        </>
      ) : null}
    </section>
  )
}
