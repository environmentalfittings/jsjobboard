import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { CopyJobModal } from '../components/CopyJobModal'
import { DueDateChangeModal } from '../components/DueDateChangeModal'
import { JobTestBadges, valveHasTestBadge } from '../components/JobTestBadges'
import { ReworkReasonModal } from '../components/ReworkReasonModal'
import { StatusBadge } from '../components/StatusBadge'
import { FinishCellBadge } from '../components/FinishCellBadge'
import { TechnicianAvatars } from '../components/TechnicianAvatars'
import { JobCardItpStatusBar } from '../components/JobCardItpStatusBar'
import { PcmsFormModal } from '../components/PcmsFormModal'
import { StatusChangeModal, type JobCardTab } from '../components/StatusChangeModal'
import { valveSupportsPcms } from '../lib/pcmsForm'
import { useToast } from '../components/ToastNotification'
import { isValveRelatedJobType, normalizeJobType } from '../constants/jobTypes'
import { LOOKUP_CATEGORY_DEFS, type LookupCategory } from '../constants/lookupCategories'
import { ColumnFilterCombobox } from '../components/ColumnFilterCombobox'
import { ColumnFilterStatusChecklist } from '../components/ColumnFilterStatusChecklist'
import { WorkOrderFilterBar } from '../components/WorkOrderFilterBar'
import { useOrganization } from '../contexts/OrganizationContext'
import { useCompanyWorkflow } from '../hooks/useCompanyWorkflow'
import { filterValvesForCompany } from '../lib/companyDataScope'
import { parseAssignedTechnicianIds } from '../lib/valveTechnicianIds'
import { fetchAllValves } from '../lib/fetchAllValves'
import { displayJobStatus, isActiveOrderType, isActiveShopWork, isClosedWorkOrder } from '../lib/jobDisplayStatus'
import {
  countsAgainstOnTimeDelivery,
  isOnHoldForMetrics,
  OTD_PAUSE_STATUS_LABEL,
  requiresDueDateUpdateWhenLeavingOtdPause,
} from '../lib/onTimeDelivery'
import { loadItpCardSummaries, type ItpCardSummary } from '../lib/itpCardSummaries'
import {
  formatOutsourcedExpectedLabel,
  loadOutsourcedCardSummaries,
  type OutsourcedCardSummary,
} from '../lib/valveOutsourcedItems'
import { valveStatusPatch } from '../lib/valveStatusPatch'
import {
  compareValvesBySort,
  valveMatchesCustomerSearch,
  valveMatchesDescriptionSearch,
  valveMatchesWorkOrderFilter,
  type ValveListSort,
} from '../lib/valveWorkOrderSearch'
import {
  compareValvesByListColumn,
  emptyColumnFilters,
  LIST_FILTER_COLUMNS,
  valveMatchesAllColumnFilters,
  type ListColumnKey,
  type ListColumnContext,
  type ListSortState,
  type ColumnFilterState,
} from '../lib/jobBoardListColumns'
import type { DueDateChangeDetails, DueDateChangeSavePayload } from '../lib/dueDateChangeReasons'
import { recordDueDateChange, resolveChangedByName } from '../lib/dueDateChanges'
import { recordStatusRework } from '../lib/statusReworkLog'
import { assertItpCompleteForStatusLeave } from '../lib/itpWorkflowGate'
import { loadItpGateBypassIds, requestItpGateBypass } from '../lib/itpGateBypass'
import { isBackwardStatusMove } from '../lib/statusWorkflow'
import { blockSharedShopDeletes, SHARED_SHOP_DELETE_BLOCKED_MESSAGE } from '../lib/companyDataGuard'
import {
  compareValvesWithPriorityOrder,
  filterPriorityIdsForValves,
  isEligiblePriorityValve,
  persistPriorityQueueOrder,
  reorderPriorityQueueIds,
  syncPriorityQueueWithValves,
} from '../lib/priorityQueue'
import { replaceJobTechnicians } from '../lib/jobTechnicianAssignments'
import { loadLookupOptionsMap } from '../lib/lookupValues'
import { supabase } from '../lib/supabase'
import type { JobCardSaveFields } from '../lib/jobCardSave'
import {
  isMissingPreTestRequiredColumn,
  omitPreTestRequiredColumn,
  resolvePreTestRequired,
  valveRequiresPreTest,
} from '../lib/jobTestCriteria'
import { can, canWriteShop, permissionDeniedReason } from '../lib/roles'
import { VALVE_LIST_SELECT } from '../lib/valveSelect'
import type { Technician, Valve } from '../types'
import type { UserRole } from './LoginPage'

type BoardTab = 'kanban' | 'list'

function lookupOptionsWithCurrent(options: readonly string[], current: string | null | undefined) {
  const cur = (current ?? '').trim()
  const list = options.map((v) => v.trim()).filter(Boolean)
  if (cur && !list.includes(cur)) return [cur, ...list]
  return list
}
type PhaseKey = string
type PhaseOrder = Record<string, number[]>
type ScopeFilter =
  | 'all'
  | 'in-process'
  | 'on-hold'
  | 'waiting-on-arrival'
  | 'on-order'
  | 'closed'
  | 'ready-to-ship'
  | 'not-arrived'

function isTurnaroundValve(v: Valve): boolean {
  return v.is_turnaround === true
}

function dueDateLabel(raw: string | null): string | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  return trimmed
}

function isDueDateOverdue(raw: string | null): boolean {
  const label = dueDateLabel(raw)
  if (!label) return false
  // Compare YYYY-MM-DD strings in local "date only" semantics.
  const today = new Date()
  const yyyy = today.getFullYear()
  const mm = String(today.getMonth() + 1).padStart(2, '0')
  const dd = String(today.getDate()).padStart(2, '0')
  const todayIso = `${yyyy}-${mm}-${dd}`
  return label < todayIso
}

/** Overdue for OTD / urgency — waiting/hold pause statuses do not count. */
function isDeliveryOverdue(valve: Valve): boolean {
  return countsAgainstOnTimeDelivery(valve) && isDueDateOverdue(valve.due_date)
}

function isDueSoon(raw: string | null): boolean {
  const label = dueDateLabel(raw)
  if (!label || isDueDateOverdue(label)) return false
  const due = new Date(`${label}T00:00:00`)
  if (Number.isNaN(due.getTime())) return false
  const today = new Date()
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate())
  const diffDays = Math.floor((due.getTime() - start.getTime()) / (1000 * 60 * 60 * 24))
  return diffDays >= 0 && diffDays <= 3
}

function isDeliveryDueSoon(valve: Valve): boolean {
  return countsAgainstOnTimeDelivery(valve) && isDueSoon(valve.due_date)
}

const ORDER_STORAGE_KEY = 'job-board-phase-order-v1'
const LIST_REST_ORDER_STORAGE_KEY = 'job-board-list-rest-order-v1'
const LIST_CLASSIC_VIEW_STORAGE_KEY = 'job-board-list-classic-view'
const CLOSED_VALVES_PAGE_SIZE = 25

function compareClosedRecentFirst(a: Valve, b: Valve): number {
  const aClosed = (a.date_closed ?? '').trim()
  const bClosed = (b.date_closed ?? '').trim()
  if (aClosed !== bClosed) {
    if (!aClosed) return 1
    if (!bClosed) return -1
    return bClosed.localeCompare(aClosed)
  }
  return b.valve_id.localeCompare(a.valve_id)
}

