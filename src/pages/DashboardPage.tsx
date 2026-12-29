import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { DashboardNotesPanel } from '../components/DashboardNotesPanel'
import { ReceivedValvesDashboardPanel } from '../components/ReceivedValvesDashboardPanel'
import { ReworkDashboardPanel } from '../components/ReworkDashboardPanel'
import { DueDateCustomerPendingPanel } from '../components/DueDateCustomerPendingPanel'
import { WarehouseRtsDashboardPanel } from '../components/WarehouseRtsDashboardPanel'
import { NeededPartsDashboardPanel } from '../components/NeededPartsDashboardPanel'
import { useToast } from '../components/ToastNotification'
import { useAuth } from '../contexts/AuthContext'
import { isQualityTeamMember, loadCurrentUserQualityTeamLevel } from '../lib/qualityTeam'
import { loadWpqDashboardAlerts } from '../lib/welderQualifications'
import type { QualityTeamLevel } from '../types/employees'
import { useOrganization } from '../contexts/OrganizationContext'
import { useCompanyWorkflow } from '../hooks/useCompanyWorkflow'
import { companyLogoUrl } from '../lib/companyBranding'
import {
  filterGaugesForCompany,
  filterRowsByCompanyValveIdAsync,
  filterTestLogsForCompany,
  filterToolsForCompany,
  filterValvesForCompany,
  loadVsiValveIdStrings,
  resolveActiveCompanyKey,
} from '../lib/companyDataScope'
import {
  calcActiveJobsByCell,
  calcActiveStatusBreakdown,
  calcCompletedMetrics,
  calcCompletedMonthlyBars,
  calcDashboardKpis,
} from '../lib/dashboardMetrics'
import { fetchAllValves } from '../lib/fetchAllValves'
import { displayJobStatus } from '../lib/jobDisplayStatus'
import { localTodayDateString } from '../lib/managerDashboardMetrics'
import { fetchStatusReworkLog } from '../lib/statusReworkLog'
import {
  daysUntilGaugeCalibrationDue,
  formatGaugeCalibrationDueDate,
  isGaugeCalibrationDashboardAlert,
  isGaugeCalibrationOverdue,
  loadActiveTestGauges,
} from '../lib/testGaugeRegistry'
import {
  daysUntilToolExpiration,
  formatToolExpirationDate,
  isToolCalibrationDashboardAlert,
  isToolCalibrationOverdue,
  loadToolCalibrations,
} from '../lib/toolCalibrationRegistry'
import type { TestGauge } from '../types/testGauge'
import type { ToolCalibration } from '../types/toolCalibration'
import {
  filterPriorityIdsForValves,
  isEligiblePriorityValve,
  persistPriorityQueueOrder,
  syncPriorityQueueWithValves,
} from '../lib/priorityQueue'
import { blockSharedShopDeletes, SHARED_SHOP_DELETE_BLOCKED_MESSAGE } from '../lib/companyDataGuard'
import { canWriteShop, can, permissionDeniedReason } from '../lib/roles'
import { departmentIdForShopStatus } from '../lib/statusPriorityQueue'
import { openShopDepartmentsParam } from '../constants/priorityDepartments'
import {
  clearInventoryMonthlyReportAlert,
  currentInventoryMonthlyReportLabel,
  isInventoryMonthlyReportAlertVisible,
} from '../lib/inventoryMonthlyAlert'
import { supabase } from '../lib/supabase'
import type { Valve } from '../types'
import logo from '../assets/js-logo.png'

type RecentTestedRow = {
  valve_id: string
  customer: string | null
  cell: string | null
  status: string
  date_tested: string
  valveRowId: number | null
}

