import { useCallback, useEffect, useMemo, useState } from 'react'
import { useAuth } from '../contexts/AuthContext'
import { supabase } from '../lib/supabase'
import { resourceDocumentPublicUrl } from '../lib/resourceDocuments'
import { WELD_MODES, WELD_PROCESSES, type WeldMode, type WeldProcess } from '../lib/resourceDocuments'
import {
  buildContinuityHistoryHtml,
  buildContinuityLogHtml,
  continuityActionLabel,
  continuityCellMark,
  formatContinuityDay,
  formatContinuityWhen,
  historyJobLabel,
  loadContinuity,
  loadContinuityHistory,
  loadWeldEmployees,
  loadWpqDocs,
  loadWpsDocs,
  localToday,
  monthStart,
  printContinuityLog,
  removeContinuityMonth,
  setEmployeeWelder,
  upsertContinuityMonth,
  welderChoiceLabel,
  wpqStatus,
  wpqStatusLabel,
  type ContinuityHistoryRow,
  type ContinuityRow,
  type JointOrOverlay,
  type WeldEmployee,
  type WpqDoc,
  type WpsDoc,
} from '../lib/welderQualifications'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

type Props = {
  tab: 'wpq' | 'continuity'
  canManage: boolean
  showToast: (message: string) => void
}

type WpqDraft = {
  title: string
  wpqNumber: string
  welderId: string
  testDate: string
  testWpsId: string
  processes: WeldProcess[]
  modes: WeldMode[]
  positions: string
  pRange: string
  fNumbers: string
  depositMax: string
  pipeMin: string
  backing: string
  continuityLabel: string
  continuityWpsIds: number[]
  jointOrOverlay: JointOrOverlay
  file: File | null
}

function emptyDraft(): WpqDraft {
  return {
    title: '',
    wpqNumber: '',
    welderId: '',
    testDate: '',
    testWpsId: '',
    processes: [],
    modes: [],
    positions: '',
    pRange: '',
    fNumbers: '',
    depositMax: '',
    pipeMin: '',
    backing: '',
    continuityLabel: '',
    continuityWpsIds: [],
    jointOrOverlay: 'Joint',
    file: null,
  }
}

function draftFrom(row: WpqDoc): WpqDraft {
  return {
    title: row.title,
    wpqNumber: row.wpq_number,
    welderId: row.welder_employee_id ?? '',
    testDate: row.test_date ?? '',
    testWpsId: row.test_wps_document_id == null ? '' : String(row.test_wps_document_id),
    processes: row.weld_processes.filter((item): item is WeldProcess =>
      (WELD_PROCESSES as readonly string[]).includes(item),
    ),
    modes: row.weld_modes.filter((item): item is WeldMode => (WELD_MODES as readonly string[]).includes(item)),
    positions: row.positions_qualified.join(', '),
    pRange: row.p_number_range,
    fNumbers: row.f_numbers,
    depositMax: row.deposit_thickness_max,
    pipeMin: row.pipe_diameter_min,
    backing: row.backing,
    continuityLabel: row.continuity_label,
    continuityWpsIds: row.continuity_wps_document_ids,
    jointOrOverlay: row.joint_or_overlay ?? 'Joint',
    file: null,
  }
}

