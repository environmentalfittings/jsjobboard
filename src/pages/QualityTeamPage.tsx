import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { SignedFileAnchor, SignedFileImg } from '../components/SignedFile'
import { useToast } from '../components/ToastNotification'
import { useAuth } from '../contexts/AuthContext'
import { useOrganization } from '../contexts/OrganizationContext'
import { useEmployees } from '../hooks/useEmployees'
import { useCompanyWorkflow } from '../hooks/useCompanyWorkflow'
import {
  valveRowBelongsToCompany,
  valveOrganizationId,
  resolveActiveCompanyKey,
  employeeBelongsToCompany,
  loadValveOrganizationIdMap,
} from '../lib/companyDataScope'
import { saveItpLibraryPlan } from '../lib/itpLibraryStorage'
import { notifyFlaggerItpResolution } from '../lib/messages'
import { listQualityIncrs } from '../lib/qualityIncrs'
import {
  collectFlaggedItemsFromItps,
  isQualityTeamMember,
  loadActiveQualityTeamItps,
  loadCurrentUserQualityTeamLevel,
  loadInProcessMissingItps,
  loadWarehouseRtsUnsignedItps,
  qualityTeamMembersFromEmployees,
  qualityTeamFlagOwnersFromEmployees,
  DEFAULT_WAREHOUSE_RTS_UNSIGNED_LOOKBACK,
  WAREHOUSE_RTS_UNSIGNED_LOOKBACK_OPTIONS,
  type InProcessMissingItpRow,
  type QualityTeamFlaggedItem,
  type QualityTeamItpRow,
  type WarehouseRtsUnsignedItpRow,
  type WarehouseRtsUnsignedLookback,
} from '../lib/qualityTeam'
import { hasAdminAccess } from '../lib/roles'
import {
  QUALITY_TEAM_LEVEL_OPTIONS,
  qualityTeamLevelLabel,
  type Employee,
  type QualityTeamLevel,
} from '../types/employees'
import { getExec, type ItpLibraryPlanPayload, type ItpQcReviewStatus } from '../types/itpLibraryPlan'
import { formatIncrMoney, incrCostOfQuality, type QualityIncr } from '../types/qualityIncr'

type StatusFilter = 'all' | ItpQcReviewStatus
type FlagFilter = 'open' | 'resolved' | 'all'

function formatWhen(value: string | null | undefined) {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString()
}

function flagOwnerDraftEmployeeId(item: QualityTeamFlaggedItem, members: Employee[]): string {
  if (item.flagOwnerEmployeeId) {
    const byId = members.find((m) => m.id === item.flagOwnerEmployeeId)
    if (byId) return byId.id
  }
  if (item.flagOwnerUserId) {
    const byAuth = members.find((m) => m.auth_user_id === item.flagOwnerUserId)
    if (byAuth) return byAuth.id
  }
  if (item.flagOwnerName) {
    const byName = members.find((m) => m.full_name === item.flagOwnerName)
    if (byName) return byName.id
  }
  return ''
}

