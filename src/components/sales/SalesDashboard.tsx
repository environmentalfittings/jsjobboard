import { Link } from 'react-router-dom'
import { formatWhen } from '../../lib/rfqForm'
import {
  countLabeled, fieldSyncRows, fileSyncStatus, inquirySummary, recentActivity, rowsForTile, submittedByWeek,
  type DashboardTile, type RfqReportRow,
} from '../../lib/rfqReports'

const TILES: Array<{ id: DashboardTile; label: string }> = [
  { id: 'open', label: 'Submitted, not done' },
  { id: 'due-soon', label: 'Quote due in 3 days' },
  { id: 'overdue', label: 'Overdue' },
  { id: 'done-month', label: 'Done this month' },
  { id: 'files-waiting', label: 'Field RFQs waiting on files' },
  { id: 'field-today', label: 'Field RFQs received today' },
  { id: 'drafts-due', label: 'Drafts with a due date' },
]

const SYNC_LABEL = { synced: 'Synced', waiting: 'Waiting on files', late: 'Files late' }

function Bars({ items }: { items: Array<{ label: string; count: number; field?: number }> }) {
  const max = Math.max(1, ...items.map((item) => item.count))
  return (
    <div className="bars">
      {items.map((item) => {
        const field = item.field ?? 0
        const board = Math.max(item.count - field, 0)
        return (
          <div key={item.label} className="barline">
            <span>{item.label}</span>
            <div className="bar" title={item.field == null ? String(item.count) : `Job board ${board}, field ${field}`}>
              <span style={{ width: `${(board / max) * 100}%` }} />
              {field ? <span className="alt" style={{ width: `${(field / max) * 100}%` }} /> : null}
            </div>
            <strong>{item.count}</strong>
          </div>
        )
      })}
    </div>
  )
}

export function SalesDashboard({ rows, onOpen }: { rows: RfqReportRow[]; onOpen: (tile: DashboardTile) => void }) {
  const now = new Date()
  const weeks = submittedByWeek(rows, now)
  const monthRows = rows.filter((row) => row.submitted_at && new Date(row.submitted_at).getFullYear() === now.getFullYear() && new Date(row.submitted_at).getMonth() === now.getMonth())
  const sync = fieldSyncRows(rows, now)
  const activity = recentActivity(rows)
  const openQuotes = rowsForTile(rows, 'open', now).slice(0, 8)
  const weekBars = [...weeks].reverse()
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="tiles">
        {TILES.map((tile) => (
          <button key={tile.id} type="button" className="tile" onClick={() => onOpen(tile.id)}>
            <strong className="big">{rowsForTile(rows, tile.id, now).length}</strong>
            <span>{tile.label}</span>
          </button>
        ))}
      </div>
      <section className="card">
        <h2>Open quotes</h2>
        <p className="mut">Submitted and still waiting. Each line is the customer and what they asked us to quote.</p>
        {openQuotes.length === 0 ? <p className="mut">No submitted RFQs waiting on a quote.</p> : openQuotes.map((row) => (
          <Link key={row.id} className="act" to={`/resources/sales/rfq/${row.id}/job`}>
            <strong>{row.rfq_number || 'Draft'}</strong>
            {row.opportunity ? <span>{row.opportunity}</span> : null}
            <span>{row.customer || 'No customer yet'}</span>
            <span>{inquirySummary(row)}</span>
            <span className="mut">{row.quote_due ? `Due ${row.quote_due}` : 'No due date'}{row.rep ? ` · ${row.rep}` : ''}</span>
          </Link>
        ))}
      </section>
      <section className="card">
        <h2>Field sync</h2>
        <p className="mut">Field RFQs received in the last 14 days. Problems are listed first.</p>
        {sync.length === 0 ? <p className="mut">No field RFQs in the last 14 days.</p> : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {sync.map((row) => {
              const status = fileSyncStatus(row, now)
              return (
                <Link key={row.id} className="pick" to={`/resources/sales/rfq/${row.id}/job`}>
                  <strong>{row.rfq_number || 'Draft'}</strong>
                  <span>{row.customer || 'No customer yet'}</span>
                  <span>{inquirySummary(row)}</span>
                  <span>{row.submitted_by_name || row.created_by_name || '—'}</span>
                  <span className="mut">Captured {row.captured_at ? formatWhen(row.captured_at) : '—'}</span>
                  <span className="mut">Received {row.received_at ? formatWhen(row.received_at) : '—'}</span>
                  <span className="mut">{row.sync_delay_minutes == null ? '—' : `${row.sync_delay_minutes} min`}</span>
                  <span>{row.files_received} of {row.files_expected}</span>
                  <span className={status === 'late' ? 'chip w' : status === 'synced' ? 'chip ok' : 'chip'}>{SYNC_LABEL[status]}</span>
                </Link>
              )
            })}
          </div>
        )}
      </section>
      <section className="card">
        <h2>Recent activity</h2>
        {activity.length === 0 ? <p className="mut">Nothing yet.</p> : activity.map((item) => (
          <Link key={`${item.id}-${item.kind}-${item.at}`} className="act" to={`/resources/sales/rfq/${item.id}/job`}>
            <strong>{item.rfqNumber}</strong>
            {item.opportunity ? <span>{item.opportunity}</span> : null}
            <span>{item.customer}</span>
            <span>{item.inquiry}</span>
            <span className="mut">{item.kind} by {item.who} · {formatWhen(item.at)}</span>
          </Link>
        ))}
      </section>
      <section className="card">
        <h2>Submitted per week</h2>
        <p className="mut">Last 12 weeks, newest first. Blue is the job board. Navy is the field.</p>
        <Bars items={weekBars.map((week) => ({ label: week.week.slice(5), count: week.jobBoard + week.field, field: week.field }))} />
      </section>
      <section className="card">
        <h2>By rep this month</h2>
        <Bars items={countLabeled(monthRows, (row) => row.rep || '—')} />
      </section>
      <section className="card">
        <h2>By job type this month</h2>
        <Bars items={countLabeled(monthRows, (row) => row.job_type || '—')} />
      </section>
    </div>
  )
}