export function WeldQualificationsPanel({ tab, canManage, showToast }: Props) {
  const { user, username } = useAuth()
  const [employees, setEmployees] = useState<WeldEmployee[]>([])
  const [wps, setWps] = useState<WpsDoc[]>([])
  const [wpqs, setWpqs] = useState<WpqDoc[]>([])
  const [continuity, setContinuity] = useState<ContinuityRow[]>([])
  const [history, setHistory] = useState<ContinuityHistoryRow[]>([])
  const [historyError, setHistoryError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [welderFilter, setWelderFilter] = useState('')
  const [processFilter, setProcessFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [year, setYear] = useState(new Date().getFullYear())
  const [logWelderId, setLogWelderId] = useState('')
  const [checkedBy, setCheckedBy] = useState('')
  const [draft, setDraft] = useState<WpqDraft | null>(null)
  const [editingId, setEditingId] = useState<number | null>(null)
  const [saving, setSaving] = useState(false)
  const [stampEdits, setStampEdits] = useState<Record<string, string>>({})
  const [cellNote, setCellNote] = useState<{ wpqId: number; month: string; note: string; job: string } | null>(null)
  const [cellDetail, setCellDetail] = useState<ContinuityRow | null>(null)
  const [removeReason, setRemoveReason] = useState('')
  const [historyOpen, setHistoryOpen] = useState(false)
  const [historyNewestFirst, setHistoryNewestFirst] = useState(true)

  const reload = useCallback(async () => {
    const [employeeRes, wpsRes, wpqRes, continuityRes, historyRes] = await Promise.all([
      loadWeldEmployees(),
      loadWpsDocs(),
      loadWpqDocs(),
      loadContinuity(),
      loadContinuityHistory(),
    ])
    const message = employeeRes.error || wpsRes.error || wpqRes.error || continuityRes.error
    setError(message)
    setHistoryError(historyRes.error)
    setEmployees(employeeRes.rows)
    setWps(wpsRes.rows)
    setWpqs(wpqRes.rows)
    setContinuity(continuityRes.rows)
    setHistory(historyRes.rows)
  }, [])

  useEffect(() => {
    void reload()
  }, [reload])

  const welders = useMemo(
    () => employees.filter((row) => row.is_welder && row.is_active),
    [employees],
  )
  const me = employees.find((row) => row.auth_user_id && row.auth_user_id === user?.id) ?? null
  const enteredBy = username?.trim() || user?.email || 'Shop'

  useEffect(() => {
    if (!logWelderId && welders[0]) setLogWelderId(welders[0].id)
  }, [logWelderId, welders])

  const filteredWpqs = wpqs.filter((row) => {
    if (welderFilter && row.welder_employee_id !== welderFilter) return false
    if (processFilter && !row.weld_processes.includes(processFilter)) return false
    if (statusFilter && wpqStatus(row, continuity).status !== statusFilter) return false
    return true
  })

  const saveWpq = async () => {
    if (!draft || !canManage) return
    if (!draft.welderId) {
      showToast('Choose the welder')
      return
    }
    if (!draft.wpqNumber.trim()) {
      showToast('WPQ number is required')
      return
    }
    if (!editingId && !draft.file) {
      showToast('Choose the WPQ PDF')
      return
    }
    setSaving(true)
    try {
      let storagePath: string | undefined
      let fileName: string | undefined
      if (draft.file) {
        const ext = draft.file.name.includes('.') ? draft.file.name.slice(draft.file.name.lastIndexOf('.')).toLowerCase() : ''
        storagePath = `resources/general/${crypto.randomUUID()}${ext}`
        const { error: uploadError } = await supabase.storage
          .from('valve-attachments')
          .upload(storagePath, draft.file, { contentType: draft.file.type || undefined, upsert: false })
        if (uploadError) {
          showToast(uploadError.message || 'File upload failed')
          return
        }
        fileName = draft.file.name.slice(0, 500)
      }

      const payload = {
        category: 'wpq',
        scope: 'general',
        title: draft.title.trim() || draft.wpqNumber.trim(),
        wpq_number: draft.wpqNumber.trim(),
        welder_employee_id: draft.welderId,
        test_date: draft.testDate || null,
        test_wps_document_id: draft.testWpsId ? Number(draft.testWpsId) : null,
        weld_processes: draft.processes,
        weld_modes: draft.modes,
        positions_qualified: draft.positions.split(',').map((item) => item.trim()).filter(Boolean),
        p_number_range: draft.pRange.trim() || null,
        f_numbers: draft.fNumbers.trim() || null,
        deposit_thickness_max: draft.depositMax.trim() || null,
        pipe_diameter_min: draft.pipeMin.trim() || null,
        backing: draft.backing.trim() || null,
        continuity_label: draft.continuityLabel.trim() || null,
        continuity_wps_document_ids: draft.continuityWpsIds,
        joint_or_overlay: draft.jointOrOverlay,
        ...(storagePath
          ? { storage_path: storagePath, file_name: fileName, mime_type: draft.file?.type || 'application/pdf' }
          : {}),
      }

      const result = editingId
        ? await supabase.from('resource_documents').update(payload).eq('id', editingId)
        : await supabase.from('resource_documents').insert(payload)
      if (result.error) {
        showToast(result.error.message)
        return
      }
      showToast(editingId ? 'WPQ updated' : 'WPQ saved')
      setDraft(null)
      setEditingId(null)
      await reload()
    } finally {
      setSaving(false)
    }
  }

  const revokeWpq = async (row: WpqDoc) => {
    if (!canManage) return
    const reason = window.prompt(`Revoke ${row.wpq_number || row.title}? Enter the reason.`)
    if (!reason?.trim()) return
    const { error: revokeError } = await supabase
      .from('resource_documents')
      .update({ revoked_at: new Date().toISOString(), revoked_reason: reason.trim() })
      .eq('id', row.id)
    if (revokeError) showToast(revokeError.message)
    else {
      showToast('WPQ revoked')
      await reload()
    }
  }

  const toggleWelder = async (employee: WeldEmployee, next: boolean) => {
    if (!canManage) return
    const stamp = (stampEdits[employee.id] ?? employee.welder_stamp).trim()
    const message = await setEmployeeWelder(employee.id, next, next ? stamp : '')
    if (message) showToast(message)
    else await reload()
  }

  const markMonth = async () => {
    if (!cellNote) return
    const welder = welders.find((row) => row.id === logWelderId)
    if (!welder) return
    const message = await upsertContinuityMonth({
      welderEmployeeId: welder.id,
      wpqDocumentId: cellNote.wpqId,
      month: cellNote.month,
      source: 'manual',
      enteredBy,
      notes: cellNote.note,
      valveId: cellNote.job,
    })
    if (message) showToast(message)
    else {
      setCellNote(null)
      await reload()
    }
  }

  const openPrint = (all: boolean) => {
    const selected = all ? welders : welders.filter((row) => row.id === logWelderId)
    const html = buildContinuityLogHtml({
      year,
      checkedBy,
      welders: selected,
      wpqs,
      wps,
      continuity,
      history,
    })
    printContinuityLog(html)
  }

  const wpqLabel = (id: number) => {
    const row = wpqs.find((item) => item.id === id)
    return row?.wpq_number || row?.title || String(id)
  }

  const yearHistory = history
    .filter((row) => row.welder_employee_id === logWelderId && row.month.startsWith(String(year)))
    .slice()
    .sort((a, b) =>
      historyNewestFirst ? b.changed_at.localeCompare(a.changed_at) : a.changed_at.localeCompare(b.changed_at),
    )

  const printHistory = () => {
    const welder = welders.find((row) => row.id === logWelderId)
    printContinuityLog(
      buildContinuityHistoryHtml({
        welderName: welder?.full_name || 'Welder',
        year,
        rows: yearHistory,
        wpqLabel,
      }),
    )
  }

  const removeMark = async () => {
    if (!cellDetail || !canManage) return
    if (!removeReason.trim()) {
      showToast('Enter a reason before removing this mark')
      return
    }
    const message = await removeContinuityMonth(cellDetail.id, removeReason)
    if (message) showToast(message)
    else {
      setCellDetail(null)
      setRemoveReason('')
      await reload()
    }
  }

  if (error) {
    return (
      <p className="status-breakdown-note">
        {error}. Run migration-weld-wpq-continuity.sql in Supabase, then refresh.
      </p>
    )
  }

  return (
    <div className="weld-qual-panel">
      {tab === 'wpq' ? (
        <>
          <div className="weld-qual-toolbar">
            <label>
              Welder
              <select value={welderFilter} onChange={(e) => setWelderFilter(e.target.value)}>
                <option value="">All welders</option>
                {welders.map((row) => (
                  <option key={row.id} value={row.id}>
                    {welderChoiceLabel(row)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Process
              <select value={processFilter} onChange={(e) => setProcessFilter(e.target.value)}>
                <option value="">All processes</option>
                {WELD_PROCESSES.map((process) => (
                  <option key={process} value={process}>
                    {process}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Status
              <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                <option value="">All statuses</option>
                <option value="current">Current</option>
                <option value="due_soon">Due soon</option>
                <option value="lapsed">Lapsed</option>
                <option value="revoked">Revoked</option>
              </select>
            </label>
            {canManage ? (
              <button
                type="button"
                className="button-primary"
                onClick={() => {
                  setEditingId(null)
                  setDraft(emptyDraft())
                }}
              >
                Add WPQ
              </button>
            ) : null}
          </div>

          {canManage ? (
            <details className="weld-qual-welders">
              <summary>Welders and stamps</summary>
              <ul>
                {employees
                  .filter((row) => row.is_active)
                  .map((row) => (
                    <li key={row.id}>
                      <label>
                        <input
                          type="checkbox"
                          checked={row.is_welder}
                          onChange={(e) => void toggleWelder(row, e.target.checked)}
                        />
                        {row.full_name}
                      </label>
                      <input
                        value={stampEdits[row.id] ?? row.welder_stamp}
                        placeholder="Stamp"
                        onChange={(e) => setStampEdits((prev) => ({ ...prev, [row.id]: e.target.value }))}
                        onBlur={() => {
                          if (row.is_welder) void toggleWelder(row, true)
                        }}
                      />
                    </li>
                  ))}
              </ul>
            </details>
          ) : null}

          {welders.length === 0 ? <p className="weld-qual-missing">No welders marked yet.</p> : null}

          <div className="resources-table-wrap">
            <table className="resources-table">
              <thead>
                <tr>
                  <th>Welder</th>
                  <th>Stamp</th>
                  <th>WPQ #</th>
                  <th>Test WPS</th>
                  <th>Process</th>
                  <th>Manual/Machine</th>
                  <th>Positions</th>
                  <th>P-number range</th>
                  <th>Test date</th>
                  <th>Status</th>
                  <th>PDF</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {filteredWpqs.map((row) => {
                  const welder = employees.find((item) => item.id === row.welder_employee_id)
                  const info = wpqStatus(row, continuity)
                  const testWps = wps.find((item) => item.id === row.test_wps_document_id)
                  return (
                    <tr key={row.id}>
                      <td>{welder?.full_name || '—'}</td>
                      <td>{welder?.welder_stamp || '—'}</td>
                      <td>{row.wpq_number || row.title}</td>
                      <td>{testWps?.title || '—'}</td>
                      <td>{row.weld_processes.join(', ') || '—'}</td>
                      <td>{row.weld_modes.join(', ') || '—'}</td>
                      <td>{row.positions_qualified.join(', ') || '—'}</td>
                      <td>{row.p_number_range || '—'}</td>
                      <td>{row.test_date || '—'}</td>
                      <td>
                        <span className={`weld-qual-chip weld-qual-chip--${info.status}`}>
                          {wpqStatusLabel(info.status)}
                        </span>
                      </td>
                      <td>
                        {row.storage_path ? (
                          <a href={resourceDocumentPublicUrl(row.storage_path)} target="_blank" rel="noreferrer">
                            PDF
                          </a>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td>
                        {canManage ? (
                          <>
                            <button
                              type="button"
                              className="button-secondary"
                              onClick={() => {
                                setEditingId(row.id)
                                setDraft(draftFrom(row))
                              }}
                            >
                              Edit
                            </button>
                            {!row.revoked_at ? (
                              <button type="button" className="button-secondary" onClick={() => void revokeWpq(row)}>
                                Revoke
                              </button>
                            ) : null}
                          </>
                        ) : null}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          {welders
            .filter((welder) => !wpqs.some((row) => row.welder_employee_id === welder.id && !row.revoked_at))
            .map((welder) => (
              <p key={welder.id} className="weld-qual-missing">
                {welder.full_name}: No WPQ on file
              </p>
            ))}
        </>
      ) : (
        <>
          <div className="weld-qual-toolbar">
            <label>
              Welder
              <select value={logWelderId} onChange={(e) => setLogWelderId(e.target.value)}>
                {welders.map((row) => (
                  <option key={row.id} value={row.id}>
                    {welderChoiceLabel(row)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Year
              <input type="number" value={year} onChange={(e) => setYear(Number(e.target.value) || year)} />
            </label>
            <label>
              Checked By
              <input value={checkedBy} onChange={(e) => setCheckedBy(e.target.value)} />
            </label>
            <button type="button" className="button-secondary" onClick={() => openPrint(false)}>
              Print this welder
            </button>
            <button type="button" className="button-secondary" onClick={() => openPrint(true)}>
              Print all welders
            </button>
            <button type="button" className="button-secondary" onClick={() => setHistoryOpen(true)}>
              Change history
            </button>
          </div>
          {historyError ? (
            <p className="status-breakdown-note">
              {historyError}. Run migration-weld-continuity-audit.sql in Supabase, then refresh.
            </p>
          ) : null}
          {renderLog()}
        </>
      )}

      {draft ? (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <div className="modal-card weld-qual-form">
            <h3>{editingId ? 'Edit WPQ' : 'Add WPQ'}</h3>
            <label>
              Welder
              <select value={draft.welderId} onChange={(e) => setDraft({ ...draft, welderId: e.target.value })}>
                <option value="">Select welder</option>
                {welders.map((row) => (
                  <option key={row.id} value={row.id}>
                    {welderChoiceLabel(row)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              WPQ #
              <input value={draft.wpqNumber} onChange={(e) => setDraft({ ...draft, wpqNumber: e.target.value })} />
            </label>
            <label>
              Title
              <input value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
            </label>
            <label>
              Test date
              <input type="date" value={draft.testDate} onChange={(e) => setDraft({ ...draft, testDate: e.target.value })} />
            </label>
            <label>
              Test WPS
              <select value={draft.testWpsId} onChange={(e) => setDraft({ ...draft, testWpsId: e.target.value })}>
                <option value="">None</option>
                {wps.map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.title}
                  </option>
                ))}
              </select>
            </label>
            <fieldset>
              <legend>Process</legend>
              {WELD_PROCESSES.map((process) => (
                <label key={process}>
                  <input
                    type="checkbox"
                    checked={draft.processes.includes(process)}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        processes: e.target.checked
                          ? [...draft.processes, process]
                          : draft.processes.filter((item) => item !== process),
                      })
                    }
                  />
                  {process}
                </label>
              ))}
            </fieldset>
            <fieldset>
              <legend>Manual/Machine</legend>
              {WELD_MODES.map((mode) => (
                <label key={mode}>
                  <input
                    type="checkbox"
                    checked={draft.modes.includes(mode)}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        modes: e.target.checked ? [...draft.modes, mode] : draft.modes.filter((item) => item !== mode),
                      })
                    }
                  />
                  {mode}
                </label>
              ))}
            </fieldset>
            <label>
              Positions
              <input
                value={draft.positions}
                placeholder="6G, 3G"
                onChange={(e) => setDraft({ ...draft, positions: e.target.value })}
              />
            </label>
            <label>
              P-number range
              <input value={draft.pRange} onChange={(e) => setDraft({ ...draft, pRange: e.target.value })} />
            </label>
            <label>
              F-numbers
              <input value={draft.fNumbers} onChange={(e) => setDraft({ ...draft, fNumbers: e.target.value })} />
            </label>
            <label>
              Deposit thickness max
              <input value={draft.depositMax} onChange={(e) => setDraft({ ...draft, depositMax: e.target.value })} />
            </label>
            <label>
              Pipe diameter min
              <input value={draft.pipeMin} onChange={(e) => setDraft({ ...draft, pipeMin: e.target.value })} />
            </label>
            <label>
              Backing
              <input value={draft.backing} onChange={(e) => setDraft({ ...draft, backing: e.target.value })} />
            </label>
            <label>
              Continuity material
              <input
                value={draft.continuityLabel}
                placeholder="Carbon Steel"
                onChange={(e) => setDraft({ ...draft, continuityLabel: e.target.value })}
              />
            </label>
            <label>
              Joint or overlay
              <select
                value={draft.jointOrOverlay}
                onChange={(e) => setDraft({ ...draft, jointOrOverlay: e.target.value as JointOrOverlay })}
              >
                <option value="Joint">Joint</option>
                <option value="Overlay">Overlay</option>
              </select>
            </label>
            <fieldset>
              <legend>WPS this welder works to</legend>
              {wps.map((row) => (
                <label key={row.id}>
                  <input
                    type="checkbox"
                    checked={draft.continuityWpsIds.includes(row.id)}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        continuityWpsIds: e.target.checked
                          ? [...draft.continuityWpsIds, row.id]
                          : draft.continuityWpsIds.filter((id) => id !== row.id),
                      })
                    }
                  />
                  {row.title}
                </label>
              ))}
            </fieldset>
            <label>
              PDF
              <input type="file" accept="application/pdf" onChange={(e) => setDraft({ ...draft, file: e.target.files?.[0] ?? null })} />
            </label>
            <div className="modal-actions">
              <button type="button" className="button-secondary" onClick={() => setDraft(null)}>
                Cancel
              </button>
              <button type="button" className="button-primary" disabled={saving} onClick={() => void saveWpq()}>
                {saving ? 'Saving…' : 'Save WPQ'}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {cellDetail ? (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <div className="modal-card weld-qual-form">
            <h3>
              {cellDetail.month.slice(0, 7)} · {wpqLabel(cellDetail.wpq_document_id)}
            </h3>
            <p>
              Marked by {cellDetail.entered_by || '—'} on {formatContinuityWhen(cellDetail.created_at)}
            </p>
            <p>
              Source:{' '}
              {cellDetail.source === 'traveler' ? 'Traveler' : cellDetail.source === 'import' ? 'Import' : 'Manual'}
            </p>
            <h4>Jobs</h4>
            {cellDetail.job_links.length === 0 ? <p>No job recorded.</p> : null}
            <ul>
              {cellDetail.job_links.map((link, index) => (
                <li key={`${link.valveId}-${link.addedAt}-${index}`}>
                  {link.valveId || 'Job'} — added by {link.addedBy || '—'}
                  {link.addedAt ? ` on ${formatContinuityWhen(link.addedAt)}` : ''}
                </li>
              ))}
            </ul>
            <p>Notes: {cellDetail.notes || '—'}</p>
            <h4>History</h4>
            <ul>
              {history
                .filter((row) => row.continuity_id === cellDetail.id)
                .slice()
                .sort((a, b) => b.changed_at.localeCompare(a.changed_at))
                .map((row) => (
                  <li key={row.id}>
                    {formatContinuityWhen(row.changed_at)} — {row.changed_by_name || '—'} —{' '}
                    {continuityActionLabel(row.action)}
                    {row.reason ? ` — ${row.reason}` : ''}
                  </li>
                ))}
            </ul>
            {canManage ? (
              <label>
                Reason to remove
                <input value={removeReason} onChange={(e) => setRemoveReason(e.target.value)} />
              </label>
            ) : null}
            <div className="modal-actions">
              <button
                type="button"
                className="button-secondary"
                onClick={() => {
                  setCellDetail(null)
                  setRemoveReason('')
                }}
              >
                Close
              </button>
              {canManage ? (
                <button type="button" className="button-primary" onClick={() => void removeMark()}>
                  Remove mark
                </button>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}

      {historyOpen ? (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <div className="modal-card weld-qual-form">
            <h3>Change history</h3>
            <div className="modal-actions">
              <button type="button" className="button-secondary" onClick={() => setHistoryNewestFirst((value) => !value)}>
                Sort by date ({historyNewestFirst ? 'newest first' : 'oldest first'})
              </button>
              <button type="button" className="button-secondary" onClick={printHistory}>
                Print history
              </button>
              <button type="button" className="button-secondary" onClick={() => setHistoryOpen(false)}>
                Close
              </button>
            </div>
            <table className="resources-table">
              <thead>
                <tr>
                  <th>
                    <button type="button" className="weld-qual-cell" onClick={() => setHistoryNewestFirst((value) => !value)}>
                      Date
                    </button>
                  </th>
                  <th>Who</th>
                  <th>Action</th>
                  <th>WPQ</th>
                  <th>Month</th>
                  <th>Job</th>
                  <th>Reason</th>
                </tr>
              </thead>
              <tbody>
                {yearHistory.map((row) => (
                  <tr key={row.id}>
                    <td>{formatContinuityWhen(row.changed_at)}</td>
                    <td>{row.changed_by_name || '—'}</td>
                    <td>{continuityActionLabel(row.action)}</td>
                    <td>{wpqLabel(row.wpq_document_id)}</td>
                    <td>{row.month.slice(0, 7)}</td>
                    <td>{historyJobLabel(row) || '—'}</td>
                    <td>{row.reason || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      {cellNote ? (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <div className="modal-card">
            <h3>Mark {cellNote.month.slice(0, 7)}</h3>
            <label>
              Job or note
              <input value={cellNote.job} onChange={(e) => setCellNote({ ...cellNote, job: e.target.value })} />
            </label>
            <label>
              Note
              <input value={cellNote.note} onChange={(e) => setCellNote({ ...cellNote, note: e.target.value })} />
            </label>
            <div className="modal-actions">
              <button type="button" className="button-secondary" onClick={() => setCellNote(null)}>
                Cancel
              </button>
              <button type="button" className="button-primary" onClick={() => void markMonth()}>
                Mark welded
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )

  function renderLog() {
    const welder = welders.find((row) => row.id === logWelderId)
    if (!welder) return <p className="weld-qual-missing">No welder selected.</p>
    const rows = wpqs.filter((row) => row.welder_employee_id === welder.id)
    const mismatched = continuity.filter(
      (row) =>
        row.welder_employee_id === welder.id &&
        !wpqs.some((wpq) => wpq.id === row.wpq_document_id && wpq.welder_employee_id === welder.id),
    )
    const canMark = canManage || me?.id === welder.id
    const today = localToday()
    return (
      <div>
        <h3>Quality Assurance Documentation</h3>
        <p>
          Year: {year} &nbsp; Welder Name: {welder.full_name} &nbsp; Stamp: {welder.welder_stamp || '—'}
        </p>
        <p>X Denotes Welded That Month &nbsp; () Denotes Did Not Weld That Month</p>
        {rows.length === 0 ? <p className="weld-qual-missing">{welder.full_name}: No WPQ on file</p> : null}
        {mismatched.length > 0 ? (
          <p className="weld-qual-missing">
            Warning: {mismatched.length} continuity mark{mismatched.length === 1 ? '' : 's'} use a WPQ that belongs to another welder.
          </p>
        ) : null}
        {(['Joint', 'Overlay'] as JointOrOverlay[]).map((kind) => (
          <section key={kind}>
            <h4>Manual/Machine {kind}</h4>
            <table className="resources-table weld-qual-log">
              <thead>
                <tr>
                  <th>Material</th>
                  <th>Process</th>
                  <th>WPS</th>
                  <th>WPQ</th>
                  {MONTHS.map((month) => (
                    <th key={month}>{month}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows
                  .filter((row) => (row.joint_or_overlay ?? 'Joint') === kind)
                  .map((row) => (
                    <tr key={row.id}>
                      <td>{row.continuity_label || '—'}</td>
                      <td>{row.weld_processes.join(', ') || '—'}</td>
                      <td>
                        {row.continuity_wps_document_ids.map((id) => (
                          <div key={id}>{wps.find((doc) => doc.id === id)?.title ?? id}</div>
                        ))}
                      </td>
                      <td>{row.wpq_number || row.title}</td>
                      {MONTHS.map((_, index) => {
                        const month = `${year}-${String(index + 1).padStart(2, '0')}-01`
                        const hit = continuity.find(
                          (item) => item.wpq_document_id === row.id && item.month.slice(0, 10) === month,
                        )
                        const mark = continuityCellMark(month, today, Boolean(hit))
                        const future = month > monthStart(today)
                        return (
                          <td key={month}>
                            <button
                              type="button"
                              className="weld-qual-cell"
                              disabled={future || (!canMark && !hit)}
                              title={
                                hit
                                  ? `Marked by ${hit.entered_by || '—'}, ${formatContinuityDay(hit.created_at)}${
                                      hit.job_links.map((link) => link.valveId).filter(Boolean).length
                                        ? ` · ${hit.job_links.map((link) => link.valveId).filter(Boolean).join(', ')}`
                                        : ''
                                    }`
                                  : undefined
                              }
                              onClick={() => {
                                if (hit) {
                                  setCellDetail(hit)
                                  setRemoveReason('')
                                  return
                                }
                                if (!canMark || future) return
                                setCellNote({ wpqId: row.id, month, note: '', job: '' })
                              }}
                            >
                              {mark}
                            </button>
                          </td>
                        )
                      })}
                    </tr>
                  ))}
              </tbody>
            </table>
          </section>
        ))}
      </div>
    )
  }
}