function readStoredListClassicView(): boolean {
  if (typeof window === 'undefined') return false
  try {
    return window.localStorage.getItem(LIST_CLASSIC_VIEW_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

function readStoredListRestOrder(): string[] {
  if (typeof window === 'undefined') return []
  try {
    const raw = window.localStorage.getItem(LIST_REST_ORDER_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.map((id) => String(id)).filter(Boolean)
  } catch {
    return []
  }
}

function reorderListIds(order: readonly string[], valveId: string, direction: 'up' | 'down'): string[] | null {
  const index = order.indexOf(valveId)
  if (index < 0) return null
  if (direction === 'up') {
    if (index === 0) return null
    const next = [...order]
    ;[next[index - 1], next[index]] = [next[index], next[index - 1]]
    return next
  }
  if (index >= order.length - 1) return null
  const next = [...order]
  ;[next[index + 1], next[index]] = [next[index], next[index + 1]]
  return next
}

/** Merge a reordered visible subset back into the full persisted rest order. */
function applyVisibleRestReorder(
  fullOrder: readonly string[],
  visibleOrdered: readonly string[],
  nextVisibleOrdered: readonly string[],
): string[] {
  if (visibleOrdered.length !== nextVisibleOrdered.length) return [...fullOrder]
  const visibleSet = new Set(visibleOrdered)
  const queue = [...nextVisibleOrdered]
  const next = fullOrder.map((id) => (visibleSet.has(id) ? queue.shift()! : id))
  for (const id of queue) {
    if (!next.includes(id)) next.push(id)
  }
  return next
}

function sortValvesWithPriorityAndRest(
  items: Valve[],
  priorityQueueIds: readonly string[],
  restOrder: readonly string[],
): Valve[] {
  const prioritySet = new Set(priorityQueueIds)
  const priorityRows = items
    .filter((row) => prioritySet.has(row.valve_id))
    .sort((a, b) => compareValvesWithPriorityOrder(a, b, priorityQueueIds))
  const restRows = items.filter((row) => !prioritySet.has(row.valve_id))
  const restRank = new Map(restOrder.map((id, index) => [id, index]))
  restRows.sort((a, b) => {
    const aRank = restRank.get(a.valve_id)
    const bRank = restRank.get(b.valve_id)
    if (aRank != null && bRank != null) return aRank - bRank
    if (aRank != null) return -1
    if (bRank != null) return 1
    return compareValvesWithPriorityOrder(a, b, priorityQueueIds)
  })
  return [...priorityRows, ...restRows]
}
const EMPTY_ORDER: PhaseOrder = {
  incoming: [],
  'in-shop': [],
  testing: [],
  waiting: [],
  done: [],
}

interface KanbanJobCardProps {
  valve: Valve
  techIds: number[]
  phaseKey: PhaseKey
  statusOrder: readonly string[]
  priorityIds: Set<string>
  attachmentCounts: Record<number, number>
  outsourcedSummaries: Record<number, OutsourcedCardSummary>
  itpSummaries: Record<number, ItpCardSummary>
  techniciansById: Map<number, Technician>
  onOpen: (v: Valve, tab?: JobCardTab) => void
  onStatusChange: (v: Valve, nextStatus: string) => void | Promise<void>
  onEditDueDate: (v: Valve) => void
  onQuickReceive: (v: Valve) => void | Promise<void>
  canMoveToTop: boolean
  canMoveUp: boolean
  canMoveDown: boolean
  onMoveToTop: () => void
  onMoveUp: () => void
  onMoveDown: () => void
  canCopy?: boolean
  onCopy?: (v: Valve) => void
  onOpenPcms?: (v: Valve) => void
  canWrite?: boolean
  itpBypassActive?: boolean
  onBypassItp?: (v: Valve) => void
  sharedCustomerNote?: string
}

function KanbanJobCard({
  valve,
  techIds,
  phaseKey,
  statusOrder,
  priorityIds,
  attachmentCounts,
  outsourcedSummaries,
  itpSummaries,
  techniciansById,
  onOpen,
  onStatusChange,
  onEditDueDate,
  onQuickReceive,
  canMoveToTop,
  canMoveUp,
  canMoveDown,
  onMoveToTop,
  onMoveUp,
  onMoveDown,
  canCopy = false,
  onCopy,
  onOpenPcms,
  canWrite = true,
  itpBypassActive = false,
  onBypassItp,
  sharedCustomerNote = '',
}: KanbanJobCardProps) {
  const assignedName = valve.assigned_technician_id ? techniciansById.get(valve.assigned_technician_id)?.name : null
  const urgencyClass =
    phaseKey === 'done'
      ? ''
      : isDeliveryOverdue(valve)
        ? ' job-card-urgency-overdue'
        : isDeliveryDueSoon(valve)
          ? ' job-card-urgency-soon'
          : ''
  const isInTesting = valve.status === 'Testing'
  const showTestedBadge = valveHasTestBadge(valve) && !isInTesting
  const outsourced = outsourcedSummaries[valve.id]
  const outsourcedExpectedLabel = outsourced
    ? formatOutsourcedExpectedLabel(outsourced.latestExpectedBack)
    : null
  return (
    <div
      className={`job-card${urgencyClass}${isInTesting ? ' job-card-in-testing' : ''}${showTestedBadge ? ' job-card-was-tested' : ''} ${priorityIds.has(valve.valve_id) ? 'priority' : ''}`}
    >
      <JobCardItpStatusBar
        summary={itpSummaries[valve.id]}
        onOpen={() => onOpen(valve, 'itp')}
      />
      {itpBypassActive ? (
        <div className="job-card-itp-bypass-badge" title="ITP move requirements bypassed for this session">
          ITP bypass on
        </div>
      ) : null}
      <div className="job-card-reorder-bar" onMouseDown={(e) => e.stopPropagation()}>
        <div className="job-card-reorder-buttons">
          <button
            type="button"
            className="job-card-reorder-btn job-card-reorder-btn--top"
            disabled={!canMoveToTop}
            title="Move to top"
            aria-label={`Move ${valve.valve_id} to top of column`}
            onClick={onMoveToTop}
          >
            ⇈
          </button>
          <button
            type="button"
            className="job-card-reorder-btn"
            disabled={!canMoveUp}
            title="Move up"
            aria-label={`Move ${valve.valve_id} up`}
            onClick={onMoveUp}
          >
            ↑
          </button>
          <button
            type="button"
            className="job-card-reorder-btn"
            disabled={!canMoveDown}
            title="Move down"
            aria-label={`Move ${valve.valve_id} down`}
            onClick={onMoveDown}
          >
            ↓
          </button>
          {canCopy && onCopy ? (
            <button
              type="button"
              className="job-card-reorder-btn job-card-copy-btn"
              title="Copy job card"
              aria-label={`Copy ${valve.valve_id}`}
              onClick={(e) => {
                e.stopPropagation()
                onCopy(valve)
              }}
            >
              ⧉
            </button>
          ) : null}
          {onOpenPcms && valveSupportsPcms(valve) ? (
            <button
              type="button"
              className="job-card-reorder-btn job-card-pcms-btn"
              title="PCMS / RV-1958 test & repair form (PRV only)"
              aria-label={`Open PCMS for ${valve.valve_id}`}
              onClick={(e) => {
                e.stopPropagation()
                onOpenPcms(valve)
              }}
            >
              PCMS
            </button>
          ) : null}
          {canWrite && onBypassItp && !itpBypassActive ? (
            <button
              type="button"
              className="job-card-reorder-btn job-card-itp-bypass-btn"
              title="Bypass ITP requirements to move this card (password required)"
              aria-label={`Bypass ITP gate for ${valve.valve_id}`}
              onClick={(e) => {
                e.stopPropagation()
                onBypassItp(valve)
              }}
            >
              Bypass ITP
            </button>
          ) : null}
        </div>
      </div>
      <div className="job-card-click-area" onClick={() => onOpen(valve)} role="presentation">
        {isTurnaroundValve(valve) ? (
          <div className="job-card-turnaround-flag">Turnaround</div>
        ) : null}
        {valve.needs_failure_analysis === true ? (
          <div className="job-card-failure-analysis-flag">Failure analysis</div>
        ) : null}
        {valveRequiresPreTest(valve) ? (
          <div className="job-card-pretest-required-flag">Pre-test required</div>
        ) : null}
        <div className="job-card-job-type-badge">{normalizeJobType(valve.job_type)}</div>
        <JobTestBadges valve={valve} />
        <div className="job-id">{valve.valve_id}</div>
        <div className="job-muted truncate">{valve.customer ?? 'Unknown customer'}</div>
        {sharedCustomerNote ? <div className="job-muted small">{sharedCustomerNote}</div> : null}
        <div className="job-muted small"><FinishCellBadge cell={valve.cell} /></div>
        <div className="job-muted small">
          {(() => {
            const rawSize = (valve.size ?? '').trim()
            const sizeToken = rawSize ? rawSize.replace(/"/g, '').trim() : '—'
            const cls = (valve.pressure_class ?? '').trim()
            return cls ? `${sizeToken} in ${cls}` : `${sizeToken} in —`
          })()}
        </div>
        <div className="job-card-detail">
          <span className="job-card-detail-label">Description</span>
          <span className="job-card-detail-text" title={valve.description ?? ''}>
            {(valve.description ?? '').trim() || '—'}
          </span>
        </div>
        <div className="job-card-detail job-card-detail-notes">
          <span className="job-card-detail-label">Notes</span>
          <span className="job-card-detail-text" title={valve.notes ?? ''}>
            {(valve.notes ?? '').trim() || '—'}
          </span>
        </div>
      <div className={`job-card-due-date${canWrite ? ' job-card-due-date--editable' : ''}`}>
        <span className="job-card-detail-label">Due date</span>
        {canWrite ? (
          <button
            type="button"
            className="job-card-due-date-button"
            onClick={(e) => {
              e.stopPropagation()
              onEditDueDate(valve)
            }}
          >
            {dueDateLabel(valve.due_date) ? (
              <span className={isDeliveryOverdue(valve) ? 'due-date-overdue' : 'due-date-ok'}>
                {dueDateLabel(valve.due_date)}
              </span>
            ) : (
              <span className="job-card-due-date-empty">Set due date</span>
            )}
          </button>
        ) : (
          <span className={isDeliveryOverdue(valve) ? 'due-date-overdue' : 'due-date-ok'}>
            {dueDateLabel(valve.due_date) || '—'}
          </span>
        )}
        {dueDateLabel(valve.due_date) && isDeliveryOverdue(valve) ? (
          <span className="job-card-overdue-badge">Overdue</span>
        ) : null}
      </div>
        {outsourced ? (
          <button
            type="button"
            className={`job-card-outsourced job-card-outsourced--${outsourced.tone}`}
            title={
              outsourced.tone === 'received'
                ? 'All parts received — open Parts'
                : outsourced.tone === 'overdue'
                  ? 'Parts past expected back date — open Parts'
                  : 'Parts outstanding — open Parts'
            }
            onClick={(e) => {
              e.stopPropagation()
              onOpen(valve, 'outsourced')
            }}
          >
            <span className="job-card-outsourced-label">Parts</span>
            {outsourced.tone === 'received' ? (
              <span className="job-card-outsourced-meta">Received</span>
            ) : outsourcedExpectedLabel ? (
              <span className="job-card-outsourced-meta">
                Expect by {outsourcedExpectedLabel}
                {outsourced.openCount > 1 ? ` · ${outsourced.openCount} open` : ''}
              </span>
            ) : (
              <span className="job-card-outsourced-meta">
                {outsourced.openCount} open
              </span>
            )}
          </button>
        ) : null}
        {(attachmentCounts[valve.id] ?? 0) > 0 ? (
          <div className="job-card-attachments" title="Attachments & photos">
            <span className="job-card-attachments-icon" aria-hidden>
              📎
            </span>
            <span>{attachmentCounts[valve.id]}</span>
          </div>
        ) : null}
      </div>
      <div
        className="job-card-no-navigate job-card-kanban-footer"
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
      >
        <label className="job-card-status-label">
          <span className="job-card-detail-label">Status</span>
          <select
            className="job-sub-status-select job-sub-status-select--compact job-card-kanban-status-select"
            value={valve.status}
            disabled={!canWrite}
            title={canWrite ? undefined : 'View only — ask an Admin or Manager to make changes'}
            onChange={(e) => void onStatusChange(valve, e.target.value)}
          >
            {statusOrder.map((status) => (
              <option key={status} value={status}>
                {status}
              </option>
            ))}
            {!statusOrder.includes(valve.status) && valve.status ? (
              <option value={valve.status}>{valve.status}</option>
            ) : null}
          </select>
        </label>
        {canWrite && phaseKey === 'incoming' && valve.status === 'Not Arrived' ? (
          <button
            type="button"
            className="job-card-quick-action"
            onClick={(e) => {
              e.stopPropagation()
              void onQuickReceive(valve)
            }}
          >
            Receive
          </button>
        ) : null}
        {assignedName ? <span className="job-card-tech-name-chip">{assignedName}</span> : null}
        <TechnicianAvatars ids={techIds} byId={techniciansById} />
      </div>
    </div>
  )
}

export function JobBoardPage({ role, username }: { role?: UserRole; username?: string }) {
  const workflow = useCompanyWorkflow()
  const { activeOrganization } = useOrganization()
  const PHASES = workflow.phases
  const STATUS_ORDER = workflow.statusOrder
  const DONE_STATUSES = workflow.doneStatuses
  const navigate = useNavigate()
  const { id: routeJobId } = useParams<{ id?: string }>()
  const [searchParams, setSearchParams] = useSearchParams()
  const isDedicatedDetailRoute = Boolean(routeJobId)
  const initialTab = searchParams.get('view') === 'list' ? 'list' : 'kanban'
  const scopeParam = searchParams.get('scope')
  const initialScope: ScopeFilter =
    scopeParam === 'in-process' ||
    scopeParam === 'on-hold' ||
    scopeParam === 'waiting-on-arrival' ||
    scopeParam === 'on-order' ||
    scopeParam === 'closed' ||
    scopeParam === 'ready-to-ship' ||
    scopeParam === 'not-arrived'
      ? scopeParam
      : 'all'

  const [tab, setTab] = useState<BoardTab>(initialTab)
  const [valveRows, setValveRows] = useState<Valve[]>([])
  const valves = useMemo(
    () =>
      filterValvesForCompany(valveRows, {
        workflowKey: workflow.key,
        activeOrganization,
      }),
    [valveRows, workflow.key, activeOrganization],
  )
  const [priorityQueueIds, setPriorityQueueIds] = useState<string[]>([])
  const priorityIds = useMemo(() => new Set(priorityQueueIds), [priorityQueueIds])
  const [loading, setLoading] = useState(true)
  const [activeValve, setActiveValve] = useState<Valve | null>(null)
  const [selectedStatus, setSelectedStatus] = useState('')
  const [isSaving, setIsSaving] = useState(false)
  const [attachmentCounts, setAttachmentCounts] = useState<Record<number, number>>({})
  const [outsourcedSummaries, setOutsourcedSummaries] = useState<Record<number, OutsourcedCardSummary>>({})
  const [itpSummaries, setItpSummaries] = useState<Record<number, ItpCardSummary>>({})
  const [itpBypassIds, setItpBypassIds] = useState<Set<number>>(() => loadItpGateBypassIds())
  const [modalInitialTab, setModalInitialTab] = useState<JobCardTab>('summary')
  const [workOrderQuery, setWorkOrderQuery] = useState('')
  const [customerQuery, setCustomerQuery] = useState('')
  const [descriptionQuery, setDescriptionQuery] = useState('')
  const [selectedWorkOrder, setSelectedWorkOrder] = useState('')
  const [listSort, setListSort] = useState<ValveListSort>('default')
  const [columnFilters, setColumnFilters] = useState(() => {
    const filters = emptyColumnFilters()
    const cell = searchParams.get('cell')?.trim()
    if (cell) filters.cell = { query: cell, selected: cell }
    return filters
  })
  const [listColumnSort, setListColumnSort] = useState<ListSortState>({ column: 'default', direction: 'asc' })
  const [listRestOrder, setListRestOrder] = useState<string[]>(() => readStoredListRestOrder())
  const [scopeFilter, setScopeFilter] = useState<ScopeFilter>(initialScope)
  const viewingCompletedValves = scopeFilter === 'closed'
  const [closedPage, setClosedPage] = useState(1)
  const [listClassicView, setListClassicView] = useState(readStoredListClassicView)
  const canCopyJobs = can(role, 'copyJob')
  const canWrite = canWriteShop(role)
  const [technicians, setTechnicians] = useState<Technician[]>([])
  const [jobTechnicianIdsByValve, setJobTechnicianIdsByValve] = useState<Record<number, number[]>>({})
  const [dueDateEditValve, setDueDateEditValve] = useState<Valve | null>(null)
  const [copySourceValve, setCopySourceValve] = useState<Valve | null>(null)
  const [pcmsValve, setPcmsValve] = useState<Valve | null>(null)
  const [savingDueDate, setSavingDueDate] = useState(false)
  const [pendingRework, setPendingRework] = useState<{
    valve: Valve
    nextStatus: string
    mode: 'status-only' | 'modal-save'
    modalFields?: JobCardSaveFields
    dueDateDetails?: DueDateChangeDetails
    nextDueDate?: string | null
  } | null>(null)
  const [savingRework, setSavingRework] = useState(false)
  const [pendingResumeDueDate, setPendingResumeDueDate] = useState<{
    valve: Valve
    nextStatus: string
    mode: 'status-only' | 'modal-save'
    modalFields?: JobCardSaveFields
  } | null>(null)
  const [savingResumeDueDate, setSavingResumeDueDate] = useState(false)
  /** Job card save with a due-date move — collect structured reason before applying. */
  const [pendingJobCardDueDate, setPendingJobCardDueDate] = useState<{
    valve: Valve
    fields: JobCardSaveFields
    nextStatus: string
  } | null>(null)
  const [lookupOptions, setLookupOptions] = useState<Record<LookupCategory, string[]>>(() =>
    Object.fromEntries(LOOKUP_CATEGORY_DEFS.map((d) => [d.key, [...d.fallback]])) as Record<
      LookupCategory,
      string[]
    >,
  )
  const [savingListField, setSavingListField] = useState<string | null>(null)
  const [phaseOrder, setPhaseOrder] = useState<PhaseOrder>(() => {
    try {
      const stored = window.localStorage.getItem(ORDER_STORAGE_KEY)
      if (!stored) return EMPTY_ORDER
      const parsed = JSON.parse(stored) as Partial<PhaseOrder>
      return {
        incoming: Array.isArray(parsed.incoming) ? parsed.incoming : [],
        'in-shop': Array.isArray(parsed['in-shop']) ? parsed['in-shop'] : [],
        testing: Array.isArray(parsed.testing) ? parsed.testing : [],
        waiting: Array.isArray(parsed.waiting) ? parsed.waiting : [],
        done: Array.isArray(parsed.done) ? parsed.done : [],
      }
    } catch {
      return EMPTY_ORDER
    }
  })
  const { showToast } = useToast()

  const handleBypassItpGate = useCallback(
    (valve: Valve) => {
      const result = requestItpGateBypass(valve.id)
      if (result.ok) {
        setItpBypassIds(loadItpGateBypassIds())
        if (result.reason !== 'already') {
          showToast(`ITP move gate bypassed for ${valve.valve_id}`)
        }
        return
      }
      if (result.reason === 'wrong') showToast('Incorrect password')
    },
    [showToast],
  )

  useEffect(() => {
    loadLookupOptionsMap().then((map) => {
      if (workflow.key === 'vsi') {
        setLookupOptions({ ...map, finish_cell: [...workflow.workCells] })
      } else {
        setLookupOptions(map)
      }
    })
  }, [workflow.key, workflow.workCells])

  const saveListLookupField = useCallback(
    async (valve: Valve, field: 'cell' | 'size' | 'pressure_class', nextRaw: string) => {
      const value = nextRaw.trim() || null
      const current = (valve[field] ?? '').trim() || null
      if ((current ?? '') === (value ?? '')) return
      const saveKey = `${valve.id}:${field}`
      setSavingListField(saveKey)
      const patch = { [field]: value } as Pick<Valve, 'cell' | 'size' | 'pressure_class'>
      const { error } = await supabase.from('valves').update(patch).eq('id', valve.id)
      setSavingListField(null)
      if (error) {
        showToast(`Could not update ${valve.valve_id}: ${error.message}`)
        return
      }
      setValveRows((prev) => prev.map((v) => (v.id === valve.id ? { ...v, ...patch } : v)))
      setActiveValve((prev) => (prev && prev.id === valve.id ? { ...prev, ...patch } : prev))
    },
    [showToast],
  )

  const saveListTextField = useCallback(
    async (valve: Valve, field: 'description' | 'notes', nextRaw: string) => {
      const value = nextRaw.trim() || null
      const current = (valve[field] ?? '').trim() || null
      if ((current ?? '') === (value ?? '')) return
      const saveKey = `${valve.id}:${field}`
      setSavingListField(saveKey)
      const patch = { [field]: value } as Pick<Valve, 'description' | 'notes'>
      const { error } = await supabase.from('valves').update(patch).eq('id', valve.id)
      setSavingListField(null)
      if (error) {
        showToast(`Could not update ${valve.valve_id}: ${error.message}`)
        return
      }
      setValveRows((prev) => prev.map((v) => (v.id === valve.id ? { ...v, ...patch } : v)))
      setActiveValve((prev) => (prev && prev.id === valve.id ? { ...prev, ...patch } : prev))
    },
    [showToast],
  )

  const saveListTurnaround = useCallback(
    async (valve: Valve, next: boolean) => {
      if (isTurnaroundValve(valve) === next) return
      const saveKey = `${valve.id}:is_turnaround`
      setSavingListField(saveKey)
      const patch = { is_turnaround: next }
      const { error } = await supabase.from('valves').update(patch).eq('id', valve.id)
      setSavingListField(null)
      if (error) {
        showToast(`Could not update ${valve.valve_id}: ${error.message}`)
        return
      }
      setValveRows((prev) => prev.map((v) => (v.id === valve.id ? { ...v, ...patch } : v)))
      setActiveValve((prev) => (prev && prev.id === valve.id ? { ...prev, ...patch } : prev))
    },
    [showToast],
  )

  const techniciansById = useMemo(() => new Map(technicians.map((t) => [t.id, t])), [technicians])
  const activeTechnicians = useMemo(
    () =>
      [...technicians]
        .filter((t) => t.active)
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })),
    [technicians],
  )
  const compareValvesForDisplay = useCallback(
    (a: Valve, b: Valve) => compareValvesWithPriorityOrder(a, b, priorityQueueIds),
    [priorityQueueIds],
  )
  const technicianIdsForValve = useCallback(
    (valve: Valve) => jobTechnicianIdsByValve[valve.id] ?? parseAssignedTechnicianIds(valve.assigned_technician_ids),
    [jobTechnicianIdsByValve],
  )
  const saveListTechnicians = useCallback(
    async (valve: Valve, nextIds: number[]) => {
      const unique = [...new Set(nextIds.filter((id) => Number.isInteger(id) && id > 0))]
      const current = technicianIdsForValve(valve)
      if (
        current.length === unique.length &&
        current.every((id) => unique.includes(id)) &&
        unique.every((id) => current.includes(id))
      ) {
        return
      }
      const saveKey = `${valve.id}:techs`
      setSavingListField(saveKey)
      const { error } = await replaceJobTechnicians(valve.id, unique)
      setSavingListField(null)
      if (error) {
        showToast(`Could not update technicians: ${error}`)
        return
      }
      setJobTechnicianIdsByValve((prev) => ({ ...prev, [valve.id]: unique }))
      setValveRows((prev) =>
        prev.map((v) =>
          v.id === valve.id
            ? {
                ...v,
                assigned_technician_id: unique[0] ?? null,
                assigned_technician_ids: unique,
              }
            : v,
        ),
      )
      setActiveValve((prev) =>
        prev && prev.id === valve.id
          ? {
              ...prev,
              assigned_technician_id: unique[0] ?? null,
              assigned_technician_ids: unique,
            }
          : prev,
      )
    },
    [showToast, technicianIdsForValve],
  )
  const technicianLabelForValve = useCallback(
    (valve: Valve) =>
      technicianIdsForValve(valve)
        .map((id) => techniciansById.get(id)?.name)
        .filter((name): name is string => Boolean(name))
        .join(', '),
    [technicianIdsForValve, techniciansById],
  )
  const listColumnContext = useMemo<ListColumnContext>(
    () => ({ technicianLabelForValve, viewingClosed: viewingCompletedValves }),
    [technicianLabelForValve, viewingCompletedValves],
  )
  const setColumnFilter = useCallback((key: ListColumnKey, next: ColumnFilterState) => {
    setColumnFilters((prev) => ({ ...prev, [key]: next }))
  }, [])
  const toggleColumnSort = useCallback((key: ListColumnKey) => {
    setListColumnSort((prev) => {
      if (prev.column !== key) return { column: key, direction: 'asc' }
      if (prev.direction === 'asc') return { column: key, direction: 'desc' }
      return { column: 'default', direction: 'asc' }
    })
  }, [])
  const activeColumnFilterCount = useMemo(
    () =>
      LIST_FILTER_COLUMNS.filter(({ key }) => {
        const f = columnFilters[key]
        return Boolean(f.selected || f.query.trim() || (f.checked?.length ?? 0) > 0)
      }).length,
    [columnFilters],
  )

  // Apply dashboard deep-links: ?view=list&scope=…&cell=Durco/Twinseal
  useEffect(() => {
    const view = searchParams.get('view')
    if (view === 'list') setTab('list')
    else if (view === 'kanban') setTab('kanban')

    const nextScope = searchParams.get('scope')
    if (
      nextScope === 'in-process' ||
      nextScope === 'on-hold' ||
      nextScope === 'waiting-on-arrival' ||
      nextScope === 'on-order' ||
      nextScope === 'closed' ||
      nextScope === 'ready-to-ship' ||
      nextScope === 'not-arrived' ||
      nextScope === 'all'
    ) {
      setScopeFilter(nextScope === 'all' ? 'all' : nextScope)
    }

    const cell = searchParams.get('cell')?.trim() ?? ''
    if (cell) {
      setColumnFilters((prev) => {
        if (prev.cell.selected === cell && prev.cell.query === cell) return prev
        return { ...prev, cell: { query: cell, selected: cell } }
      })
    }
  }, [searchParams])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      const { data, error } = await supabase
        .from('technicians')
        .select('id,name,employee_id,work_cell_specialties,group_team,active,created_at,updated_at')
        .order('name')
      if (cancelled) return
      if (!error && data) setTechnicians(data as Technician[])
    })()
    return () => {
      cancelled = true
    }
  }, [])

  const loadAttachmentCounts = useCallback(async () => {
    const { data, error } = await supabase.from('valve_attachments').select('valve_row_id')
    if (error || !data) return
    const next: Record<number, number> = {}
    for (const r of data as { valve_row_id: number }[]) {
      next[r.valve_row_id] = (next[r.valve_row_id] ?? 0) + 1
    }
    setAttachmentCounts(next)
  }, [])

  const loadOutsourcedSummaries = useCallback(async () => {
    try {
      const next = await loadOutsourcedCardSummaries()
      setOutsourcedSummaries(next)
    } catch {
      setOutsourcedSummaries({})
    }
  }, [])

  const loadItpSummaries = useCallback(async (valveIds?: number[]) => {
    try {
      const next = await loadItpCardSummaries(valveIds)
      setItpSummaries(next)
    } catch {
      setItpSummaries({})
    }
  }, [])

  const loadJobTechnicianAssignments = useCallback(async () => {
    const { data, error } = await supabase.from('job_technicians').select('valve_row_id,technician_id')
    if (error) return
    const map: Record<number, number[]> = {}
    for (const row of (data ?? []) as { valve_row_id: number; technician_id: number }[]) {
      if (!map[row.valve_row_id]) map[row.valve_row_id] = []
      map[row.valve_row_id].push(row.technician_id)
    }
    setJobTechnicianIdsByValve(map)
  }, [])

  const fetchValves = async () => {
    const { data, error } = await fetchAllValves()

    if (error) {
      showToast(`Could not load valves: ${error.message}`)
    } else {
      setValveRows(data)
      const eligiblePriority = await syncPriorityQueueWithValves(data, {
        pruneMissing: !blockSharedShopDeletes(),
      })
      const scopedForPriority = filterValvesForCompany(data, {
        workflowKey: workflow.key,
        activeOrganization,
      })
      setPriorityQueueIds(filterPriorityIdsForValves(eligiblePriority, scopedForPriority))
    }
    setLoading(false)
    void loadAttachmentCounts()
    void loadOutsourcedSummaries()
    if (!error) void loadItpSummaries(data.map((valve) => valve.id))
  }

  useEffect(() => {
    fetchValves()
    void loadJobTechnicianAssignments()

    // A tab nobody is looking at does not need to reload; it catches up when it is shown again.
    const refreshIfVisible = () => {
      if (!document.hidden) void fetchValves()
    }
    const interval = window.setInterval(refreshIfVisible, 30000)
    document.addEventListener('visibilitychange', refreshIfVisible)
    return () => {
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', refreshIfVisible)
    }
  }, [loadJobTechnicianAssignments])

  const openParam = searchParams.get('open')
  const requestedOpenId = routeJobId ?? openParam

  useEffect(() => {
    if (loading) return
    if (!requestedOpenId) return
    const id = Number.parseInt(requestedOpenId, 10)
    if (!Number.isFinite(id)) {
      if (isDedicatedDetailRoute) {
        navigate('/job-board', { replace: true })
      } else {
        setSearchParams(
          (prev) => {
            const next = new URLSearchParams(prev)
            next.delete('open')
            return next
          },
          { replace: true },
        )
      }
      return
    }
    const v = valves.find((x) => x.id === id)
    if (!v) {
      if (valves.length > 0) {
        if (isDedicatedDetailRoute) {
          navigate('/job-board', { replace: true })
        } else {
          setSearchParams(
            (prev) => {
              const next = new URLSearchParams(prev)
              next.delete('open')
              return next
            },
            { replace: true },
          )
        }
      }
      return
    }
    if (activeValve?.id === v.id) return
    setActiveValve(v)
    setSelectedStatus(v.status)
  }, [loading, requestedOpenId, valves, setSearchParams, activeValve?.id, isDedicatedDetailRoute, navigate])

  useEffect(() => {
    const channel = supabase
      .channel('job-board-valves')
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'valves' },
        async (payload) => {
          const row = payload.new as { id: number } | null
          if (!row?.id) return
          const { data } = await supabase.from('valves').select(VALVE_LIST_SELECT).eq('id', row.id).single()

          if (!data) return
          setValveRows((prev) => {
            const existing = prev.some((v) => v.id === data.id)
            if (!existing) return [data as Valve, ...prev]
            return prev.map((v) => (v.id === data.id ? (data as Valve) : v))
          })
        },
      )
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'valves' },
        async (payload) => {
          const row = payload.new as { id: number } | null
          if (!row?.id) return
          const { data } = await supabase.from('valves').select(VALVE_LIST_SELECT).eq('id', row.id).single()
          if (!data) return
          setValveRows((prev) => [data as Valve, ...prev.filter((v) => v.id !== data.id)])
        },
      )
      .subscribe()

    return () => {
      supabase.removeChannel(channel)
    }
  }, [])

  const warehouseRtsColumnItems = useMemo(() => {
    const byClosedDesc = (a: Valve, b: Valve) => {
      const ad = a.date_closed ? new Date(a.date_closed).getTime() : 0
      const bd = b.date_closed ? new Date(b.date_closed).getTime() : 0
      if (bd !== ad) return bd - ad
      return b.valve_id.localeCompare(a.valve_id)
    }
    // Warehouse RTS / Shipping only — Junked, Completed, and Replaced stay in Closed list.
    return valves.filter((v) => DONE_STATUSES.has(displayJobStatus(v))).sort(byClosedDesc)
  }, [valves, DONE_STATUSES])

  const activeNonTerminal = useMemo(() => valves.filter((v) => isActiveShopWork(v)), [valves])

  const closedWorkOrders = useMemo(
    () => valves.filter((v) => isClosedWorkOrder(v)).sort(compareClosedRecentFirst),
    [valves],
  )

  const setListScope = useCallback(
    (next: ScopeFilter) => {
      setScopeFilter(next)
      setSearchParams(
        (prev) => {
          const params = new URLSearchParams(prev)
          params.set('view', 'list')
          if (next === 'all') {
            params.delete('scope')
          } else {
            params.set('scope', next)
          }
          return params
        },
        { replace: true },
      )
    },
    [setSearchParams],
  )

  const toggleCompletedValvesView = useCallback(() => {
    setListScope(viewingCompletedValves ? 'all' : 'closed')
  }, [setListScope, viewingCompletedValves])

  const scopeBaseValves = useMemo(() => {
    const base = scopeFilter === 'closed' ? closedWorkOrders : activeNonTerminal
    const scoped = base.filter((v) => {
      const matchesScope =
        scopeFilter === 'all' ||
        scopeFilter === 'closed' ||
        (scopeFilter === 'in-process' && v.order_type === 'In-Process Order' && !isOnHoldForMetrics(v)) ||
        (scopeFilter === 'on-hold' && isOnHoldForMetrics(v)) ||
        (scopeFilter === 'waiting-on-arrival' && v.order_type === 'Waiting on Arrival') ||
        (scopeFilter === 'on-order' && isActiveOrderType(v.order_type)) ||
        (scopeFilter === 'ready-to-ship' &&
          (v.status === 'Warehouse RTS' || v.status === 'Shipping')) ||
        (scopeFilter === 'not-arrived' && v.status === 'Not Arrived')
      return matchesScope
    })

    // When searching, include matching closed jobs so older work remains findable from the active list.
    if (scopeFilter === 'closed') return scoped

    const woColumn = columnFilters.valve_id
    const hasWoColumnSearch = Boolean(woColumn.selected || woColumn.query.trim())
    const hasTopWoSearch = Boolean(selectedWorkOrder || workOrderQuery.trim())
    const hasCustomerSearch = Boolean(customerQuery.trim())
    const hasDescriptionSearch = Boolean(descriptionQuery.trim())
    if (!hasWoColumnSearch && !hasTopWoSearch && !hasCustomerSearch && !hasDescriptionSearch) {
      return scoped
    }

    const known = new Set(scoped.map((v) => v.id))
    const closedMatches = closedWorkOrders.filter((v) => {
      if (known.has(v.id)) return false
      if (hasTopWoSearch && valveMatchesWorkOrderFilter(v, workOrderQuery, selectedWorkOrder)) {
        return true
      }
      if (hasWoColumnSearch && valveMatchesWorkOrderFilter(v, woColumn.query, woColumn.selected)) {
        return true
      }
      if (hasCustomerSearch && valveMatchesCustomerSearch(v, customerQuery)) {
        return true
      }
      if (hasDescriptionSearch && valveMatchesDescriptionSearch(v, descriptionQuery)) {
        return true
      }
      return false
    })
    return closedMatches.length ? [...scoped, ...closedMatches] : scoped
  }, [
    activeNonTerminal,
    closedWorkOrders,
    scopeFilter,
    columnFilters.valve_id,
    selectedWorkOrder,
    workOrderQuery,
    customerQuery,
    descriptionQuery,
  ])

  const sortValves = useCallback(
    (items: Valve[]) => {
      if (listSort === 'default') {
        return [...items].sort(compareValvesForDisplay)
      }
      return [...items].sort((a, b) => compareValvesBySort(a, b, listSort, compareValvesForDisplay))
    },
    [listSort, compareValvesForDisplay],
  )

  const tableRows = useMemo(() => {
    const filtered = scopeBaseValves
      .filter((v) => valveMatchesAllColumnFilters(v, columnFilters, listColumnContext))
      .filter((v) => valveMatchesWorkOrderFilter(v, workOrderQuery, selectedWorkOrder))
      .filter((v) => valveMatchesCustomerSearch(v, customerQuery))
      .filter((v) => valveMatchesDescriptionSearch(v, descriptionQuery))

    const usingCustomOrder =
      listSort === 'default' && listColumnSort.column === 'default'

    if (scopeFilter === 'closed' && usingCustomOrder) {
      return [...filtered].sort(compareClosedRecentFirst)
    }
    if (usingCustomOrder) {
      return sortValvesWithPriorityAndRest(filtered, priorityQueueIds, listRestOrder)
    }
    if (listSort !== 'default') {
      return [...filtered].sort((a, b) => compareValvesBySort(a, b, listSort, compareValvesForDisplay))
    }
    return [...filtered].sort((a, b) =>
      compareValvesByListColumn(a, b, listColumnSort, listColumnContext, compareValvesForDisplay),
    )
  }, [
    scopeBaseValves,
    columnFilters,
    listColumnSort,
    listColumnContext,
    compareValvesForDisplay,
    workOrderQuery,
    selectedWorkOrder,
    customerQuery,
    listSort,
    descriptionQuery,
    priorityQueueIds,
    listRestOrder,
    scopeFilter,
  ])

  useEffect(() => {
    setClosedPage(1)
  }, [
    viewingCompletedValves,
    workOrderQuery,
    selectedWorkOrder,
    customerQuery,
    descriptionQuery,
    columnFilters,
    listColumnSort,
    listSort,
  ])

  const closedPageCount = Math.max(1, Math.ceil(tableRows.length / CLOSED_VALVES_PAGE_SIZE))
  const safeClosedPage = viewingCompletedValves
    ? Math.min(Math.max(1, closedPage), closedPageCount)
    : 1
  const closedRangeStart =
    tableRows.length === 0 ? 0 : (safeClosedPage - 1) * CLOSED_VALVES_PAGE_SIZE + 1
  const closedRangeEnd = Math.min(safeClosedPage * CLOSED_VALVES_PAGE_SIZE, tableRows.length)
  const visibleTableRows = viewingCompletedValves
    ? tableRows.slice((safeClosedPage - 1) * CLOSED_VALVES_PAGE_SIZE, safeClosedPage * CLOSED_VALVES_PAGE_SIZE)
    : tableRows

  // Keep persisted rest-order stable: drop removed jobs, append newly seen non-priority jobs at the end.
  useEffect(() => {
    const knownIds = new Set(valves.map((v) => v.valve_id))
    const prioritySet = new Set(priorityQueueIds)
    const candidateRest = valves
      .filter((v) => !prioritySet.has(v.valve_id) && !isClosedWorkOrder(v))
      .map((v) => v.valve_id)

    setListRestOrder((prev) => {
      const kept = prev.filter((id) => knownIds.has(id) && !prioritySet.has(id))
      const missing = candidateRest.filter((id) => !kept.includes(id))
      const next = missing.length ? [...kept, ...missing] : kept
      if (next.length === prev.length && next.every((id, index) => id === prev[index])) return prev
      return next
    })
  }, [valves, priorityQueueIds])

  useEffect(() => {
    try {
      window.localStorage.setItem(LIST_REST_ORDER_STORAGE_KEY, JSON.stringify(listRestOrder))
    } catch {
      // ignore
    }
  }, [listRestOrder])

  useEffect(() => {
    try {
      window.localStorage.setItem(LIST_CLASSIC_VIEW_STORAGE_KEY, listClassicView ? '1' : '0')
    } catch {
      // ignore
    }
  }, [listClassicView])

  const openModal = (valve: Valve, tab: JobCardTab = 'summary') => {
    setModalInitialTab(tab)
    setActiveValve(valve)
    setSelectedStatus(valve.status)
  }

  const openDueDateEditor = (valve: Valve) => {
    if (!canWrite) {
      showToast(permissionDeniedReason('shopWrite'))
      return
    }
    setDueDateEditValve(valve)
  }

  const saveDueDateChange = async (payload: DueDateChangeSavePayload) => {
    if (!canWrite) {
      showToast(permissionDeniedReason('shopWrite'))
      return
    }
    if (!dueDateEditValve) return
    const nextDueDate = payload.nextDueDate
    const previousDueDate = dueDateLabel(dueDateEditValve.due_date)
    if ((previousDueDate ?? null) === nextDueDate) return

    setSavingDueDate(true)
    const changedByName = await resolveChangedByName(username ?? 'Unknown')
    const { error: valveError } = await supabase
      .from('valves')
      .update({ due_date: nextDueDate })
      .eq('id', dueDateEditValve.id)

    if (valveError) {
      setSavingDueDate(false)
      showToast(`Could not update due date: ${valveError.message}`)
      return
    }

    const { error: logError } = await recordDueDateChange({
      valveRowId: dueDateEditValve.id,
      valveId: dueDateEditValve.valve_id,
      previousDueDate,
      newDueDate: nextDueDate,
      details: {
        reasonCode: payload.reasonCode,
        otherText: payload.otherText,
        comments: payload.comments,
        customerNotified: payload.customerNotified,
      },
      changedByName,
    })

    setSavingDueDate(false)
    if (logError) {
      showToast(`Due date saved, but change log failed: ${logError.message}`)
    } else {
      showToast('Due date updated')
    }

    setValveRows((prev) =>
      prev.map((v) => (v.id === dueDateEditValve.id ? { ...v, due_date: nextDueDate } : v)),
    )
    setActiveValve((prev) =>
      prev && prev.id === dueDateEditValve.id ? { ...prev, due_date: nextDueDate } : prev,
    )
    setDueDateEditValve(null)
  }

  const closeModal = useCallback(() => {
    setActiveValve(null)
    setSelectedStatus('')
    setIsSaving(false)
    setModalInitialTab('summary')
    if (isDedicatedDetailRoute) {
      navigate('/job-board', { replace: true })
      return
    }
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        next.delete('open')
        return next
      },
      { replace: true },
    )
  }, [setSearchParams, isDedicatedDetailRoute, navigate])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (activeValve) closeModal()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [activeValve, closeModal])

  const applyModalSave = async (
    valve: Valve,
    fields: JobCardSaveFields,
    nextStatus: string,
    reworkReason?: string,
    dueDateDetails?: DueDateChangeDetails,
  ) => {
    const patch: Partial<Valve> = {
      description: fields.description.trim() || null,
      notes: fields.notes.trim() || null,
      bowl_type: fields.bowlType?.trim() || null,
      valve_type: fields.valveType?.trim() || null,
      is_turnaround: fields.isTurnaround,
      needs_failure_analysis: fields.needsFailureAnalysis,
      pre_test_required: resolvePreTestRequired({
        preTestRequired: fields.preTestRequired,
        needsFailureAnalysis: fields.needsFailureAnalysis,
        status: nextStatus,
      }),
      assigned_technician_id: fields.assignedTechnicianId,
      pressure_class: fields.pressureClass,
      body_material: fields.bodyMaterial,
      customer: fields.customer,
      cell: fields.cell,
      size: fields.size,
      job_type: fields.jobType,
      order_type: fields.orderType,
      due_date: fields.dueDate,
      date_received: fields.dateReceived,
      test_type: fields.testType,
      material_spec: fields.materialSpec,
      drawing_po_number: fields.drawingPoNumber,
    }
    const statusChanged = nextStatus !== valve.status
    if (statusChanged) {
      const gate = await assertItpCompleteForStatusLeave({
        valve,
        nextStatus,
        companyKey: workflow.key,
      })
      if (!gate.ok) {
        showToast(gate.message)
        return false
      }
      Object.assign(patch, valveStatusPatch(nextStatus, valve))
    }

    const previousDueDate = dueDateLabel(valve.due_date)
    const nextDueDate = fields.dueDate?.trim() || null
    const dueDateChanged = (previousDueDate ?? null) !== nextDueDate

    setIsSaving(true)
    let { error } = await supabase.from('valves').update(patch).eq('id', valve.id)
    if (error && /date_received/i.test(error.message ?? '')) {
      const { date_received: _drop, ...withoutReceived } = patch
      const retry = await supabase.from('valves').update(withoutReceived).eq('id', valve.id)
      error = retry.error
      if (!error) {
        showToast('Saved without received date — run migration-valves-date-received.sql in Supabase')
      }
    }
    if (error && isMissingPreTestRequiredColumn(error.message)) {
      const retry = await supabase
        .from('valves')
        .update(omitPreTestRequiredColumn(patch as Record<string, unknown>))
        .eq('id', valve.id)
      error = retry.error
    }
    if (error) {
      setIsSaving(false)
      showToast(`Could not save changes: ${error.message}`)
      return false
    }

    const changedByName = await resolveChangedByName(username ?? 'Unknown')

    if (statusChanged && reworkReason) {
      const { error: reworkError } = await recordStatusRework({
        valveRowId: valve.id,
        valveId: valve.valve_id,
        previousStatus: valve.status,
        newStatus: nextStatus,
        reason: reworkReason,
        changedByName,
      })
      if (reworkError) {
        showToast(`Saved, but rework log failed: ${reworkError.message}`)
      }
    }

    if (dueDateChanged) {
      if (dueDateDetails) {
        const { error: logError } = await recordDueDateChange({
          valveRowId: valve.id,
          valveId: valve.valve_id,
          previousDueDate,
          newDueDate: nextDueDate,
          details: dueDateDetails,
          changedByName,
        })
        if (logError) {
          showToast(`Saved, but due date change log failed: ${logError.message}`)
        }
      } else {
        showToast('Due date changed — open Change due date to pick a reason (not logged as Updated from job card).')
      }
    }

    setIsSaving(false)
    setValveRows((prev) => prev.map((v) => (v.id === valve.id ? { ...v, ...patch } : v)))
    setActiveValve((prev) => (prev && prev.id === valve.id ? { ...prev, ...patch } : prev))
    showToast('Saved')
    return true
  }

  const saveModalChanges = async (fields: JobCardSaveFields) => {
    if (!activeValve || !selectedStatus) return
    if (requiresDueDateUpdateWhenLeavingOtdPause(activeValve.status, selectedStatus)) {
      const previousDueDate = dueDateLabel(activeValve.due_date)
      const nextDueDate = fields.dueDate?.trim() || null
      if ((previousDueDate ?? null) === nextDueDate) {
        setPendingResumeDueDate({
          valve: activeValve,
          nextStatus: selectedStatus,
          mode: 'modal-save',
          modalFields: fields,
        })
        return
      }
    }
    const previousDueDate = dueDateLabel(activeValve.due_date)
    const nextDueDate = fields.dueDate?.trim() || null
    const dueDateChanged = (previousDueDate ?? null) !== nextDueDate
    if (dueDateChanged) {
      setPendingJobCardDueDate({
        valve: activeValve,
        fields,
        nextStatus: selectedStatus,
      })
      return
    }
    if (isBackwardStatusMove(activeValve.status, selectedStatus, workflow.key)) {
      setPendingRework({
        valve: activeValve,
        nextStatus: selectedStatus,
        mode: 'modal-save',
        modalFields: fields,
      })
      return
    }
    await applyModalSave(activeValve, fields, selectedStatus)
  }

  const applyStatusMove = async (
    valve: Valve,
    nextStatus: string,
    options?: {
      reworkReason?: string
      nextDueDate?: string | null
      dueDateDetails?: DueDateChangeDetails
    },
  ) => {
    if (!nextStatus || valve.status === nextStatus) return false
    if (!options?.reworkReason) {
      const gate = await assertItpCompleteForStatusLeave({
        valve,
        nextStatus,
        companyKey: workflow.key,
      })
      if (!gate.ok) {
        showToast(gate.message)
        return false
      }
    }
    const previous = { ...valve }
    const patch: Partial<Valve> = valveStatusPatch(nextStatus, valve)
    const dueDateProvided = options != null && 'nextDueDate' in options
    const previousDueDate = dueDateLabel(valve.due_date)
    const nextDueDate = dueDateProvided ? options.nextDueDate?.trim() || null : previousDueDate
    if (dueDateProvided) {
      patch.due_date = nextDueDate
    }
    const dueDateChanged = dueDateProvided && (previousDueDate ?? null) !== (nextDueDate ?? null)

    setValveRows((prev) => prev.map((v) => (v.id === valve.id ? { ...v, ...patch } : v)))
    if (activeValve?.id === valve.id) {
      setActiveValve((prev) => (prev && prev.id === valve.id ? { ...prev, ...patch } : prev))
      setSelectedStatus(nextStatus)
    }

    let { error } = await supabase.from('valves').update(patch).eq('id', valve.id)
    if (error && isMissingPreTestRequiredColumn(error.message)) {
      const retry = await supabase
        .from('valves')
        .update(omitPreTestRequiredColumn(patch as Record<string, unknown>))
        .eq('id', valve.id)
      error = retry.error
    }
    if (error) {
      setValveRows((prev) => prev.map((v) => (v.id === previous.id ? previous : v)))
      if (activeValve?.id === valve.id) {
        setActiveValve(previous)
        setSelectedStatus(previous.status)
      }
      showToast(`Could not move ${valve.valve_id}: ${error.message}`)
      return false
    }

    const changedByName = await resolveChangedByName(username ?? 'Unknown')

    if (options?.reworkReason) {
      const { error: reworkError } = await recordStatusRework({
        valveRowId: valve.id,
        valveId: valve.valve_id,
        previousStatus: previous.status,
        newStatus: nextStatus,
        reason: options.reworkReason,
        changedByName,
      })
      if (reworkError) {
        showToast(`Moved, but rework log failed: ${reworkError.message}`)
      }
    }

    if (dueDateChanged && options?.dueDateDetails) {
      const { error: logError } = await recordDueDateChange({
        valveRowId: valve.id,
        valveId: valve.valve_id,
        previousDueDate,
        newDueDate: nextDueDate,
        details: options.dueDateDetails,
        changedByName,
      })
      if (logError) {
        showToast(`Moved, but due date change log failed: ${logError.message}`)
      }
    }

    showToast(
      options?.reworkReason
        ? `${valve.valve_id} moved back to ${nextStatus} (rework logged)`
        : dueDateChanged
          ? `${valve.valve_id} moved to ${nextStatus} with updated due date`
          : `${valve.valve_id} moved to ${nextStatus}`,
    )
    return true
  }

  const updateShopTestDates = async (dates: {
    date_pre_tested: string | null
    date_tested: string | null
  }) => {
    if (!activeValve) return
    if (!canWrite) {
      showToast(permissionDeniedReason('shopWrite'))
      throw new Error(permissionDeniedReason('shopWrite'))
    }
    const patch = {
      date_pre_tested: dates.date_pre_tested?.trim() || null,
      date_tested: dates.date_tested?.trim() || null,
    }
    const { error } = await supabase.from('valves').update(patch).eq('id', activeValve.id)
    if (error) {
      throw new Error(error.message || 'Could not update shop test stamps')
    }
    setValveRows((prev) => prev.map((v) => (v.id === activeValve.id ? { ...v, ...patch } : v)))
    setActiveValve((prev) => (prev && prev.id === activeValve.id ? { ...prev, ...patch } : prev))
  }

  const confirmPendingRework = async (reason: string) => {
    if (!pendingRework) return
    setSavingRework(true)
    try {
      if (pendingRework.mode === 'modal-save' && pendingRework.modalFields) {
        const ok = await applyModalSave(
          pendingRework.valve,
          pendingRework.modalFields,
          pendingRework.nextStatus,
          reason,
          pendingRework.dueDateDetails,
        )
        if (ok) setPendingRework(null)
      } else {
        const ok = await applyStatusMove(pendingRework.valve, pendingRework.nextStatus, {
          reworkReason: reason,
          dueDateDetails: pendingRework.dueDateDetails,
          ...(pendingRework.dueDateDetails
            ? { nextDueDate: pendingRework.nextDueDate ?? null }
            : {}),
        })
        if (ok) setPendingRework(null)
      }
    } finally {
      setSavingRework(false)
    }
  }

  const confirmResumeDueDate = async (payload: DueDateChangeSavePayload) => {
    if (!pendingResumeDueDate) return
    const details: DueDateChangeDetails = {
      reasonCode: payload.reasonCode,
      otherText: payload.otherText,
      comments: payload.comments,
      customerNotified: payload.customerNotified,
    }
    setSavingResumeDueDate(true)
    try {
      if (pendingResumeDueDate.mode === 'modal-save' && pendingResumeDueDate.modalFields) {
        const fields: JobCardSaveFields = {
          ...pendingResumeDueDate.modalFields,
          dueDate: payload.nextDueDate,
        }
        if (
          isBackwardStatusMove(
            pendingResumeDueDate.valve.status,
            pendingResumeDueDate.nextStatus,
            workflow.key,
          )
        ) {
          setPendingResumeDueDate(null)
          setPendingRework({
            valve: pendingResumeDueDate.valve,
            nextStatus: pendingResumeDueDate.nextStatus,
            mode: 'modal-save',
            modalFields: fields,
            dueDateDetails: details,
          })
          return
        }
        const ok = await applyModalSave(
          pendingResumeDueDate.valve,
          fields,
          pendingResumeDueDate.nextStatus,
          undefined,
          details,
        )
        if (ok) setPendingResumeDueDate(null)
      } else {
        if (
          isBackwardStatusMove(
            pendingResumeDueDate.valve.status,
            pendingResumeDueDate.nextStatus,
            workflow.key,
          )
        ) {
          setPendingResumeDueDate(null)
          setPendingRework({
            valve: pendingResumeDueDate.valve,
            nextStatus: pendingResumeDueDate.nextStatus,
            mode: 'status-only',
            dueDateDetails: details,
            nextDueDate: payload.nextDueDate,
          })
          return
        }
        const ok = await applyStatusMove(pendingResumeDueDate.valve, pendingResumeDueDate.nextStatus, {
          nextDueDate: payload.nextDueDate,
          dueDateDetails: details,
        })
        if (ok) setPendingResumeDueDate(null)
      }
    } finally {
      setSavingResumeDueDate(false)
    }
  }

  const confirmJobCardDueDate = async (payload: DueDateChangeSavePayload) => {
    if (!pendingJobCardDueDate) return
    const details: DueDateChangeDetails = {
      reasonCode: payload.reasonCode,
      otherText: payload.otherText,
      comments: payload.comments,
      customerNotified: payload.customerNotified,
    }
    const fields: JobCardSaveFields = {
      ...pendingJobCardDueDate.fields,
      dueDate: payload.nextDueDate,
    }
    setSavingDueDate(true)
    try {
      if (
        isBackwardStatusMove(
          pendingJobCardDueDate.valve.status,
          pendingJobCardDueDate.nextStatus,
          workflow.key,
        )
      ) {
        setPendingJobCardDueDate(null)
        setPendingRework({
          valve: pendingJobCardDueDate.valve,
          nextStatus: pendingJobCardDueDate.nextStatus,
          mode: 'modal-save',
          modalFields: fields,
          dueDateDetails: details,
        })
        return
      }
      const ok = await applyModalSave(
        pendingJobCardDueDate.valve,
        fields,
        pendingJobCardDueDate.nextStatus,
        undefined,
        details,
      )
      if (ok) setPendingJobCardDueDate(null)
    } finally {
      setSavingDueDate(false)
    }
  }

  const exportListCsv = () => {
    if (!tableRows.length) return
    const dueOrClosedHeader = viewingCompletedValves ? 'Date completed' : 'Due date'
    const header = [
      'Valve ID',
      'Customer',
      'Cell',
      'Size',
      'Class',
      'Turnaround',
      'Status',
      'Techs',
      dueOrClosedHeader,
      'Description',
      'Notes',
      'Job type',
      'Priority',
    ]
    const lines = tableRows.map((valve) => {
      const dueOrClosed = viewingCompletedValves
        ? valve.date_closed ?? ''
        : dueDateLabel(valve.due_date) ?? ''
      const overdueSuffix =
        !viewingCompletedValves && isDeliveryOverdue(valve) && dueOrClosed ? ' (Overdue)' : ''
      return [
        valve.valve_id,
        valve.customer ?? '',
        valve.cell ?? '',
        valve.size ?? '',
        valve.pressure_class ?? '',
        isTurnaroundValve(valve) ? 'Yes' : '',
        displayJobStatus(valve) || valve.status || '',
        technicianLabelForValve(valve),
        `${dueOrClosed}${overdueSuffix}`,
        valve.description ?? '',
        valve.notes ?? '',
        normalizeJobType(valve.job_type),
        priorityIds.has(valve.valve_id) ? 'Yes' : '',
      ]
        .map((value) => `"${String(value).replaceAll('"', '""')}"`)
        .join(',')
    })
    const csv = [header.join(','), ...lines].join('\n')
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    const scopeSlug = viewingCompletedValves ? 'closed' : scopeFilter
    a.download = `job-board-list-${scopeSlug}-${new Date().toISOString().slice(0, 10)}.csv`
    a.click()
    URL.revokeObjectURL(url)
  }

  const togglePriority = async (valve: Valve) => {
    if (!canWrite) {
      showToast(permissionDeniedReason('shopWrite'))
      return
    }
    if (blockSharedShopDeletes()) {
      showToast(SHARED_SHOP_DELETE_BLOCKED_MESSAGE)
      return
    }
    const currentlyPriority = priorityIds.has(valve.valve_id)
    if (currentlyPriority) {
      const { error } = await supabase.from('priority_queue').delete().eq('valve_id', valve.valve_id)
      if (error) {
        showToast(`Could not remove ${valve.valve_id} from priority`)
        return
      }
      setPriorityQueueIds((prev) => prev.filter((id) => id !== valve.valve_id))
      showToast(`${valve.valve_id} removed from priority`)
      return
    }

    if (!isEligiblePriorityValve(valve)) {
      showToast('Only in-process active jobs can be added to priority')
      return
    }

    const { error } = await supabase.from('priority_queue').insert({ valve_id: valve.valve_id })
    if (error) {
      showToast(`Could not add ${valve.valve_id} to priority`)
      return
    }
    setPriorityQueueIds((prev) => [...prev, valve.valve_id])
    showToast(`${valve.valve_id} added to priority`)
  }

  const [savingPriorityOrder, setSavingPriorityOrder] = useState(false)

  const movePriorityInQueue = useCallback(
    async (valveId: string, direction: 'top' | 'up' | 'down') => {
      if (!canWrite) {
        showToast(permissionDeniedReason('shopWrite'))
        return
      }
      const reordered = reorderPriorityQueueIds(priorityQueueIds, valveId, direction)
      if (!reordered) return

      const previous = priorityQueueIds
      setPriorityQueueIds(reordered)
      setSavingPriorityOrder(true)
      const { error } = await persistPriorityQueueOrder(previous, reordered)
      setSavingPriorityOrder(false)

      if (error) {
        setPriorityQueueIds(previous)
        showToast('Could not reorder priorities')
        return
      }
      showToast('Priority order updated')
    },
    [canWrite, priorityQueueIds, showToast],
  )

  const moveRestInList = useCallback(
    (valveId: string, direction: 'top' | 'up' | 'down') => {
      if (!canWrite) {
        showToast(permissionDeniedReason('shopWrite'))
        return
      }
      if (priorityIds.has(valveId)) return

      const visibleRestIds = tableRows
        .filter((row) => !priorityIds.has(row.valve_id))
        .map((row) => row.valve_id)
      const index = visibleRestIds.indexOf(valveId)
      if (index < 0) return

      const hasPriorityAbove = tableRows.some((row) => priorityIds.has(row.valve_id))

      if (direction === 'top') {
        if (hasPriorityAbove) {
          showToast('Add it to the priority list before moving it above priority jobs.')
          return
        }
        if (index === 0) return
        const nextVisible = [valveId, ...visibleRestIds.filter((id) => id !== valveId)]
        setListRestOrder((prev) => applyVisibleRestReorder(prev, visibleRestIds, nextVisible))
        return
      }

      if (direction === 'up' && index === 0) {
        if (hasPriorityAbove) {
          showToast('Add it to the priority list before moving it above priority jobs.')
        }
        return
      }

      const nextVisible = reorderListIds(visibleRestIds, valveId, direction)
      if (!nextVisible) return
      setListRestOrder((prev) => applyVisibleRestReorder(prev, visibleRestIds, nextVisible))
    },
    [canWrite, priorityIds, tableRows, showToast],
  )

  const moveListRow = useCallback(
    (valveId: string, direction: 'top' | 'up' | 'down') => {
      if (listSort !== 'default' || listColumnSort.column !== 'default') {
        showToast('Switch Sort to Default (priority) to reorder the list')
        return
      }
      if (priorityIds.has(valveId)) {
        void movePriorityInQueue(valveId, direction)
        return
      }
      moveRestInList(valveId, direction)
    },
    [listSort, listColumnSort.column, priorityIds, movePriorityInQueue, moveRestInList, showToast],
  )

  const isValveInPhase = (valve: Valve, phaseKey: PhaseKey) => {
    const status = displayJobStatus(valve)
    if (phaseKey === 'done') return DONE_STATUSES.has(status)
    const phase = PHASES.find((item) => item.key === phaseKey)
    return phase ? phase.statuses.has(status) : false
  }

  const hasWorkOrderSearch = Boolean(selectedWorkOrder || workOrderQuery.trim())
  const hasListTopSearch = Boolean(
    selectedWorkOrder || workOrderQuery.trim() || customerQuery.trim() || descriptionQuery.trim(),
  )

  const workOrderSearchMatches = useMemo(() => {
    if (!hasWorkOrderSearch) return [] as Valve[]
    return valves.filter((valve) =>
      valveMatchesWorkOrderFilter(valve, workOrderQuery, selectedWorkOrder),
    )
  }, [hasWorkOrderSearch, valves, workOrderQuery, selectedWorkOrder])

  const workOrderSearchStatus = useMemo(() => {
    if (!hasWorkOrderSearch) return null
    const total = workOrderSearchMatches.length
    if (total === 0) {
      return `No jobs match “${selectedWorkOrder || workOrderQuery.trim()}”.`
    }
    const closedCount = workOrderSearchMatches.filter((v) => isClosedWorkOrder(v)).length
    if (closedCount === total) {
      return `Found ${total} closed job${total === 1 ? '' : 's'} — open from search or switch list view to Closed.`
    }
    if (closedCount > 0) {
      return `Found ${total} job${total === 1 ? '' : 's'} (${closedCount} closed). Closed matches are in list view → Closed.`
    }
    return `Found ${total} active job${total === 1 ? '' : 's'}.`
  }, [hasWorkOrderSearch, workOrderSearchMatches, selectedWorkOrder, workOrderQuery])

  const baseItemsForPhase = useCallback(
    (phaseKey: PhaseKey) => {
      if (phaseKey !== 'done') {
        return activeNonTerminal.filter((valve) => isValveInPhase(valve, phaseKey))
      }
      if (hasListTopSearch) {
        return valves.filter((v) => DONE_STATUSES.has(displayJobStatus(v)))
      }
      return warehouseRtsColumnItems
    },
    [activeNonTerminal, warehouseRtsColumnItems, hasListTopSearch, valves, DONE_STATUSES, PHASES],
  )

  const itemsForPhase = useCallback(
    (phaseKey: PhaseKey) => {
      let base = baseItemsForPhase(phaseKey).filter((valve) =>
        valveMatchesWorkOrderFilter(valve, workOrderQuery, selectedWorkOrder),
      )
      if (customerQuery.trim()) {
        base = base.filter((valve) => valveMatchesCustomerSearch(valve, customerQuery))
      }
      if (descriptionQuery.trim()) {
        base = base.filter((valve) => valveMatchesDescriptionSearch(valve, descriptionQuery))
      }

      if (listSort !== 'default') {
        return sortValves(base)
      }

      const orderIds = phaseOrder[phaseKey]
      if (!orderIds.length) {
        return sortValves(base)
      }

      const byId = new Map(base.map((valve) => [valve.id, valve]))
      const ordered: Valve[] = []
      for (const id of orderIds) {
        const valve = byId.get(id)
        if (valve) {
          ordered.push(valve)
          byId.delete(id)
        }
      }
      const rest = sortValves([...byId.values()])
      return [...ordered, ...rest]
    },
    [baseItemsForPhase, phaseOrder, workOrderQuery, selectedWorkOrder, customerQuery, listSort, sortValves, descriptionQuery],
  )

  const placeInPhaseOrder = useCallback(
    (phaseKey: PhaseKey, draggedId: number, targetId: number | null) => {
      const orderedIds = itemsForPhase(phaseKey).map((item) => item.id)
      if (!orderedIds.includes(draggedId)) return
      const withoutDragged = orderedIds.filter((id) => id !== draggedId)
      const targetIndex = targetId == null ? withoutDragged.length : withoutDragged.indexOf(targetId)
      const insertAt = targetIndex < 0 ? withoutDragged.length : targetIndex
      const currentIndex = orderedIds.indexOf(draggedId)
      const normalizedCurrentIndex = currentIndex > insertAt ? currentIndex : currentIndex - 1
      if (normalizedCurrentIndex === insertAt) return
      withoutDragged.splice(insertAt, 0, draggedId)

      setPhaseOrder((prev) => ({ ...prev, [phaseKey]: withoutDragged }))
    },
    [itemsForPhase],
  )

  const moveCardInPhase = useCallback(
    (phaseKey: PhaseKey, valveId: number, direction: 'top' | 'up' | 'down') => {
      const items = itemsForPhase(phaseKey)
      const index = items.findIndex((item) => item.id === valveId)
      if (index < 0) return

      if (direction === 'top') {
        if (index === 0) return
        placeInPhaseOrder(phaseKey, valveId, items[0].id)
        return
      }

      if (direction === 'up') {
        if (index === 0) return
        placeInPhaseOrder(phaseKey, valveId, items[index - 1].id)
        return
      }

      if (index >= items.length - 1) return
      const targetId = index + 2 < items.length ? items[index + 2].id : null
      placeInPhaseOrder(phaseKey, valveId, targetId)
    },
    [itemsForPhase, placeInPhaseOrder],
  )

  const moveValveToStatus = async (valve: Valve, nextStatus: string) => {
    if (!canWrite) {
      showToast(permissionDeniedReason('shopWrite'))
      return
    }
    if (!nextStatus || valve.status === nextStatus) return
    if (requiresDueDateUpdateWhenLeavingOtdPause(valve.status, nextStatus)) {
      setPendingResumeDueDate({ valve, nextStatus, mode: 'status-only' })
      return
    }
    if (isBackwardStatusMove(valve.status, nextStatus, workflow.key)) {
      setPendingRework({ valve, nextStatus, mode: 'status-only' })
      return
    }
    await applyStatusMove(valve, nextStatus)
  }

  const quickMarkArrived = async (valve: Valve) => {
    if (!canWrite) {
      showToast(permissionDeniedReason('shopWrite'))
      return
    }
    if (valve.status !== 'Not Arrived') return
    await moveValveToStatus(valve, 'Arrived - Not Started')
  }

  useEffect(() => {
    if (loading || valves.length === 0) return

    setPhaseOrder((prev) => {
      const next: PhaseOrder = {
        incoming: [],
        'in-shop': [],
        testing: [],
        waiting: [],
        done: [],
      }
      let changed = false

      for (const phase of PHASES) {
        const key = phase.key
        const idsInPhase = new Set(baseItemsForPhase(key).map((item) => item.id))
        const filtered = prev[key].filter((id) => idsInPhase.has(id))
        const known = new Set(filtered)
        const appended = baseItemsForPhase(key)
          .filter((item) => !known.has(item.id))
          .sort(compareValvesForDisplay)
          .map((item) => item.id)
        const merged = [...filtered, ...appended]

        if (
          merged.length !== prev[key].length ||
          merged.some((id, index) => id !== prev[key][index])
        ) {
          changed = true
        }
        next[key] = merged
      }

      return changed ? next : prev
    })
  }, [valves, baseItemsForPhase, compareValvesForDisplay, loading, PHASES])

  useEffect(() => {
    if (loading) return
    window.localStorage.setItem(ORDER_STORAGE_KEY, JSON.stringify(phaseOrder))
  }, [phaseOrder, loading])

  return (
    <section className="job-board-page">
      {!isDedicatedDetailRoute ? (
        <div className="page-header">
          <h2>Job Board</h2>
          <div className="page-header-actions">
            {can(role, 'createJob') ? (
              <Link to="/new-job" className="button-primary job-board-new-job-link">
                New job <kbd className="job-board-shortcut-kbd">N</kbd>
              </Link>
            ) : (
              <span className="button-primary job-board-new-job-link nav-item-disabled" title="Only Admin and Manager can create jobs" aria-disabled="true">
                New job
              </span>
            )}
            <div className="tabs">
              <button className={`tab ${tab === 'kanban' ? 'active' : ''}`} onClick={() => setTab('kanban')}>
                Kanban board
              </button>
              <button className={`tab ${tab === 'list' ? 'active' : ''}`} onClick={() => setTab('list')}>
                List view
              </button>
              <Link to="/calendar" className="tab">
                Calendar
              </Link>
              <Link to="/shop-tv" className="tab">
                TV board
              </Link>
            </div>
          </div>
        </div>
      ) : null}

      {loading ? <div className="loading">Loading valves...</div> : null}

      {!isDedicatedDetailRoute && !loading ? (
        <WorkOrderFilterBar
          valves={valves}
          query={workOrderQuery}
          customerQuery={customerQuery}
          descriptionQuery={descriptionQuery}
          selectedValveId={selectedWorkOrder}
          sort={listSort}
          statusMessage={tab === 'kanban' ? workOrderSearchStatus : null}
          onQueryChange={setWorkOrderQuery}
          onCustomerQueryChange={setCustomerQuery}
          onDescriptionQueryChange={setDescriptionQuery}
          onSelect={(valve) => {
            setSelectedWorkOrder(valve.valve_id)
            setWorkOrderQuery(valve.valve_id)
            openModal(valve)
            if (isClosedWorkOrder(valve) && tab === 'list' && scopeFilter !== 'closed') {
              setListScope('closed')
            }
          }}
          onClear={() => setSelectedWorkOrder('')}
          onSortChange={setListSort}
        />
      ) : null}

      {!isDedicatedDetailRoute && tab === 'kanban' ? (
        <>
        <p className="kanban-reorder-hint">
          Click a card to open and edit job details. Use ⇈ ↑ ↓ on each card to set priority within a column.
          {canCopyJobs ? ' Use ⧉ to copy a card to a new job.' : ''}
        </p>
        <div className="kanban-grid">
          {PHASES.map((phase) => {
            const items = itemsForPhase(phase.key)
            return (
              <div key={phase.key} className="kanban-column">
                <div className={`phase-header ${phase.className}`}>
                  <span>{phase.title}</span>
                  <span className="count-badge">{items.length}</span>
                </div>
                <div className="column-cards">
                  {items.map((valve, index) => (
                    <KanbanJobCard
                      key={valve.id}
                      valve={valve}
                      techIds={technicianIdsForValve(valve)}
                      phaseKey={phase.key}
                      statusOrder={STATUS_ORDER}
                      priorityIds={priorityIds}
                      attachmentCounts={attachmentCounts}
                      outsourcedSummaries={outsourcedSummaries}
                      itpSummaries={itpSummaries}
                      techniciansById={techniciansById}
                      onOpen={openModal}
                      onStatusChange={moveValveToStatus}
                      onEditDueDate={openDueDateEditor}
                      onQuickReceive={quickMarkArrived}
                      canMoveToTop={index > 0}
                      canMoveUp={index > 0}
                      canMoveDown={index < items.length - 1}
                      onMoveToTop={() => moveCardInPhase(phase.key, valve.id, 'top')}
                      onMoveUp={() => moveCardInPhase(phase.key, valve.id, 'up')}
                      onMoveDown={() => moveCardInPhase(phase.key, valve.id, 'down')}
                      canCopy={canCopyJobs}
                      onCopy={setCopySourceValve}
                      onOpenPcms={setPcmsValve}
                      canWrite={canWrite}
                      itpBypassActive={itpBypassIds.has(valve.id)}
                      onBypassItp={handleBypassItpGate}
                    />
                  ))}
                </div>
              </div>
            )
          })}
        </div>
        </>
      ) : !isDedicatedDetailRoute ? (
        <div className="list-view">
          <div className="filters list-view-scope">
            {viewingCompletedValves ? (
              <span className="list-view-scope-label">Closed valves</span>
            ) : (
              <select value={scopeFilter} onChange={(e) => setListScope(e.target.value as ScopeFilter)}>
                <option value="all">All active work</option>
                <option value="on-order">On order (all active)</option>
                <option value="in-process">In process</option>
                <option value="on-hold">On hold</option>
                <option value="waiting-on-arrival">Waiting on arrival</option>
                <option value="ready-to-ship">Ready to ship</option>
                <option value="not-arrived">Not arrived (shop status)</option>
              </select>
            )}
            <button
              type="button"
              className="button-secondary list-clear-filters"
              onClick={() => {
                setColumnFilters(emptyColumnFilters())
                setListColumnSort({ column: 'default', direction: 'asc' })
                setWorkOrderQuery('')
                setSelectedWorkOrder('')
                setCustomerQuery('')
                setDescriptionQuery('')
                setSearchParams((prev) => {
                  const next = new URLSearchParams(prev)
                  next.delete('cell')
                  return next
                })
              }}
              disabled={
                activeColumnFilterCount === 0 &&
                listColumnSort.column === 'default' &&
                !descriptionQuery.trim() &&
                !customerQuery.trim() &&
                !workOrderQuery.trim() &&
                !selectedWorkOrder
              }
            >
              {activeColumnFilterCount > 0
                ? `Clear ${activeColumnFilterCount} filter${activeColumnFilterCount === 1 ? '' : 's'}`
                : 'Clear filters'}
            </button>
            <span className="list-view-scope-spacer" aria-hidden="true" />
            <span className="list-view-count">
              {viewingCompletedValves
                ? tableRows.length === 0
                  ? '0 rows'
                  : `${closedRangeStart}–${closedRangeEnd} of ${tableRows.length}`
                : `${tableRows.length} row${tableRows.length === 1 ? '' : 's'}`}
            </span>
            {viewingCompletedValves && tableRows.length > CLOSED_VALVES_PAGE_SIZE ? (
              <span className="list-view-pager list-view-pager--inline">
                <button
                  type="button"
                  className="button-secondary"
                  disabled={safeClosedPage <= 1}
                  onClick={() => setClosedPage((page) => Math.max(1, page - 1))}
                >
                  Previous
                </button>
                <button
                  type="button"
                  className="button-secondary"
                  disabled={safeClosedPage >= closedPageCount}
                  onClick={() => setClosedPage((page) => Math.min(closedPageCount, page + 1))}
                >
                  Next 25
                </button>
              </span>
            ) : null}
            <button
              type="button"
              className="button-secondary"
              onClick={exportListCsv}
              disabled={tableRows.length === 0}
            >
              Export CSV
            </button>
            <button
              type="button"
              className={`button-secondary list-view-classic-toggle ${listClassicView ? 'active' : ''}`}
              onClick={() => setListClassicView((on) => !on)}
            >
              {listClassicView ? 'Dropdown view' : 'Classic view'}
            </button>
            <button
              type="button"
              className={`button-secondary list-view-completed-toggle ${viewingCompletedValves ? 'active' : ''}`}
              onClick={toggleCompletedValvesView}
            >
              {viewingCompletedValves ? 'Active valves' : 'Closed valves'}
            </button>
          </div>
          {viewingCompletedValves ? (
            <p className="list-view-completed-hint">
              Newest closed jobs first, {CLOSED_VALVES_PAGE_SIZE} at a time. Includes Completed, Junked, and Replaced.
              Search or use a column filter to find older jobs. Open a card to change status if one was marked by
              mistake.
            </p>
          ) : (
            <p className="list-view-priority-hint">
              Search by work order, customer, or description above — matching closed jobs are included automatically.
              Use the filter icon on any column for exact filters. Sort by <strong>Default (priority)</strong> to
              reorder. Priority jobs stay on top — use ⇈ ↑ ↓ on any row. Non-priority jobs cannot move above the
              priority list (you&apos;ll be asked to add them first). Your list order is saved until you change it.
            </p>
          )}
          <div className="table-wrap list-table-wrap">
            <table className={`list-view-table${listClassicView ? ' list-view-table--classic' : ''}`}>
              <thead>
                <tr className="list-filter-row">
                  {LIST_FILTER_COLUMNS.map(({ key, label }) => (
                    <th key={key}>
                      <div className="list-col-header">
                        <button
                          type="button"
                          className={`list-col-sort-btn ${
                            listColumnSort.column === key ? `sorted-${listColumnSort.direction}` : ''
                          }`}
                          onClick={() => toggleColumnSort(key)}
                          aria-label={`Sort by ${label}`}
                        >
                          <span className="list-col-label">
                            {key === 'due_date' && viewingCompletedValves ? 'Date completed' : label}
                          </span>
                          <span className="list-col-sort-indicator" aria-hidden="true">
                            {listColumnSort.column === key
                              ? listColumnSort.direction === 'asc'
                                ? '↑'
                                : '↓'
                              : '↕'}
                          </span>
                        </button>
                        {key === 'status' ? (
                          <ColumnFilterStatusChecklist
                            label={label}
                            valves={scopeBaseValves}
                            filter={columnFilters[key]}
                            onChange={(next) => setColumnFilter(key, next)}
                          />
                        ) : (
                          <ColumnFilterCombobox
                            column={key}
                            label={label}
                            valves={key === 'valve_id' ? valves : scopeBaseValves}
                            filter={columnFilters[key]}
                            context={listColumnContext}
                            onChange={(next) => setColumnFilter(key, next)}
                          />
                        )}
                      </div>
                    </th>
                  ))}
                  <th className="list-col-actions">Actions</th>
                </tr>
              </thead>
              <tbody>
                {visibleTableRows.map((valve) => {
                  const priorityIndex = priorityQueueIds.indexOf(valve.valve_id)
                  const inPriorityQueue = priorityIndex >= 0
                  const visibleRestIds = tableRows
                    .filter((row) => priorityQueueIds.indexOf(row.valve_id) < 0)
                    .map((row) => row.valve_id)
                  const restIndex = visibleRestIds.indexOf(valve.valve_id)
                  const canMoveUp = inPriorityQueue ? priorityIndex > 0 : restIndex > 0
                  const canMoveDown = inPriorityQueue
                    ? priorityIndex >= 0 && priorityIndex < priorityQueueIds.length - 1
                    : restIndex >= 0 && restIndex < visibleRestIds.length - 1
                  const usingCustomOrder = listSort === 'default' && listColumnSort.column === 'default'
                  const jobType = normalizeJobType(valve.job_type ?? '')
                  const showListEditors = canWrite && !listClassicView
                  const allowNaSizeAndClass =
                    !isValveRelatedJobType(jobType) ||
                    (isValveRelatedJobType(jobType) && /actuator/i.test((valve.valve_type ?? '').trim()))
                  const cellOptions = lookupOptionsWithCurrent(lookupOptions.finish_cell, valve.cell)
                  const sizeOptions = lookupOptionsWithCurrent(lookupOptions.valve_size, valve.size)
                  const classOptions = lookupOptionsWithCurrent(
                    lookupOptions.pressure_class,
                    valve.pressure_class,
                  )
                  return (
                  <tr
                    key={valve.id}
                    className={inPriorityQueue ? 'list-view-row-priority' : undefined}
                    onClick={() => openModal(valve)}
                  >
                    <td>{valve.valve_id}</td>
                    <td>{valve.customer ?? '-'}</td>
                    <td onClick={(e) => e.stopPropagation()}>
                      {showListEditors ? (
                        <select
                          className="report-inline-select"
                          value={(valve.cell ?? '').trim()}
                          disabled={savingListField === `${valve.id}:cell`}
                          aria-label={`${workflow.workCellLabel} for ${valve.valve_id}`}
                          onChange={(e) => void saveListLookupField(valve, 'cell', e.target.value)}
                        >
                          <option value="">—</option>
                          {cellOptions.map((opt) => (
                            <option key={opt} value={opt}>
                              {opt}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <FinishCellBadge cell={valve.cell} />
                      )}
                    </td>
                    <td onClick={(e) => e.stopPropagation()}>
                      {showListEditors ? (
                        <select
                          className="report-inline-select"
                          value={(valve.size ?? '').trim()}
                          disabled={savingListField === `${valve.id}:size`}
                          aria-label={`Size for ${valve.valve_id}`}
                          onChange={(e) => void saveListLookupField(valve, 'size', e.target.value)}
                        >
                          <option value="">—</option>
                          {allowNaSizeAndClass ? <option value="N/A">N/A</option> : null}
                          {sizeOptions.map((opt) => (
                            <option key={opt} value={opt}>
                              {opt}
                            </option>
                          ))}
                        </select>
                      ) : (
                        (valve.size ?? '-')
                      )}
                    </td>
                    <td onClick={(e) => e.stopPropagation()}>
                      {showListEditors ? (
                        <select
                          className="report-inline-select"
                          value={(valve.pressure_class ?? '').trim()}
                          disabled={savingListField === `${valve.id}:pressure_class`}
                          aria-label={`Class for ${valve.valve_id}`}
                          onChange={(e) =>
                            void saveListLookupField(valve, 'pressure_class', e.target.value)
                          }
                        >
                          <option value="">—</option>
                          {allowNaSizeAndClass ? <option value="N/A">N/A</option> : null}
                          {classOptions.map((opt) => (
                            <option key={opt} value={opt}>
                              {opt}
                            </option>
                          ))}
                        </select>
                      ) : (
                        (valve.pressure_class ?? '—')
                      )}
                    </td>
                    <td onClick={(e) => e.stopPropagation()}>
                      {showListEditors ? (
                        <select
                          className="report-inline-select"
                          value={isTurnaroundValve(valve) ? 'yes' : 'no'}
                          disabled={savingListField === `${valve.id}:is_turnaround`}
                          aria-label={`Turnaround for ${valve.valve_id}`}
                          onChange={(e) => void saveListTurnaround(valve, e.target.value === 'yes')}
                        >
                          <option value="no">—</option>
                          <option value="yes">Yes</option>
                        </select>
                      ) : isTurnaroundValve(valve) ? (
                        'Yes'
                      ) : (
                        '—'
                      )}
                    </td>
                    <td onClick={(e) => e.stopPropagation()}>
                      {showListEditors && !viewingCompletedValves ? (
                        <div className="list-status-cell">
                          <select
                            className="report-inline-select"
                            value={valve.status}
                            aria-label={`Status for ${valve.valve_id}`}
                            onChange={(e) => void moveValveToStatus(valve, e.target.value)}
                          >
                            {STATUS_ORDER.map((status) => (
                              <option key={status} value={status}>
                                {status}
                              </option>
                            ))}
                            {!(STATUS_ORDER as readonly string[]).includes(valve.status) && valve.status ? (
                              <option value={valve.status}>{valve.status}</option>
                            ) : null}
                          </select>
                          <JobTestBadges
                            valve={valve}
                            className="job-card-test-flags list-status-test-flags"
                          />
                        </div>
                      ) : (
                        <div className="list-status-cell">
                          <StatusBadge status={valve.status} />
                          <JobTestBadges
                            valve={valve}
                            className="job-card-test-flags list-status-test-flags"
                          />
                        </div>
                      )}
                    </td>
                    <td onClick={(e) => e.stopPropagation()}>
                      {showListEditors ? (
                        <div className="job-list-techs">
                          {technicianIdsForValve(valve).map((techId) => {
                            const tech = techniciansById.get(techId)
                            if (!tech) return null
                            return (
                              <span key={techId} className="job-list-tech-chip">
                                <span className="job-list-tech-chip-name">{tech.name}</span>
                                <button
                                  type="button"
                                  className="job-list-tech-chip-remove"
                                  aria-label={`Remove ${tech.name}`}
                                  disabled={savingListField === `${valve.id}:techs`}
                                  onClick={() =>
                                    void saveListTechnicians(
                                      valve,
                                      technicianIdsForValve(valve).filter((id) => id !== techId),
                                    )
                                  }
                                >
                                  ×
                                </button>
                              </span>
                            )
                          })}
                          <select
                            className="report-inline-select job-list-tech-add"
                            value=""
                            disabled={savingListField === `${valve.id}:techs`}
                            aria-label={`Assign technician for ${valve.valve_id}`}
                            onChange={(e) => {
                              const nextId = Number.parseInt(e.target.value, 10)
                              if (!Number.isFinite(nextId) || nextId <= 0) return
                              const current = technicianIdsForValve(valve)
                              if (current.includes(nextId)) return
                              void saveListTechnicians(valve, [...current, nextId])
                            }}
                          >
                            <option value="">Assign…</option>
                            {activeTechnicians
                              .filter((t) => !technicianIdsForValve(valve).includes(t.id))
                              .map((t) => (
                                <option key={t.id} value={t.id}>
                                  {t.name}
                                </option>
                              ))}
                          </select>
                        </div>
                      ) : technicianIdsForValve(valve).length > 0 ? (
                        <TechnicianAvatars ids={technicianIdsForValve(valve)} byId={techniciansById} />
                      ) : (
                        <span className="job-muted">—</span>
                      )}
                    </td>
                    <td onClick={(e) => e.stopPropagation()}>
                      {viewingCompletedValves || isClosedWorkOrder(valve) ? (
                        <span title={valve.status === 'Completed' ? 'Date completed' : 'Date closed'}>
                          {valve.date_closed ?? '—'}
                        </span>
                      ) : showListEditors ? (
                        <button
                          type="button"
                          className="job-list-due-date-button"
                          onClick={(e) => {
                            e.stopPropagation()
                            openDueDateEditor(valve)
                          }}
                        >
                          {dueDateLabel(valve.due_date) ? (
                            <span className={isDeliveryOverdue(valve) ? 'due-date-overdue' : 'due-date-ok'}>
                              {dueDateLabel(valve.due_date)}
                              {isDeliveryOverdue(valve) ? ' (Overdue)' : ''}
                            </span>
                          ) : (
                            <span className="job-card-due-date-empty">Set due date</span>
                          )}
                        </button>
                      ) : (
                        <span className={isDeliveryOverdue(valve) ? 'due-date-overdue' : undefined}>
                          {dueDateLabel(valve.due_date) || '—'}
                        </span>
                      )}
                    </td>
                    <td className="table-cell-clamp" onClick={(e) => e.stopPropagation()}>
                      {showListEditors ? (
                        <input
                          type="text"
                          className="job-list-inline-input"
                          defaultValue={valve.description ?? ''}
                          key={`${valve.id}:description:${valve.description ?? ''}`}
                          disabled={savingListField === `${valve.id}:description`}
                          aria-label={`Description for ${valve.valve_id}`}
                          placeholder="—"
                          onBlur={(e) => void saveListTextField(valve, 'description', e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                          }}
                        />
                      ) : (
                        (valve.description ?? '-')
                      )}
                    </td>
                    <td className="table-cell-clamp" onClick={(e) => e.stopPropagation()}>
                      {showListEditors ? (
                        <input
                          type="text"
                          className="job-list-inline-input"
                          defaultValue={valve.notes ?? ''}
                          key={`${valve.id}:notes:${valve.notes ?? ''}`}
                          disabled={savingListField === `${valve.id}:notes`}
                          aria-label={`Notes for ${valve.valve_id}`}
                          placeholder="—"
                          onBlur={(e) => void saveListTextField(valve, 'notes', e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                          }}
                        />
                      ) : (
                        (valve.notes ?? '-')
                      )}
                    </td>
                    <td className="list-col-actions-cell" onClick={(e) => e.stopPropagation()}>
                      {viewingCompletedValves ? (
                        <button
                          type="button"
                          className="job-list-quick-action"
                          onClick={() => openModal(valve)}
                        >
                          Open card
                        </button>
                      ) : canWrite ? (
                        <div className="job-list-priority-actions">
                          <span className="job-list-priority-label">
                            {inPriorityQueue ? 'Priority' : 'Order'}
                          </span>
                          <div className="job-card-reorder-buttons">
                            <button
                              type="button"
                              className="job-card-reorder-btn job-card-reorder-btn--top"
                              title={
                                inPriorityQueue
                                  ? 'Move to top of priority'
                                  : 'Requires priority list — blocked above priority jobs'
                              }
                              aria-label={`Move ${valve.valve_id} to top`}
                              disabled={savingPriorityOrder || !usingCustomOrder}
                              onClick={() => moveListRow(valve.valve_id, 'top')}
                            >
                              ⇈
                            </button>
                            <button
                              type="button"
                              className="job-card-reorder-btn"
                              title={
                                inPriorityQueue
                                  ? 'Move up in priority'
                                  : canMoveUp
                                    ? 'Move up in list'
                                    : 'Add to the priority list to move above priority jobs'
                              }
                              aria-label={`Move ${valve.valve_id} up`}
                              disabled={savingPriorityOrder || !usingCustomOrder || (inPriorityQueue && !canMoveUp)}
                              onClick={() => moveListRow(valve.valve_id, 'up')}
                            >
                              ↑
                            </button>
                            <button
                              type="button"
                              className="job-card-reorder-btn"
                              title="Move down"
                              aria-label={`Move ${valve.valve_id} down`}
                              disabled={savingPriorityOrder || !usingCustomOrder || !canMoveDown}
                              onClick={() => moveListRow(valve.valve_id, 'down')}
                            >
                              ↓
                            </button>
                          </div>
                          {inPriorityQueue ? (
                            <button
                              type="button"
                              className="job-list-priority-remove"
                              disabled={savingPriorityOrder}
                              onClick={() => void togglePriority(valve)}
                            >
                              Remove
                            </button>
                          ) : null}
                          {!inPriorityQueue && isEligiblePriorityValve(valve) ? (
                            <button
                              type="button"
                              className="job-list-quick-action"
                              onClick={() => void togglePriority(valve)}
                            >
                              Add priority
                            </button>
                          ) : null}
                          {!inPriorityQueue &&
                          !isEligiblePriorityValve(valve) &&
                          displayJobStatus(valve) === 'Not Arrived' ? (
                            <button
                              type="button"
                              className="job-list-quick-action"
                              onClick={() => void quickMarkArrived(valve)}
                            >
                              Mark arrived
                            </button>
                          ) : null}
                        </div>
                      ) : (
                        '—'
                      )}
                    </td>
                  </tr>
                )})}
              </tbody>
            </table>
          </div>
          {viewingCompletedValves && tableRows.length > CLOSED_VALVES_PAGE_SIZE ? (
            <div className="list-view-pager">
              <button
                type="button"
                className="button-secondary"
                disabled={safeClosedPage <= 1}
                onClick={() => setClosedPage((page) => Math.max(1, page - 1))}
              >
                Previous
              </button>
              <span>
                Page {safeClosedPage} of {closedPageCount}
              </span>
              <button
                type="button"
                className="button-secondary"
                disabled={safeClosedPage >= closedPageCount}
                onClick={() => setClosedPage((page) => Math.min(closedPageCount, page + 1))}
              >
                Next 25
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {pendingResumeDueDate ? (
        <DueDateChangeModal
          valve={pendingResumeDueDate.valve}
          isSaving={savingResumeDueDate}
          title="Update delivery date to resume"
          newDateLabel="New delivery / due date"
          commentsPlaceholder="Why is this job returning to the shop, and why this new date?"
          introExtra={`Moving from ${pendingResumeDueDate.valve.status} to ${pendingResumeDueDate.nextStatus}. ${OTD_PAUSE_STATUS_LABEL} do not count against on-time delivery until you set a new due date and move the job back into active work.`}
          onCancel={() => {
            if (!savingResumeDueDate) setPendingResumeDueDate(null)
          }}
          onSave={confirmResumeDueDate}
        />
      ) : null}

      {pendingJobCardDueDate && !pendingResumeDueDate ? (
        <DueDateChangeModal
          valve={pendingJobCardDueDate.valve}
          initialNewDueDate={pendingJobCardDueDate.fields.dueDate}
          isSaving={savingDueDate}
          title="Reason for due date change"
          introExtra="Select a reason and confirm the customer was notified before saving the job card."
          onCancel={() => {
            if (!savingDueDate) setPendingJobCardDueDate(null)
          }}
          onSave={confirmJobCardDueDate}
        />
      ) : null}

      {dueDateEditValve && !pendingResumeDueDate && !pendingJobCardDueDate ? (
        <DueDateChangeModal
          valve={dueDateEditValve}
          isSaving={savingDueDate}
          onCancel={() => {
            if (!savingDueDate) setDueDateEditValve(null)
          }}
          onSave={saveDueDateChange}
        />
      ) : null}

      {pendingRework ? (
        <ReworkReasonModal
          valve={pendingRework.valve}
          fromStatus={pendingRework.valve.status}
          toStatus={pendingRework.nextStatus}
          isSaving={savingRework}
          onCancel={() => {
            if (!savingRework) setPendingRework(null)
          }}
          onConfirm={confirmPendingRework}
        />
      ) : null}

      {activeValve ? (
        <StatusChangeModal
          valve={activeValve}
          selectedStatus={selectedStatus}
          onSelectStatus={setSelectedStatus}
          isPriority={priorityIds.has(activeValve.valve_id)}
          onTogglePriority={() => void togglePriority(activeValve)}
          onCancel={closeModal}
          isSaving={isSaving}
          onSaveAll={saveModalChanges}
          onUpdateShopTestDates={updateShopTestDates}
          assignedTechnicianIds={technicianIdsForValve(activeValve)}
          assignedTechnicianId={activeValve.assigned_technician_id ?? null}
          onAssignmentsChanged={loadJobTechnicianAssignments}
          onAttachmentsChanged={loadAttachmentCounts}
          onOutsourcedChanged={loadOutsourcedSummaries}
          onOpenItp={() => navigate(`/itp/${activeValve.id}`)}
          onOpenFullPage={() => navigate(`/jobs/${activeValve.id}`)}
          onCopy={canCopyJobs ? () => setCopySourceValve(activeValve) : undefined}
          onOpenPcms={valveSupportsPcms(activeValve) ? () => setPcmsValve(activeValve) : undefined}
          forceMaximized={isDedicatedDetailRoute}
          canEditJobDetails={canWrite}
          initialTab={modalInitialTab}
        />
      ) : null}

      {pcmsValve ? <PcmsFormModal valve={pcmsValve} onClose={() => setPcmsValve(null)} /> : null}

      {copySourceValve ? (
        <CopyJobModal
          source={copySourceValve}
          onCancel={() => setCopySourceValve(null)}
          onCreated={() => {
            setCopySourceValve(null)
            void fetchValves()
          }}
        />
      ) : null}
    </section>
  )
}