export function DashboardPage() {
  const navigate = useNavigate()
  const { role, user, username } = useAuth()
  const [qualityTeamLevel, setQualityTeamLevel] = useState<QualityTeamLevel>('none')
  const [wpqAlerts, setWpqAlerts] = useState<{ welder: string; wpq: string; expiresOn: string }[]>([])
  const showWpqAlert = role === 'admin' || role === 'manager' || isQualityTeamMember(qualityTeamLevel)
  const { activeOrganization, orgsEnabled, isLocalOrganizations } = useOrganization()
  const workflow = useCompanyWorkflow()
  const canWrite = canWriteShop(role)
  const canManageInventory = can(role, 'openAdminTools')
  const [valveRows, setValveRows] = useState<Valve[]>([])
  const valves = useMemo(
    () =>
      filterValvesForCompany(valveRows, {
        workflowKey: workflow.key,
        activeOrganization,
      }),
    [valveRows, workflow.key, activeOrganization],
  )
  const [recentTested, setRecentTested] = useState<RecentTestedRow[]>([])
  const [priorityQueueIds, setPriorityQueueIds] = useState<string[]>([])
  const [gaugeAlertItems, setGaugeAlertItems] = useState<TestGauge[]>([])
  const [toolAlertItems, setToolAlertItems] = useState<ToolCalibration[]>([])
  const [showInventoryMonthlyAlert, setShowInventoryMonthlyAlert] = useState(false)
  const [reworkTodayCount, setReworkTodayCount] = useState(0)
  const [loading, setLoading] = useState(true)
  const [lastRefreshed, setLastRefreshed] = useState<Date | null>(null)
  const [refreshTick, setRefreshTick] = useState(0)
  const [dragPriorityId, setDragPriorityId] = useState<string | null>(null)
  const [savingPriority, setSavingPriority] = useState(false)
  const [sidebarTab, setSidebarTab] = useState<'priority' | 'todo'>('priority')
  const [todoOpenCount, setTodoOpenCount] = useState(0)
  const { showToast } = useToast()

  useEffect(() => {
    void loadCurrentUserQualityTeamLevel({ userId: user?.id, username }).then(setQualityTeamLevel)
  }, [user?.id, username])
  const todayIso = useMemo(() => localTodayDateString(), [refreshTick])
  const handleTodoOpenCountChange = useCallback((count: number) => {
    setTodoOpenCount(count)
  }, [])

  useEffect(() => {
    if (!canManageInventory) {
      setShowInventoryMonthlyAlert(false)
      return
    }
    setShowInventoryMonthlyAlert(isInventoryMonthlyReportAlertVisible())
  }, [canManageInventory])

  const clearInventoryAlert = () => {
    if (!canWrite) {
      showToast(permissionDeniedReason('shopWrite'))
      return
    }
    clearInventoryMonthlyReportAlert()
    setShowInventoryMonthlyAlert(false)
    showToast('Monthly inventory reminder cleared for this month')
  }

  const fetchData = useCallback(async (options?: { background?: boolean }) => {
    // The automatic refresh keeps the page as it is instead of flashing "Loading".
    if (!options?.background) setLoading(true)
    const { data: valvesData, error: valvesError } = await fetchAllValves()

    if (valvesError) {
      showToast(`Could not load valves: ${valvesError.message}`)
    } else if (valvesData) {
      setValveRows(valvesData)

      const companyScope = {
        workflowKey: workflow.key,
        activeOrganization,
      }
      const scopedValves = filterValvesForCompany(valvesData, companyScope)
      const byValveId = new Map<string, Valve>()
      for (const valve of scopedValves) {
        const key = String(valve.valve_id ?? '')
          .trim()
          .toUpperCase()
        if (key && !byValveId.has(key)) byValveId.set(key, valve)
      }

      let testLogRows: { tested_on: string; valve_id: string; pass_fail: string | null }[] = []
      let testLogError: { message: string } | null = null
      const companyKey = resolveActiveCompanyKey(workflow.key, activeOrganization)

      if (companyKey === 'vsi') {
        const vsiIds = await loadVsiValveIdStrings(activeOrganization)
        const originalIds: string[] = []
        for (const valve of scopedValves) {
          const raw = String(valve.valve_id ?? '').trim()
          if (raw) originalIds.push(raw)
          const key = raw.toUpperCase()
          if (key) vsiIds.add(key)
        }
        if (originalIds.length) {
          const { data, error } = await supabase
            .from('test_logs')
            .select('tested_on,valve_id,pass_fail')
            .in('valve_id', originalIds.slice(0, 200))
            .order('tested_on', { ascending: false })
            .limit(40)
          testLogError = error
          if (!error) {
            testLogRows = (data ?? []) as {
              tested_on: string
              valve_id: string
              pass_fail: string | null
            }[]
          }
        }
        if (!testLogError && testLogRows.length < 5 && vsiIds.size) {
          const pageSize = 100
          for (let page = 0; page < 12 && testLogRows.length < 40; page += 1) {
            const from = page * pageSize
            const { data, error } = await supabase
              .from('test_logs')
              .select('tested_on,valve_id,pass_fail')
              .order('tested_on', { ascending: false })
              .range(from, from + pageSize - 1)
            if (error) {
              testLogError = error
              break
            }
            const batch = (data ?? []) as { tested_on: string; valve_id: string; pass_fail: string | null }[]
            if (!batch.length) break
            testLogRows.push(
              ...batch.filter((entry) =>
                vsiIds.has(
                  String(entry.valve_id ?? '')
                    .trim()
                    .toUpperCase(),
                ),
              ),
            )
            if (batch.length < pageSize) break
          }
        }
      } else {
        const { data, error } = await supabase
          .from('test_logs')
          .select('tested_on,valve_id,pass_fail')
          .order('tested_on', { ascending: false })
          .limit(80)
        testLogError = error
        if (!error) {
          testLogRows = await filterTestLogsForCompany(
            (data ?? []) as { tested_on: string; valve_id: string; pass_fail: string | null }[],
            companyScope,
          )
        }
      }

      if (testLogError) {
        showToast(`Could not load recent test log: ${testLogError.message}`)
        setRecentTested([])
      } else {
        const rows: RecentTestedRow[] = []
        for (const entry of testLogRows) {
          if (!String(entry.pass_fail ?? '').toUpperCase().includes('PASS')) continue
          const key = String(entry.valve_id ?? '')
            .trim()
            .toUpperCase()
          const valve = byValveId.get(key)
          rows.push({
            valve_id: entry.valve_id,
            customer: valve?.customer ?? null,
            cell: valve?.cell ?? null,
            status: displayJobStatus(valve),
            date_tested: entry.tested_on,
            valveRowId: valve?.id ?? null,
          })
          if (rows.length >= 5) break
        }
        setRecentTested(rows)
      }

      // Full shop dataset for eligibility; UI state stays company-scoped so VSI
      // never holds JS ids in previousOrder for a rewrite/delete.
      const eligiblePriority = await syncPriorityQueueWithValves(valvesData, {
        pruneMissing: !isLocalOrganizations,
      })
      const scopedForPriority = filterValvesForCompany(valvesData, {
        workflowKey: workflow.key,
        activeOrganization,
      })
      setPriorityQueueIds(filterPriorityIdsForValves(eligiblePriority, scopedForPriority))
    }

    try {
      // All active gauges for this company (not only Pressure/Load Cell presets), from 14 days out.
      const gauges = filterGaugesForCompany(await loadActiveTestGauges(), {
        workflowKey: workflow.key,
        activeOrganization,
      })
      const alertItems = gauges
        .filter((gauge) => isGaugeCalibrationDashboardAlert(gauge))
        .sort((a, b) => {
          const aDays = daysUntilGaugeCalibrationDue(a) ?? Number.POSITIVE_INFINITY
          const bDays = daysUntilGaugeCalibrationDue(b) ?? Number.POSITIVE_INFINITY
          return aDays - bDays
        })
      setGaugeAlertItems(alertItems)
    } catch (error) {
      setGaugeAlertItems([])
      showToast(
        error instanceof Error
          ? `Could not load gauge calibration alerts: ${error.message}`
          : 'Could not load gauge calibration alerts',
      )
    }

    try {
      // Active tool-log items; same 14-day / overdue window as gauges.
      const tools = filterToolsForCompany(await loadToolCalibrations(false), {
        workflowKey: workflow.key,
        activeOrganization,
      })
      const toolAlerts = tools
        .filter((tool) => tool.active && isToolCalibrationDashboardAlert(tool))
        .sort((a, b) => {
          const aDays = daysUntilToolExpiration(a) ?? Number.POSITIVE_INFINITY
          const bDays = daysUntilToolExpiration(b) ?? Number.POSITIVE_INFINITY
          return aDays - bDays
        })
      setToolAlertItems(toolAlerts)
    } catch (error) {
      setToolAlertItems([])
      showToast(
        error instanceof Error
          ? `Could not load tool calibration alerts: ${error.message}`
          : 'Could not load tool calibration alerts',
      )
    }

    if (showWpqAlert) {
      const alerts = await loadWpqDashboardAlerts()
      setWpqAlerts(alerts.error ? [] : alerts.dueSoon)
    } else {
      setWpqAlerts([])
    }

    const today = localTodayDateString()
    const { data: reworkToday } = await fetchStatusReworkLog(today, today)
    setReworkTodayCount(
      (
        await filterRowsByCompanyValveIdAsync(reworkToday, {
          workflowKey: workflow.key,
          activeOrganization,
          valves: valvesData ?? [],
        })
      ).length,
    )

    setLastRefreshed(new Date())
    setLoading(false)
  }, [showToast, workflow.key, activeOrganization, isLocalOrganizations, showWpqAlert])

  useEffect(() => {
    void fetchData()
  }, [fetchData])

  useEffect(() => {
    const interval = window.setInterval(() => {
      if (!document.hidden) void fetchData({ background: true })
    }, 60000)
    return () => window.clearInterval(interval)
  }, [fetchData])

  useEffect(() => {
    const interval = window.setInterval(() => {
      setRefreshTick((n) => n + 1)
    }, 10000)
    return () => window.clearInterval(interval)
  }, [])

  const refreshHint = useMemo(() => {
    if (!lastRefreshed) return 'Loading...'
    const secondsAgo = Math.max(0, Math.floor((Date.now() - lastRefreshed.getTime()) / 1000))
    return `Last updated ${secondsAgo} second${secondsAgo === 1 ? '' : 's'} ago`
  }, [lastRefreshed, refreshTick])

  const overdueGauges = useMemo(
    () => gaugeAlertItems.filter((gauge) => isGaugeCalibrationOverdue(gauge)),
    [gaugeAlertItems],
  )
  const dueSoonGauges = useMemo(
    () => gaugeAlertItems.filter((gauge) => !isGaugeCalibrationOverdue(gauge)),
    [gaugeAlertItems],
  )
  const overdueTools = useMemo(
    () => toolAlertItems.filter((tool) => isToolCalibrationOverdue(tool)),
    [toolAlertItems],
  )
  const dueSoonTools = useMemo(
    () => toolAlertItems.filter((tool) => !isToolCalibrationOverdue(tool)),
    [toolAlertItems],
  )
  const hasCalibrationAlerts = gaugeAlertItems.length > 0 || toolAlertItems.length > 0
  const hasOverdueCalibrations = overdueGauges.length > 0 || overdueTools.length > 0

  const formatGaugeAlertEntry = (gauge: TestGauge) => {
    const due = formatGaugeCalibrationDueDate(gauge) ?? gauge.next_calibration_date ?? '—'
    const days = daysUntilGaugeCalibrationDue(gauge)
    if (days === null) return `${gauge.gauge_number} (${due})`
    if (days < 0) return `${gauge.gauge_number} (expired ${due})`
    if (days === 0) return `${gauge.gauge_number} (due today)`
    return `${gauge.gauge_number} (due in ${days} day${days === 1 ? '' : 's'} · ${due})`
  }

  const formatToolAlertEntry = (tool: ToolCalibration) => {
    const label = (tool.js_id || tool.serial_number || tool.tool_type || `Tool #${tool.id}`).trim()
    const due = formatToolExpirationDate(tool) ?? tool.expiration_date ?? '—'
    const days = daysUntilToolExpiration(tool)
    if (days === null) return `${label} (${due})`
    if (days < 0) return `${label} (expired ${due})`
    if (days === 0) return `${label} (due today)`
    return `${label} (due in ${days} day${days === 1 ? '' : 's'} · ${due})`
  }

  const metrics = useMemo(() => calcDashboardKpis(valves), [valves])

  const cellRows = useMemo(
    () =>
      calcActiveJobsByCell(valves, 20, {
        ensureCells: workflow.workCells,
        zeroOnlyEnsure: workflow.key === 'vsi',
      }),
    [valves, workflow.key, workflow.workCells],
  )

  const topCell = Math.max(1, ...cellRows.map((row) => row.count), 1)

  const completedMetrics = useMemo(() => calcCompletedMetrics(valves), [valves])

  const completedMonthly = useMemo(() => calcCompletedMonthlyBars(valves), [valves])

  const statusBreakdown = useMemo(
    () => calcActiveStatusBreakdown(valves, workflow.statusOrder),
    [valves, workflow.statusOrder],
  )

  const priorityRows = useMemo(() => {
    const byValveId = new Map(valves.map((v) => [v.valve_id, v]))
    return priorityQueueIds
      .map((valveId) => byValveId.get(valveId))
      .filter((row): row is Valve => isEligiblePriorityValve(row))
      .slice(0, 8)
  }, [priorityQueueIds, valves])

  const visibleRecentTested = useMemo(() => {
    const ids = new Set(valves.map((v) => v.id))
    const matched = recentTested.filter((row) => row.valveRowId != null && ids.has(row.valveRowId))
    return (matched.length ? matched : recentTested).slice(0, 5)
  }, [recentTested, valves])

  const persistPriorityOrder = async (nextOrder: string[]) => {
    if (!canWrite) {
      showToast(permissionDeniedReason('shopWrite'))
      return
    }
    if (blockSharedShopDeletes()) {
      showToast(SHARED_SHOP_DELETE_BLOCKED_MESSAGE)
      return
    }
    const unique = Array.from(new Set(nextOrder))
    const previous = priorityQueueIds
    setPriorityQueueIds(unique)
    setSavingPriority(true)

    const { error } = await persistPriorityQueueOrder(previous, unique)
    if (error) {
      setPriorityQueueIds(previous)
      setSavingPriority(false)
      showToast(error)
      return
    }

    setSavingPriority(false)
    showToast('Priority order updated')
  }

  const movePriority = async (valveId: string, direction: -1 | 1) => {
    const index = priorityQueueIds.indexOf(valveId)
    const targetIndex = index + direction
    if (index < 0 || targetIndex < 0 || targetIndex >= priorityQueueIds.length) return

    const next = [...priorityQueueIds]
    const [item] = next.splice(index, 1)
    next.splice(targetIndex, 0, item)
    await persistPriorityOrder(next)
  }

  const movePriorityBefore = async (draggedId: string, targetId: string) => {
    if (draggedId === targetId) return
    const next = priorityQueueIds.filter((id) => id !== draggedId)
    const targetIndex = next.indexOf(targetId)
    if (targetIndex < 0) return
    next.splice(targetIndex, 0, draggedId)
    await persistPriorityOrder(next)
  }

  return (
    <section className="dashboard-page">
      <div className="dashboard-title-row">
        <img
          src={(orgsEnabled && companyLogoUrl(activeOrganization)) || logo}
          alt={`${activeOrganization?.name ?? 'JS Valve'} logo`}
          className={`dashboard-logo${workflow.key === 'vsi' ? ' dashboard-logo--vsi' : ''}`}
        />
        <h2 className="dashboard-title">Dashboard</h2>
        <div className="dashboard-refresh-row">
          <span className="dashboard-refresh-hint">{refreshHint}</span>
          <button type="button" className="dashboard-refresh-button" onClick={() => void fetchData()} disabled={loading}>
            ↻ Refresh
          </button>
        </div>
      </div>

      {orgsEnabled && activeOrganization ? (
        <p className="admin-employees-orgs-note" style={{ marginTop: 0 }}>
          Viewing <strong>{activeOrganization.name}</strong>
          {workflow.key === 'vsi'
            ? ` — departments ${workflow.workCells.join(', ')}; shop jobs are separate from JS Valve${
                isLocalOrganizations ? ' (local demo starts empty until you create VSI jobs)' : ''
              }.`
            : ' — JS Valve shop statuses and finish cells.'}
        </p>
      ) : null}

      {!loading && hasCalibrationAlerts ? (
        <div
          className={`dashboard-gauge-cal-alert${hasOverdueCalibrations ? '' : ' dashboard-gauge-cal-alert--warning'}`}
          role="alert"
        >
          <div className="dashboard-gauge-cal-alert-title">Calibration alert</div>
          {overdueGauges.length > 0 ? (
            <p>
              {overdueGauges.length === 1 ? (
                <>
                  <strong>1 gauge</strong> is out of calibration:{' '}
                  <strong>{overdueGauges[0].gauge_number}</strong> (due{' '}
                  {formatGaugeCalibrationDueDate(overdueGauges[0]) ?? overdueGauges[0].next_calibration_date}). Do not
                  use until recalibrated.
                </>
              ) : (
                <>
                  <strong>{overdueGauges.length} gauges</strong> are out of calibration:{' '}
                  {overdueGauges.map(formatGaugeAlertEntry).join(', ')}. Do not use until recalibrated.
                </>
              )}
            </p>
          ) : null}
          {overdueTools.length > 0 ? (
            <p>
              {overdueTools.length === 1 ? (
                <>
                  <strong>1 tool</strong> is out of calibration: {formatToolAlertEntry(overdueTools[0])}. Do not use
                  until recalibrated.
                </>
              ) : (
                <>
                  <strong>{overdueTools.length} tools</strong> are out of calibration:{' '}
                  {overdueTools.map(formatToolAlertEntry).join(', ')}. Do not use until recalibrated.
                </>
              )}
            </p>
          ) : null}
          {dueSoonGauges.length > 0 ? (
            <p>
              {dueSoonGauges.length === 1 ? (
                <>
                  <strong>1 gauge</strong> is due within 14 days: {formatGaugeAlertEntry(dueSoonGauges[0])}.
                </>
              ) : (
                <>
                  <strong>{dueSoonGauges.length} gauges</strong> are due within 14 days:{' '}
                  {dueSoonGauges.map(formatGaugeAlertEntry).join(', ')}.
                </>
              )}
            </p>
          ) : null}
          {dueSoonTools.length > 0 ? (
            <p>
              {dueSoonTools.length === 1 ? (
                <>
                  <strong>1 tool</strong> is due within 14 days: {formatToolAlertEntry(dueSoonTools[0])}.
                </>
              ) : (
                <>
                  <strong>{dueSoonTools.length} tools</strong> are due within 14 days:{' '}
                  {dueSoonTools.map(formatToolAlertEntry).join(', ')}.
                </>
              )}
            </p>
          ) : null}
          <p className="dashboard-gauge-cal-alert-note">
            This alert stays on the dashboard until each listed item is updated in Quality Team → MTE Calibrations.
          </p>
          <Link className="dashboard-gauge-cal-alert-link" to="/quality-team/mte-calibrations">
            Open MTE Calibrations
          </Link>
        </div>
      ) : null}

      {!loading && showWpqAlert && wpqAlerts.length > 0 ? (
        <div className="dashboard-gauge-cal-alert dashboard-gauge-cal-alert--warning" role="alert">
          <div className="dashboard-gauge-cal-alert-title">Welder qualification alert</div>
          <p>
            {wpqAlerts.length === 1 ? (
              <>
                <strong>1 WPQ</strong> lapses within 30 days or has already lapsed: {wpqAlerts[0].welder}, {wpqAlerts[0].wpq}{' '}
                (expires {wpqAlerts[0].expiresOn}).
              </>
            ) : (
              <>
                <strong>{wpqAlerts.length} WPQs</strong> lapse within 30 days or have already lapsed:{' '}
                {wpqAlerts.map((row) => `${row.welder} ${row.wpq} (${row.expiresOn})`).join(', ')}.
              </>
            )}
          </p>
          <Link className="dashboard-gauge-cal-alert-link" to="/resources?module=weld&weldTab=wpq">
            Open Welder Qualifications
          </Link>
        </div>
      ) : null}

      {!loading && showInventoryMonthlyAlert ? (
        <div className="dashboard-inventory-report-alert" role="status">
          <div className="dashboard-inventory-report-alert-title">
            Monthly customer inventory reports — {currentInventoryMonthlyReportLabel()}
          </div>
          <p>
            It&apos;s time to generate and send customer inventory reports to the salesmen in Messages. Open Customer
            Inventory, review each customer, then use <strong>Send monthly reports</strong> (or send one customer at a
            time).
          </p>
          <div className="dashboard-inventory-report-alert-foot">
            <Link className="dashboard-inventory-report-alert-link" to="/admin/inventory">
              Open Customer Inventory
            </Link>
            <label className="dashboard-inventory-report-clear">
              <input
                type="checkbox"
                checked={false}
                disabled={!canWrite}
                onChange={(e) => {
                  if (e.target.checked) clearInventoryAlert()
                }}
              />
              <span>Reports sent — clear this reminder</span>
            </label>
          </div>
        </div>
      ) : null}

      {loading ? <div className="loading">Loading dashboard...</div> : null}

      <div className="dashboard-main-grid">
        <div className="dashboard-left">
          <div className="dashboard-kpis">
            <Link className="kpi-card kpi-link" to="/job-board?view=list&scope=in-process">
              <div className="kpi-number blue">{metrics.inProcess}</div>
              <div className="kpi-label">In process</div>
            </Link>
            <Link className="kpi-card kpi-link" to="/job-board?view=list&scope=on-hold">
              <div className="kpi-number amber">{metrics.onHold}</div>
              <div className="kpi-label">On hold</div>
            </Link>
            <Link className="kpi-card kpi-link" to="/job-board?view=list&scope=waiting-on-arrival">
              <div className="kpi-number green">{metrics.waitingOnArrival}</div>
              <div className="kpi-label">Waiting on arrival</div>
            </Link>
            <Link className="kpi-card kpi-link" to="/job-board?view=list&scope=on-order">
              <div className="kpi-number red">{metrics.onOrder}</div>
              <div className="kpi-label">On order</div>
            </Link>
            <Link
              className="kpi-card kpi-link"
              to={{
                pathname: '/reports',
                search: `reworkStart=${encodeURIComponent(todayIso)}&reworkEnd=${encodeURIComponent(todayIso)}`,
                hash: 'rework',
              }}
              title="Open rework / backward moves report for today"
            >
              <div className="kpi-number slate">{reworkTodayCount}</div>
              <div className="kpi-label">Rework today</div>
            </Link>
          </div>

          <section className="dashboard-panel">
            <h3>Active jobs by {workflow.workCellLabel.toLowerCase()}</h3>
            <div className="cell-bars">
              {cellRows.map((row) => (
                <Link
                  key={row.cell}
                  className="cell-row"
                  to={
                    workflow.key === 'vsi'
                      ? `/status-priorities?cell=${encodeURIComponent(row.cell)}`
                      : `/status-priorities?departments=${encodeURIComponent(openShopDepartmentsParam())}&cell=${encodeURIComponent(row.cell)}`
                  }
                  title={`Daily priorities for ${workflow.workCellLabel.toLowerCase()} ${row.cell}`}
                >
                  <div className="cell-name">{row.cell}</div>
                  <div className="cell-bar-track">
                    <div
                      className="cell-bar-fill"
                      style={{ width: `${row.count === 0 ? 0 : Math.max(5, (row.count / topCell) * 100)}%` }}
                    />
                  </div>
                  <div className="cell-count">{row.count}</div>
                </Link>
              ))}
            </div>
            <div className="status-breakdown-note">
              Click a {workflow.workCellLabel.toLowerCase()} to set and print its daily priorities.
            </div>
          </section>

          <ReworkDashboardPanel />

          <DueDateCustomerPendingPanel />

          <NeededPartsDashboardPanel />

          <WarehouseRtsDashboardPanel />

          <section className="dashboard-panel">
            <h3>Recent tested valves (last 5)</h3>
            <div className="dashboard-table-wrap">
              <table className="dashboard-table">
                <thead>
                  <tr>
                    <th>Valve ID</th>
                    <th>Customer</th>
                    <th>Cell</th>
                    <th>Status</th>
                    <th>Date tested</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleRecentTested.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="table-empty-cell">
                        No recent tested valves for {activeOrganization?.name ?? 'this company'}.
                      </td>
                    </tr>
                  ) : null}
                  {visibleRecentTested.map((row) => (
                    <tr
                      key={`${row.valve_id}-${row.date_tested}`}
                      className="dashboard-table-row-open"
                      role="button"
                      tabIndex={0}
                      onClick={() => {
                        if (row.valveRowId) navigate(`/job-board?open=${row.valveRowId}`)
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          if (row.valveRowId) navigate(`/job-board?open=${row.valveRowId}`)
                        }
                      }}
                    >
                      <td>{row.valve_id}</td>
                      <td>{row.customer ?? '-'}</td>
                      <td>{row.cell ?? '-'}</td>
                      <td>{row.status}</td>
                      <td>{row.date_tested ?? '-'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <ReceivedValvesDashboardPanel />

          <section className="dashboard-panel">
            <h3>Breakdown by status (active jobs)</h3>
            <div className="status-breakdown-grid">
              {statusBreakdown.rows.map((item) => {
                const ratio = item.count / statusBreakdown.maxCount
                const toneClass =
                  ratio >= 0.66
                    ? 'status-breakdown-chip-high'
                    : ratio >= 0.33
                      ? 'status-breakdown-chip-medium'
                      : 'status-breakdown-chip-low'
                return (
                  <Link
                    key={item.status}
                    className={`status-breakdown-chip ${toneClass}${item.count === 0 ? ' status-breakdown-chip-empty' : ''}`}
                    to={(() => {
                      if (workflow.key === 'vsi') {
                        return `/status-priorities?kind=status&key=${encodeURIComponent(item.status)}`
                      }
                      const dept = departmentIdForShopStatus(item.status)
                      return dept
                        ? `/status-priorities?department=${dept}`
                        : `/status-priorities?kind=status&key=${encodeURIComponent(item.status)}`
                    })()}
                  >
                    <span>{item.label}</span>
                    <strong>{item.count}</strong>
                    <span className="status-breakdown-meter" aria-hidden>
                      <span style={{ width: `${Math.max(6, ratio * 100)}%` }} />
                    </span>
                  </Link>
                )
              })}
            </div>
            <p className="status-breakdown-note">
              All shop statuses are listed (zeros included) — click a status to set and print its daily priorities.
            </p>
          </section>

          <section className="dashboard-panel">
            <h3>Completed</h3>
            <div className="completed-metrics">
              <Link className="kpi-card kpi-link" to="/job-board?view=list&scope=closed">
                <div className="kpi-number green">{completedMetrics.monthCount}</div>
                <div className="kpi-label">Completed this month</div>
              </Link>
              <Link className="kpi-card kpi-link" to="/job-board?view=list&scope=closed">
                <div className="kpi-number blue">{completedMetrics.yearCount}</div>
                <div className="kpi-label">Completed this year</div>
              </Link>
              <Link className="kpi-card kpi-link" to="/job-board?view=list&scope=closed">
                <div className="kpi-number slate">{completedMetrics.lastYearSamePeriodCount}</div>
                <div className="kpi-label">Same period last year</div>
                <div className="kpi-sublabel">{completedMetrics.samePeriodLabel}</div>
              </Link>
              <Link className="kpi-card kpi-link" to="/job-board?view=list&scope=closed">
                <div className="kpi-number amber">{completedMetrics.lastYearCount}</div>
                <div className="kpi-label">Completed last year</div>
              </Link>
            </div>
            <div
              className="completed-monthly-chart"
              role="region"
              aria-label="Completed jobs by month for the last twelve months compared to the same month last year"
            >
              <div className="completed-monthly-legend" aria-hidden="true">
                <span className="completed-monthly-legend-item">
                  <span className="completed-monthly-legend-swatch completed-monthly-legend-swatch--current" />
                  This year
                </span>
                <span className="completed-monthly-legend-item">
                  <span className="completed-monthly-legend-swatch completed-monthly-legend-swatch--prior" />
                  Same month last year
                </span>
              </div>
              <div className="completed-monthly-chart-scroll">
                <div className="completed-monthly-bars">
                  {completedMonthly.bars.map((bar) => {
                    const currentHeight =
                      bar.count > 0 ? Math.max(8, (bar.count / completedMonthly.maxCount) * 100) : 0
                    const priorHeight =
                      bar.priorYearCount > 0
                        ? Math.max(8, (bar.priorYearCount / completedMonthly.maxCount) * 100)
                        : 0
                    return (
                      <div
                        key={bar.key}
                        className={`completed-monthly-bar-col${bar.isCurrentMonth ? ' current' : ''}`}
                      >
                        <div className="completed-monthly-bar-tracks">
                          <div className="completed-monthly-bar-track" title={`${bar.label}: ${bar.count}`}>
                            <div
                              className="completed-monthly-bar-fill completed-monthly-bar-fill--current"
                              style={{ height: `${currentHeight}%` }}
                            >
                              {currentHeight >= 22 ? <span>{bar.count}</span> : null}
                            </div>
                          </div>
                          <div
                            className="completed-monthly-bar-track"
                            title={`${bar.priorYearLabel}: ${bar.priorYearCount}`}
                          >
                            <div
                              className="completed-monthly-bar-fill completed-monthly-bar-fill--prior"
                              style={{ height: `${priorHeight}%` }}
                            >
                              {priorHeight >= 22 ? <span>{bar.priorYearCount}</span> : null}
                            </div>
                          </div>
                        </div>
                        <div className="completed-monthly-bar-label">{bar.label}</div>
                      </div>
                    )
                  })}
                </div>
              </div>
              <div className="completed-monthly-table-wrap">
                <table className="completed-monthly-table">
                  <thead>
                    <tr>
                      <th scope="col">Month</th>
                      <th scope="col">This year</th>
                      <th scope="col">Last year</th>
                      <th scope="col">Change</th>
                    </tr>
                  </thead>
                  <tbody>
                    {completedMonthly.bars.map((bar) => (
                      <tr key={`${bar.key}-row`} className={bar.isCurrentMonth ? 'current' : undefined}>
                        <th scope="row">{bar.label}</th>
                        <td>{bar.count}</td>
                        <td>{bar.priorYearCount}</td>
                        <td
                          className={
                            bar.delta > 0
                              ? 'completed-monthly-delta completed-monthly-delta--up'
                              : bar.delta < 0
                                ? 'completed-monthly-delta completed-monthly-delta--down'
                                : 'completed-monthly-delta'
                          }
                        >
                          {bar.delta > 0 ? `+${bar.delta}` : bar.delta}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
            <p className="status-breakdown-note">
              By finish date (earlier of test or close) — completed jobs with shop status Completed only. Last 12
              months vs same month last year.
              {completedMetrics.missingCloseDateCount > 0
                ? ` ${completedMetrics.missingCloseDateCount.toLocaleString()} completed jobs have no test/close date and are not included.`
                : ''}
            </p>
          </section>
        </div>

        <aside className="dashboard-sidebar">
          <div className="dashboard-sidebar-tabs" role="tablist" aria-label="Dashboard lists">
            <button
              type="button"
              role="tab"
              id="dashboard-tab-priority"
              className={`dashboard-sidebar-tab${sidebarTab === 'priority' ? ' is-active' : ''}`}
              aria-selected={sidebarTab === 'priority'}
              aria-controls="dashboard-panel-priority"
              onClick={() => setSidebarTab('priority')}
            >
              Priority list
              <span className="dashboard-sidebar-tab-count">{priorityRows.length}</span>
            </button>
            <button
              type="button"
              role="tab"
              id="dashboard-tab-todo"
              className={`dashboard-sidebar-tab${sidebarTab === 'todo' ? ' is-active' : ''}`}
              aria-selected={sidebarTab === 'todo'}
              aria-controls="dashboard-panel-todo"
              onClick={() => setSidebarTab('todo')}
            >
              To-do list
              <span className="dashboard-sidebar-tab-count">{todoOpenCount}</span>
            </button>
          </div>

          <div
            id="dashboard-panel-priority"
            role="tabpanel"
            aria-labelledby="dashboard-tab-priority"
            hidden={sidebarTab !== 'priority'}
          >
            <section className="dashboard-panel priority-panel">
              <h3>Today's priority list</h3>
              <div className="priority-list">
                {priorityRows.length ? (
                  priorityRows.map((row, index) => (
                    <article
                      key={row.id}
                      className={`priority-row ${dragPriorityId === row.valve_id ? 'dragging' : ''}`}
                      draggable={canWrite}
                      onDragStart={() => {
                        if (!canWrite) return
                        setDragPriorityId(row.valve_id)
                      }}
                      onDragEnd={() => setDragPriorityId(null)}
                      onDragOver={(event) => {
                        if (!canWrite) return
                        event.preventDefault()
                      }}
                      onDrop={async (event) => {
                        if (!canWrite) return
                        event.preventDefault()
                        const draggedId = dragPriorityId
                        setDragPriorityId(null)
                        if (!draggedId || savingPriority) return
                        await movePriorityBefore(draggedId, row.valve_id)
                      }}
                      onClick={(e) => {
                        if ((e.target as HTMLElement).closest('.priority-move-buttons')) return
                        navigate(`/job-board?open=${row.id}`)
                      }}
                      onKeyDown={(e) => {
                        if (e.key !== 'Enter' && e.key !== ' ') return
                        if ((e.target as HTMLElement).closest('.priority-move-buttons')) return
                        e.preventDefault()
                        navigate(`/job-board?open=${row.id}`)
                      }}
                      tabIndex={0}
                      aria-label={`Open work card for ${row.valve_id}`}
                    >
                      <div className="priority-rank">{index + 1}</div>
                      <div className="priority-main">
                        <div className="priority-id">{row.valve_id}</div>
                        <div className="priority-meta">
                          {row.customer ?? 'Unknown customer'} · {row.cell ?? 'No cell'}
                        </div>
                      </div>
                      <span className="priority-status">{displayJobStatus(row)}</span>
                      <div className="priority-move-buttons">
                        <button
                          type="button"
                          className="priority-arrow"
                          onClick={(e) => {
                            e.stopPropagation()
                            void movePriority(row.valve_id, -1)
                          }}
                          disabled={!canWrite || index === 0 || savingPriority}
                        >
                          ▲
                        </button>
                        <button
                          type="button"
                          className="priority-arrow"
                          onClick={(e) => {
                            e.stopPropagation()
                            void movePriority(row.valve_id, 1)
                          }}
                          disabled={!canWrite || index === priorityRows.length - 1 || savingPriority}
                        >
                          ▼
                        </button>
                      </div>
                    </article>
                  ))
                ) : (
                  <div className="priority-empty">
                    {workflow.key === 'vsi'
                      ? 'No VSI priority valves yet. Add jobs from the Status board while VSI is selected.'
                      : 'No priority valves yet. Open the Status board and star jobs to build today’s list.'}
                  </div>
                )}
              </div>
              <Link className="dashboard-link-button" to="/job-board">
                Manage priorities on Job Board
              </Link>
            </section>
          </div>

          <div
            id="dashboard-panel-todo"
            role="tabpanel"
            aria-labelledby="dashboard-tab-todo"
            aria-hidden={sidebarTab !== 'todo'}
          >
            <DashboardNotesPanel
              readOnly={!canWrite}
              inlineHidden={sidebarTab !== 'todo'}
              onOpenCountChange={handleTodoOpenCountChange}
            />
          </div>
        </aside>
      </div>
      <div className="dashboard-actions">
        <Link className="dashboard-link-button" to="/job-board">
          Open Job Board
        </Link>
      </div>
    </section>
  )
}