export function QualityTeamPage() {
  const { showToast } = useToast()
  const { user, username, role } = useAuth()
  const { activeOrganization } = useOrganization()
  const workflow = useCompanyWorkflow()
  const { employees, error: employeesError, loading: employeesLoading, reload: reloadEmployees } =
    useEmployees()
  const [rows, setRows] = useState<QualityTeamItpRow[]>([])
  const [qualityTeamLevel, setQualityTeamLevel] = useState<QualityTeamLevel>('none')
  const [loading, setLoading] = useState(true)
  const [savingKey, setSavingKey] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const [cellFilter, setCellFilter] = useState('')
  const [levelFilter, setLevelFilter] = useState<QualityTeamLevel | 'all'>('all')
  const [flagFilter, setFlagFilter] = useState<FlagFilter>('open')
  const [draftOwners, setDraftOwners] = useState<Record<string, string>>({})
  const [draftResolutions, setDraftResolutions] = useState<Record<string, string>>({})
  const [incrRows, setIncrRows] = useState<QualityIncr[]>([])
  const [incrLoading, setIncrLoading] = useState(true)
  const [incrError, setIncrError] = useState<string | null>(null)
  const [incrStatusFilter, setIncrStatusFilter] = useState<'all' | 'open' | 'closed' | 'void' | 'corporate'>('open')
  const [rtsUnsignedRows, setRtsUnsignedRows] = useState<WarehouseRtsUnsignedItpRow[]>([])
  const [rtsUnsignedLoading, setRtsUnsignedLoading] = useState(true)
  const [rtsUnsignedLookback, setRtsUnsignedLookback] = useState<WarehouseRtsUnsignedLookback>(
    DEFAULT_WAREHOUSE_RTS_UNSIGNED_LOOKBACK,
  )
  const [rtsIncludeAccepted, setRtsIncludeAccepted] = useState(false)
  const [missingItpRows, setMissingItpRows] = useState<InProcessMissingItpRow[]>([])
  const [missingItpLoading, setMissingItpLoading] = useState(true)

  const companyScope = useMemo(
    () => ({
      workflowKey: resolveActiveCompanyKey(workflow.key, activeOrganization),
      activeOrganization,
    }),
    [workflow.key, activeOrganization],
  )
  const companyReportName = activeOrganization?.name?.trim() || (companyScope.workflowKey === 'vsi' ? 'VSI' : '')

  const filterByCompanyValve = useCallback(
    <T extends { valveRowId: number }>(
      items: T[],
      organizationIdByValveRowId?: Map<number, string | null>,
    ): T[] =>
      items.filter((item) =>
        valveRowBelongsToCompany(item.valveRowId, {
          workflowKey: companyScope.workflowKey,
          activeOrganization: companyScope.activeOrganization,
          valveOrganizationId:
            organizationIdByValveRowId?.get(item.valveRowId) ??
            valveOrganizationId((item as T & { valve?: unknown }).valve),
        }),
      ),
    [companyScope],
  )

  // Same roster source as Admin → Employees (Coy / Colten levels show up there).
  const members = useMemo(
    () =>
      qualityTeamMembersFromEmployees(employees).filter((row) =>
        employeeBelongsToCompany(row.company, companyScope),
      ),
    [employees, companyScope],
  )
  const flagOwners = useMemo(
    () =>
      qualityTeamFlagOwnersFromEmployees(employees).filter((row) =>
        employeeBelongsToCompany(row.company, companyScope),
      ),
    [employees, companyScope],
  )

  const reloadRtsUnsigned = useCallback(
    async (options?: {
      lookback?: WarehouseRtsUnsignedLookback
      includeAccepted?: boolean
    }) => {
      const lookback = options?.lookback ?? rtsUnsignedLookback
      const includeAccepted = options?.includeAccepted ?? rtsIncludeAccepted
      setRtsUnsignedLoading(true)
      const rtsResult = await loadWarehouseRtsUnsignedItps({ lookback, includeAccepted })
      if (rtsResult.error) showToast(rtsResult.error)
      const organizationIdByValveRowId = await loadValveOrganizationIdMap(
        rtsResult.rows.map((row) => row.valveRowId),
      )
      setRtsUnsignedRows(filterByCompanyValve(rtsResult.rows, organizationIdByValveRowId))
      setRtsUnsignedLoading(false)
    },
    [filterByCompanyValve, rtsIncludeAccepted, rtsUnsignedLookback, showToast],
  )

  const reload = useCallback(async () => {
    setLoading(true)
    setIncrLoading(true)
    setRtsUnsignedLoading(true)
    setMissingItpLoading(true)
    const [itpResult, incrResult, rtsResult, missingItpResult] = await Promise.all([
      loadActiveQualityTeamItps(),
      listQualityIncrs(),
      loadWarehouseRtsUnsignedItps({
        lookback: rtsUnsignedLookback,
        includeAccepted: rtsIncludeAccepted,
      }),
      loadInProcessMissingItps(),
    ])
    await reloadEmployees()
    if (itpResult.error) showToast(itpResult.error)
    if (rtsResult.error) showToast(rtsResult.error)
    if (missingItpResult.error) showToast(missingItpResult.error)
    const organizationIdByValveRowId = await loadValveOrganizationIdMap([
      ...itpResult.rows.map((row) => row.valveRowId),
      ...incrResult.data.map((row) => row.valve_row_id),
      ...rtsResult.rows.map((row) => row.valveRowId),
      ...missingItpResult.rows.map((row) => row.valveRowId),
    ])
    setRows(filterByCompanyValve(itpResult.rows, organizationIdByValveRowId))
    setIncrRows(
      incrResult.data.filter((row) => {
        if (row.valve_row_id == null) return companyScope.workflowKey === 'js-valve'
        return valveRowBelongsToCompany(row.valve_row_id, {
          workflowKey: companyScope.workflowKey,
          activeOrganization: companyScope.activeOrganization,
          valveOrganizationId: organizationIdByValveRowId.get(row.valve_row_id) ?? null,
        })
      }),
    )
    setIncrError(incrResult.error)
    setRtsUnsignedRows(filterByCompanyValve(rtsResult.rows, organizationIdByValveRowId))
    setMissingItpRows(filterByCompanyValve(missingItpResult.rows, organizationIdByValveRowId))
    setLoading(false)
    setIncrLoading(false)
    setRtsUnsignedLoading(false)
    setMissingItpLoading(false)
  }, [
    companyScope,
    filterByCompanyValve,
    reloadEmployees,
    rtsIncludeAccepted,
    rtsUnsignedLookback,
    showToast,
  ])

  useEffect(() => {
    void reload()
  }, [reload])

  useEffect(() => {
    if (!employeesError) return
    showToast(employeesError)
  }, [employeesError, showToast])

  useEffect(() => {
    const flagged = collectFlaggedItemsFromItps(rows)
    setDraftOwners((prev) => {
      const next: Record<string, string> = {}
      let changed = false
      for (const item of flagged) {
        const value = flagOwnerDraftEmployeeId(item, flagOwners)
        next[item.key] = value
        if (prev[item.key] !== value) changed = true
      }
      if (!changed && Object.keys(prev).length === Object.keys(next).length) return prev
      return next
    })
  }, [rows, flagOwners])

  useEffect(() => {
    const flagged = collectFlaggedItemsFromItps(rows)
    setDraftResolutions((prev) => {
      const next: Record<string, string> = {}
      let changed = false
      for (const item of flagged) {
        next[item.key] = item.flagResolution
        if (prev[item.key] !== item.flagResolution) changed = true
      }
      if (!changed && Object.keys(prev).length === Object.keys(next).length) return prev
      return next
    })
  }, [rows])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      if (!user?.id) {
        setQualityTeamLevel('none')
        return
      }
      const level = await loadCurrentUserQualityTeamLevel({
        userId: user.id,
        username,
      })
      if (cancelled) return
      setQualityTeamLevel(level)
    })()
    return () => {
      cancelled = true
    }
  }, [user?.id, username])

  const canManageFlags = isQualityTeamMember(qualityTeamLevel) || hasAdminAccess(role)

  const incrStats = useMemo(() => {
    let open = 0
    let closed = 0
    let voided = 0
    let corporate = 0
    let costOfQuality = 0
    for (const row of incrRows) {
      if (row.status === 'open') open += 1
      else if (row.status === 'closed') closed += 1
      else if (row.status === 'void') voided += 1
      if (row.requires_corporate_ncr) corporate += 1
      costOfQuality += incrCostOfQuality(row)
    }
    return { open, closed, voided, corporate, total: incrRows.length, costOfQuality }
  }, [incrRows])

  const filteredIncrRows = useMemo(() => {
    return incrRows.filter((row) => {
      if (incrStatusFilter === 'open') return row.status === 'open'
      if (incrStatusFilter === 'closed') return row.status === 'closed'
      if (incrStatusFilter === 'void') return row.status === 'void'
      if (incrStatusFilter === 'corporate') return row.requires_corporate_ncr
      return true
    })
  }, [incrRows, incrStatusFilter])

  const cellOptions = useMemo(() => {
    const set = new Set<string>()
    for (const row of rows) {
      const cell = row.cell?.trim()
      if (cell) set.add(cell)
    }
    return [...set].sort((a, b) => a.localeCompare(b))
  }, [rows])

  const pendingRows = useMemo(
    () => rows.filter((row) => row.status === 'pending_review'),
    [rows],
  )

  const flaggedItems = useMemo(() => collectFlaggedItemsFromItps(rows), [rows])

  const filteredFlags = useMemo(() => {
    return flaggedItems.filter((item) => {
      if (flagFilter === 'open' && item.isResolved) return false
      if (flagFilter === 'resolved' && !item.isResolved) return false
      return true
    })
  }, [flaggedItems, flagFilter])

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase()
    return rows.filter((row) => {
      if (statusFilter !== 'all' && row.status !== statusFilter) return false
      if (cellFilter && (row.cell ?? '') !== cellFilter) return false
      if (!q) return true
      const haystack = [
        row.valveId,
        row.customer,
        row.cell,
        row.jobType,
        row.statusLabel,
        row.acceptedByName,
        row.generatedByName,
      ]
        .join(' ')
        .toLowerCase()
      return haystack.includes(q)
    })
  }, [rows, search, statusFilter, cellFilter])

  const filteredMembers = useMemo(() => {
    if (levelFilter === 'all') return members
    return members.filter((m) => m.quality_team_level === levelFilter)
  }, [members, levelFilter])

  const saveFlagTicket = async (
    item: QualityTeamFlaggedItem,
    options: { ownerEmployeeId: string; resolution: string; issueResolution: boolean },
  ) => {
    if (!canManageFlags) {
      showToast('Only Quality Team members can update flag tickets')
      return
    }
    if (!user?.id) {
      showToast('Sign in required')
      return
    }

    const owner =
      options.ownerEmployeeId.trim() === ''
        ? null
        : flagOwners.find((m) => m.id === options.ownerEmployeeId) ?? null
    if (options.ownerEmployeeId && !owner) {
      showToast('Owner must be Quality Team Admin, Manager, or Supervisor')
      return
    }

    const resolution = options.resolution.trim()
    if (options.issueResolution && !resolution) {
      showToast('Enter a resolution before issuing it')
      return
    }

    const current = getExec(item.plan, item.itemId)
    const now = new Date().toISOString()
    const nextExec = options.issueResolution
      ? {
          ...current,
          flagOwnerEmployeeId: owner?.id ?? null,
          flagOwnerUserId: owner?.auth_user_id ?? null,
          flagOwnerName: owner?.full_name ?? null,
          flagResolution: resolution,
          flagResolvedAt: now,
          flagResolvedByUserId: user.id,
          flagResolvedByName: username || 'Quality Team',
        }
      : {
          ...current,
          flagOwnerEmployeeId: owner?.id ?? null,
          flagOwnerUserId: owner?.auth_user_id ?? null,
          flagOwnerName: owner?.full_name ?? null,
        }

    const nextPlan: ItpLibraryPlanPayload = {
      ...item.plan,
      exec: {
        ...item.plan.exec,
        [item.itemId]: nextExec,
      },
    }

    setSavingKey(item.key)
    try {
      const saved = await saveItpLibraryPlan(item.valve, nextPlan)
      setRows((prev) =>
        prev.map((row) =>
          row.valveRowId === item.valveRowId
            ? {
                ...row,
                plan: saved.plan,
                updatedAt: saved.plan.updatedAt,
              }
            : row,
        ),
      )

      if (options.issueResolution && resolution && item.flaggedByUserId) {
        const notifyError = await notifyFlaggerItpResolution({
          valveRowId: item.valveRowId,
          valveId: item.valveId,
          itemName: item.itemName,
          flagReason: item.flagReason,
          resolution,
          ownerName: owner?.full_name || username || 'Quality Team',
          recipientUserId: item.flaggedByUserId,
          senderUserId: user.id,
          senderName: username || 'Quality Team',
        })
        if (notifyError) {
          showToast(`Resolution saved, but notify failed: ${notifyError}`)
        } else if (item.flaggedByUserId === user.id) {
          showToast('Resolution saved — notification added to your Messages')
        } else {
          showToast('Resolution saved on ITP and flagger notified')
        }
        window.dispatchEvent(new Event('jsjb-inbox-refresh'))
      } else if (options.issueResolution && resolution && !item.flaggedByUserId) {
        showToast('Resolution saved on ITP (no flagger login on file to notify)')
      } else if (options.issueResolution) {
        showToast('Resolution saved on ITP')
      } else {
        showToast('Flag owner updated')
      }
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Could not update flag ticket')
    } finally {
      setSavingKey(null)
    }
  }

  const reopenFlagTicket = async (item: QualityTeamFlaggedItem) => {
    if (!canManageFlags) {
      showToast('Only Quality Team members can reopen flag tickets')
      return
    }
    if (!user?.id) {
      showToast('Sign in required')
      return
    }
    if (
      !window.confirm(
        'Reopen this flagged issue? The resolution will be cleared and it will appear under Open again.',
      )
    ) {
      return
    }

    const current = getExec(item.plan, item.itemId)
    const nextPlan: ItpLibraryPlanPayload = {
      ...item.plan,
      exec: {
        ...item.plan.exec,
        [item.itemId]: {
          ...current,
          flagResolution: '',
          flagResolvedAt: null,
          flagResolvedByUserId: null,
          flagResolvedByName: null,
        },
      },
    }

    setSavingKey(item.key)
    try {
      const saved = await saveItpLibraryPlan(item.valve, nextPlan)
      setRows((prev) =>
        prev.map((row) =>
          row.valveRowId === item.valveRowId
            ? {
                ...row,
                plan: saved.plan,
                updatedAt: saved.plan.updatedAt,
              }
            : row,
        ),
      )
      setDraftResolutions((prev) => ({ ...prev, [item.key]: '' }))
      showToast('Issue reopened')
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Could not reopen flag ticket')
    } finally {
      setSavingKey(null)
    }
  }

  return (
    <section className="dashboard-page quality-team-page">
      <div className="dashboard-title-row">
        <h2 className="dashboard-title">
          Quality Team{companyReportName ? ` · ${companyReportName}` : ''}
        </h2>
        <button type="button" className="button-secondary" disabled={loading} onClick={() => void reload()}>
          Refresh
        </button>
      </div>
      <p className="placeholder-copy">
        {companyScope.workflowKey === 'vsi'
          ? 'VSI quality review. Historical JS Valve ITPs, flags, and INCRs are not included.'
          : 'Review ITPs, work flagged checklist tickets, catch Warehouse RTS jobs that still need ITP sign-off, manage INCRs (non-conformance reports), and see who is on the Quality Team.'}
      </p>

      <section className="dashboard-panel">
        <div className="dashboard-title-row">
          <h3>Flagged items (QA/QC)</h3>
          <label className="quality-team-level-filter">
            Show
            <select value={flagFilter} onChange={(e) => setFlagFilter(e.target.value as FlagFilter)}>
              <option value="open">Open</option>
              <option value="resolved">Resolved</option>
              <option value="all">All</option>
            </select>
          </label>
        </div>
        {!canManageFlags ? (
          <p className="placeholder-copy resources-hint">
            Assign yourself a Quality Team level on Employees to own tickets and issue resolutions
            (shop Admins can also manage these).
          </p>
        ) : null}
        {loading || employeesLoading ? (
          <p className="placeholder-copy">Loading…</p>
        ) : filteredFlags.length === 0 ? (
          <p className="placeholder-copy">
            {flagFilter === 'open' ? 'No open flagged items.' : 'No flagged items match this filter.'}
            <span className="quality-team-flag-scan-hint">
              {' '}
              Scanned {rows.length} library ITP{rows.length === 1 ? '' : 's'}
              {flaggedItems.length > 0 ? ` (${flaggedItems.length} flagged total).` : '.'}
            </span>
          </p>
        ) : (
          <div className="quality-team-flag-list">
            {flagOwners.length === 0 && canManageFlags ? (
              <p className="placeholder-copy resources-hint">
                No eligible owners yet. On{' '}
                <Link to="/admin/employees">Employees</Link>, set Quality Team to Admin, Manager, or
                Supervisor (Technicians cannot own flag tickets).
              </p>
            ) : null}
            {filteredFlags.map((item) => {
              const busy = savingKey === item.key
              return (
                <article
                  key={item.key}
                  className={`quality-team-flag-card${item.isResolved ? ' is-resolved' : ''}`}
                >
                  <div className="quality-team-flag-card-top">
                    <div>
                      <h4>{item.itemName}</h4>
                      <p className="quality-team-flag-meta">
                        {item.valveId}
                        {item.customer ? ` · ${item.customer}` : ''}
                        {item.cell ? ` · ${item.cell}` : ''}
                        {' · '}
                        Flagged by {item.flaggedByName || '—'} · {formatWhen(item.flaggedAt)}
                      </p>
                    </div>
                    <Link className="link-button" to={`/itp/${item.valveRowId}`}>
                      Open ITP
                    </Link>
                  </div>

                  <div className="quality-team-flag-problem">
                    <strong>Problem</strong>
                    <p>{item.flagReason}</p>
                    {item.flagPhotos.length > 0 ? (
                      <div className="itp-library-flag-photo-row">
                        {item.flagPhotos.map((photo) => (
                          <SignedFileAnchor
                            key={photo.id}
                            pathOrUrl={photo.storagePath || photo.url}
                            target="_blank"
                            rel="noreferrer"
                            className="itp-library-flag-photo-thumb"
                          >
                            <SignedFileImg pathOrUrl={photo.storagePath || photo.url} alt={photo.fileName} />
                          </SignedFileAnchor>
                        ))}
                      </div>
                    ) : null}
                  </div>

                  <div className="quality-team-flag-fields">
                    {item.isResolved ? (
                      <>
                        <div>
                          <strong className="quality-team-flag-readonly-label">Quality Team owner</strong>
                          <p className="quality-team-flag-readonly-value">
                            {item.flagOwnerName || 'Unassigned'}
                          </p>
                        </div>
                        <div>
                          <strong className="quality-team-flag-readonly-label">Resolution</strong>
                          <p className="quality-team-flag-readonly-value">
                            {item.flagResolution || '—'}
                          </p>
                        </div>
                      </>
                    ) : (
                      <>
                        <label>
                          Quality Team owner
                          <select
                            value={draftOwners[item.key] ?? ''}
                            disabled={!canManageFlags || busy}
                            onChange={(e) =>
                              setDraftOwners((prev) => ({ ...prev, [item.key]: e.target.value }))
                            }
                          >
                            <option value="">Unassigned</option>
                            {flagOwners.map((m) => (
                              <option key={m.id} value={m.id}>
                                {m.full_name} ({qualityTeamLevelLabel(m.quality_team_level)})
                              </option>
                            ))}
                          </select>
                          {!employeesLoading && flagOwners.length === 0 ? (
                            <span className="resources-hint">
                              Owners must be Admin, Manager, or Supervisor — set on{' '}
                              <Link to="/admin/employees">Employees</Link>.
                            </span>
                          ) : null}
                        </label>
                        <label>
                          Resolution
                          <textarea
                            rows={3}
                            value={draftResolutions[item.key] ?? ''}
                            disabled={!canManageFlags || busy}
                            placeholder="QC resolution / disposition…"
                            onChange={(e) =>
                              setDraftResolutions((prev) => ({ ...prev, [item.key]: e.target.value }))
                            }
                          />
                        </label>
                      </>
                    )}
                  </div>

                  {item.isResolved ? (
                    <p className="quality-team-flag-resolved-note">
                      Resolved {formatWhen(item.flagResolvedAt)}
                      {item.flagResolvedByName ? ` by ${item.flagResolvedByName}` : ''}
                      {item.flagOwnerName ? ` · Owner ${item.flagOwnerName}` : ''}
                    </p>
                  ) : null}

                  {canManageFlags && !item.isResolved ? (
                    <div className="quality-team-flag-actions">
                      <button
                        type="button"
                        className="button-secondary"
                        disabled={busy}
                        onClick={() =>
                          void saveFlagTicket(item, {
                            ownerEmployeeId: draftOwners[item.key] ?? '',
                            resolution: draftResolutions[item.key] ?? '',
                            issueResolution: false,
                          })
                        }
                      >
                        {busy ? 'Saving…' : 'Save owner'}
                      </button>
                      <button
                        type="button"
                        className="button-primary"
                        disabled={busy}
                        onClick={() =>
                          void saveFlagTicket(item, {
                            ownerEmployeeId: draftOwners[item.key] ?? '',
                            resolution: draftResolutions[item.key] ?? '',
                            issueResolution: true,
                          })
                        }
                      >
                        {busy ? 'Saving…' : 'Save resolution & notify flagger'}
                      </button>
                    </div>
                  ) : null}

                  {canManageFlags && item.isResolved ? (
                    <div className="quality-team-flag-actions">
                      <button
                        type="button"
                        className="button-secondary"
                        disabled={busy}
                        onClick={() => void reopenFlagTicket(item)}
                      >
                        {busy ? 'Saving…' : 'Reopen issue'}
                      </button>
                    </div>
                  ) : null}
                </article>
              )
            })}
          </div>
        )}
      </section>

      <section className="dashboard-panel">
        <div className="dashboard-title-row">
          <h3>INCRs{companyReportName ? ` · ${companyReportName}` : ''}</h3>
          <Link to="/quality-team/incrs/new" className="button-secondary">
            Add
          </Link>
        </div>
        <p className="placeholder-copy resources-hint">
          {companyScope.workflowKey === 'vsi'
            ? 'VSI internal non-conformance reports. Historical JS Valve INCRs are not included. Open INCRs stay highlighted in red until status is Closed or Void.'
            : 'Internal non-conformance reports. Open INCRs stay highlighted in red until status is Closed or Void.'}
        </p>

        <div className="quality-incr-stats" role="group" aria-label="INCR statistics">
          <button
            type="button"
            className={`quality-incr-stat${incrStatusFilter === 'open' ? ' is-active' : ''} quality-incr-stat--open`}
            onClick={() => setIncrStatusFilter('open')}
          >
            <strong>{incrStats.open}</strong>
            <span>Open</span>
          </button>
          <button
            type="button"
            className={`quality-incr-stat${incrStatusFilter === 'closed' ? ' is-active' : ''}`}
            onClick={() => setIncrStatusFilter('closed')}
          >
            <strong>{incrStats.closed}</strong>
            <span>Closed</span>
          </button>
          <button
            type="button"
            className={`quality-incr-stat${incrStatusFilter === 'void' ? ' is-active' : ''}`}
            onClick={() => setIncrStatusFilter('void')}
          >
            <strong>{incrStats.voided}</strong>
            <span>Void</span>
          </button>
          <button
            type="button"
            className={`quality-incr-stat${incrStatusFilter === 'corporate' ? ' is-active' : ''}`}
            onClick={() => setIncrStatusFilter('corporate')}
          >
            <strong>{incrStats.corporate}</strong>
            <span>Corporate NCR</span>
          </button>
          <button
            type="button"
            className={`quality-incr-stat${incrStatusFilter === 'all' ? ' is-active' : ''}`}
            onClick={() => setIncrStatusFilter('all')}
          >
            <strong>{incrStats.total}</strong>
            <span>Total</span>
          </button>
          <div
            className="quality-incr-stat quality-incr-stat--coq"
            title="Labor + material on open and closed INCRs. Voided reports are not included."
          >
            <strong>{formatIncrMoney(incrStats.costOfQuality)}</strong>
            <span>Cost of quality</span>
          </div>
        </div>

        {incrError ? <p className="placeholder-copy text-red">{incrError}</p> : null}
        {incrLoading ? (
          <p className="placeholder-copy">Loading…</p>
        ) : filteredIncrRows.length === 0 ? (
          <p className="placeholder-copy">
            {incrRows.length === 0 ? 'No INCRs yet.' : 'No INCRs match this filter.'}
          </p>
        ) : (
          <div className="dashboard-table-wrap">
            <table className="dashboard-table quality-incr-table">
              <thead>
                <tr>
                  <th>INCR #</th>
                  <th>Status</th>
                  <th>WO</th>
                  <th>Customer</th>
                  <th>Dept</th>
                  <th>Corporate NCR</th>
                  <th>Date rejected</th>
                  <th>Created</th>
                  <th>By</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {filteredIncrRows.map((row) => {
                  const unresolved = row.status === 'open'
                  return (
                    <tr
                      key={row.id}
                      className={unresolved ? 'quality-incr-row--open' : 'quality-incr-row--resolved'}
                    >
                      <td>
                        <Link className="quality-incr-link" to={`/quality-team/incrs/${row.id}`}>
                          {row.incr_number}
                        </Link>
                      </td>
                      <td>
                        <span
                          className={
                            unresolved
                              ? 'quality-incr-status quality-incr-status--open'
                              : 'quality-incr-status'
                          }
                        >
                          {row.status}
                        </span>
                      </td>
                      <td>{row.valve_id ?? row.wo_so ?? '—'}</td>
                      <td>{row.customer_name ?? '—'}</td>
                      <td>{row.dept_responsible ?? '—'}</td>
                      <td>{row.requires_corporate_ncr ? 'Yes' : '—'}</td>
                      <td>{row.date_rejected ?? '—'}</td>
                      <td>{formatWhen(row.created_at)}</td>
                      <td>{row.created_by_name ?? '—'}</td>
                      <td className="report-table-action">
                        <Link className="button-secondary report-table-open-link" to={`/quality-team/incrs/${row.id}`}>
                          Open
                        </Link>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="dashboard-panel">
        <h3>Needs review</h3>
        {loading ? (
          <p className="placeholder-copy">Loading…</p>
        ) : pendingRows.length === 0 ? (
          <p className="placeholder-copy">No ITPs are waiting for Quality Team review.</p>
        ) : (
          <div className="dashboard-table-wrap">
            <table className="dashboard-table">
              <thead>
                <tr>
                  <th>Valve</th>
                  <th>Customer</th>
                  <th>Cell</th>
                  <th>Items</th>
                  <th>Revisions</th>
                  <th>Generated</th>
                  <th>Generated by</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {pendingRows.map((row) => (
                  <tr key={`pending-${row.valveRowId}`}>
                    <td>{row.valveId}</td>
                    <td>{row.customer ?? '—'}</td>
                    <td>{row.cell ?? '—'}</td>
                    <td>{row.itemCount}</td>
                    <td>{row.revisionCount > 0 ? row.revisionCount : '—'}</td>
                    <td>{formatWhen(row.generatedAt)}</td>
                    <td>{row.generatedByName || '—'}</td>
                    <td>
                      <Link className="link-button" to={`/itp/${row.valveRowId}`}>
                        Open ITP
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="dashboard-panel">
        <div className="dashboard-title-row">
          <h3>
            {companyScope.workflowKey === 'vsi' ? 'Shipping' : 'Warehouse RTS'} — ITP sign-off
          </h3>
          {!rtsUnsignedLoading ? (
            <span className="status-breakdown-note">
              {rtsUnsignedRows.length} job{rtsUnsignedRows.length === 1 ? '' : 's'}
            </span>
          ) : null}
        </div>
        <p className="status-breakdown-note">
          {companyScope.workflowKey === 'vsi'
            ? 'VSI jobs in Shipping whose ITP is missing, still a draft, or waiting for Quality Team Accept. Local demo starts empty until VSI jobs reach Shipping.'
            : 'Recent Warehouse RTS jobs whose ITP is missing, still a draft, or waiting for Quality Team Accept. Checklist progress alone does not count as signed off. Older RTS jobs without a close date are hidden unless you choose All dates. Check the box below to also include accepted ITPs in this date range.'}
        </p>
        <div className="quality-team-filters">
          <label>
            Show
            <select
              value={rtsUnsignedLookback}
              disabled={rtsUnsignedLoading}
              onChange={(e) => {
                const next = e.target.value as WarehouseRtsUnsignedLookback
                setRtsUnsignedLookback(next)
                void reloadRtsUnsigned({ lookback: next })
              }}
            >
              {WAREHOUSE_RTS_UNSIGNED_LOOKBACK_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label className="quality-team-inline-check">
            <input
              type="checkbox"
              checked={rtsIncludeAccepted}
              disabled={rtsUnsignedLoading}
              onChange={(e) => {
                const next = e.target.checked
                setRtsIncludeAccepted(next)
                void reloadRtsUnsigned({ includeAccepted: next })
              }}
            />
            Include accepted ITPs
          </label>
        </div>
        {rtsUnsignedLoading ? (
          <p className="placeholder-copy">Loading…</p>
        ) : rtsUnsignedRows.length === 0 ? (
          <p className="placeholder-copy">
            {rtsIncludeAccepted
              ? 'No Warehouse RTS jobs in this date range. Try a wider Show option, or choose All dates.'
              : 'No unsigned Warehouse RTS jobs in this date range. Try a wider Show option, choose All dates, or include accepted ITPs.'}
          </p>
        ) : (
          <div className="dashboard-table-wrap">
            <table className="dashboard-table">
              <thead>
                <tr>
                  <th>Valve</th>
                  <th>Customer</th>
                  <th>Cell</th>
                  <th>ITP status</th>
                  <th>Checklist</th>
                  <th>Date closed</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rtsUnsignedRows.map((row) => (
                  <tr key={`rts-unsigned-${row.valveRowId}`}>
                    <td>{row.valveId}</td>
                    <td>{row.customer ?? '—'}</td>
                    <td>{row.cell ?? '—'}</td>
                    <td>{row.qcStatusLabel}</td>
                    <td>
                      {row.hasItp
                        ? row.checklistTotal > 0
                          ? `${row.checklistDone}/${row.checklistTotal} (${row.checklistPct}%)`
                          : 'No scope'
                        : '—'}
                    </td>
                    <td>{row.dateClosed || '—'}</td>
                    <td>
                      <Link className="link-button" to={`/itp/${row.valveRowId}`}>
                        {row.hasItp ? 'Open ITP' : 'Start ITP'}
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="dashboard-panel">
        <h3>In-process — missing ITP</h3>
        <p className="status-breakdown-note">
          Active in-process valve cards that are not waiting and not on hold, and do not have an ITP
          created yet — including{' '}
          {companyScope.workflowKey === 'vsi' ? 'Shipping' : 'Warehouse RTS'} jobs still missing an
          ITP.
        </p>
        {missingItpLoading ? (
          <p className="placeholder-copy">Loading…</p>
        ) : missingItpRows.length === 0 ? (
          <p className="placeholder-copy">
            No in-process cards are missing an ITP. Completed, waiting, and on-hold jobs are
            excluded. Warehouse RTS jobs without an ITP still appear here.
          </p>
        ) : (
          <div className="dashboard-table-wrap">
            <table className="dashboard-table">
              <thead>
                <tr>
                  <th>Valve</th>
                  <th>Customer</th>
                  <th>Cell</th>
                  <th>Status</th>
                  <th>Job type</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {missingItpRows.map((row) => (
                  <tr key={`missing-itp-${row.valveRowId}`}>
                    <td>{row.valveId}</td>
                    <td>{row.customer ?? '—'}</td>
                    <td>{row.cell ?? '—'}</td>
                    <td>{row.status || '—'}</td>
                    <td>{row.jobType ?? '—'}</td>
                    <td>
                      <Link className="link-button" to={`/itp/${row.valveRowId}`}>
                        Start ITP
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="dashboard-panel">
        <h3>Active ITPs</h3>
        <div className="quality-team-filters">
          <label>
            Search
            <input
              type="search"
              value={search}
              placeholder="Valve, customer, cell…"
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          <label>
            QC status
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
            >
              <option value="all">All</option>
              <option value="pending_review">Pending review</option>
              <option value="accepted">Accepted</option>
              <option value="draft">Draft</option>
            </select>
          </label>
          <label>
            Cell
            <select value={cellFilter} onChange={(e) => setCellFilter(e.target.value)}>
              <option value="">All cells</option>
              {cellOptions.map((cell) => (
                <option key={cell} value={cell}>
                  {cell}
                </option>
              ))}
            </select>
          </label>
        </div>

        {loading ? (
          <p className="placeholder-copy">Loading…</p>
        ) : filteredRows.length === 0 ? (
          <p className="placeholder-copy">No active ITPs match these filters.</p>
        ) : (
          <div className="dashboard-table-wrap">
            <table className="dashboard-table">
              <thead>
                <tr>
                  <th>Valve</th>
                  <th>Customer</th>
                  <th>Cell</th>
                  <th>Job type</th>
                  <th>QC status</th>
                  <th>Items</th>
                  <th>Revisions</th>
                  <th>Generated</th>
                  <th>Generated by</th>
                  <th>Accepted</th>
                  <th>Accepted by</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {filteredRows.map((row) => (
                  <tr key={row.valveRowId}>
                    <td>{row.valveId}</td>
                    <td>{row.customer ?? '—'}</td>
                    <td>{row.cell ?? '—'}</td>
                    <td>{row.jobType ?? '—'}</td>
                    <td>{row.statusLabel}</td>
                    <td>{row.itemCount}</td>
                    <td>{row.revisionCount > 0 ? row.revisionCount : '—'}</td>
                    <td>{formatWhen(row.generatedAt)}</td>
                    <td>{row.generatedByName || '—'}</td>
                    <td>{formatWhen(row.acceptedAt)}</td>
                    <td>
                      {row.acceptedByName
                        ? `${row.acceptedByName}${row.acceptedByLevelLabel ? ` (${row.acceptedByLevelLabel})` : ''}`
                        : '—'}
                    </td>
                    <td>
                      <Link className="link-button" to={`/itp/${row.valveRowId}`}>
                        Open
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="dashboard-panel">
        <div className="dashboard-title-row">
          <h3>Quality Team roster{companyReportName ? ` · ${companyReportName}` : ''}</h3>
          <label className="quality-team-level-filter">
            Level
            <select
              value={levelFilter}
              onChange={(e) =>
                setLevelFilter(e.target.value === 'all' ? 'all' : (e.target.value as QualityTeamLevel))
              }
            >
              <option value="all">All levels</option>
              {QUALITY_TEAM_LEVEL_OPTIONS.filter((opt) => opt.value !== 'none').map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
        </div>
        {loading || employeesLoading ? (
          <p className="placeholder-copy">Loading…</p>
        ) : filteredMembers.length === 0 ? (
          <p className="placeholder-copy">
            No Quality Team members yet. Assign levels on the Employees page.
          </p>
        ) : (
          <div className="dashboard-table-wrap">
            <table className="dashboard-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Username</th>
                  <th>Initials</th>
                  <th>Level</th>
                  <th>Login</th>
                </tr>
              </thead>
              <tbody>
                {filteredMembers.map((member) => (
                  <tr key={member.id}>
                    <td>{member.full_name}</td>
                    <td>
                      <code>{member.username}</code>
                    </td>
                    <td>{member.initials}</td>
                    <td>{qualityTeamLevelLabel(member.quality_team_level)}</td>
                    <td>{member.auth_user_id ? 'Yes' : 'No account'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </section>
  )
}
