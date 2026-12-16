import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link, useNavigate } from 'react-router-dom'
import { JOB_TYPES, isValveRelatedJobType, normalizeJobType } from '../constants/jobTypes'
import { ITP_BOWL_TYPE_OPTIONS, itpTemplateLabel } from '../constants/itpTemplates'
import { VALVE_TYPE_EDIT_PIN } from '../constants/valveTypeEditGate'
import { useCompanyWorkflow } from '../hooks/useCompanyWorkflow'
import { useCustomerCompany, useCustomerShareNotes } from '../hooks/useCustomerCompany'
import { filterCustomersForCompany } from '../lib/customerCompanies'
import { loadCustomersWithSalesRep } from '../lib/customers'
import { useToast } from './ToastNotification'
import { loadLookupOptionsMap } from '../lib/lookupValues'
import {
  formatJobTestSelections,
  isPreTestRequiredForced,
  parseJobTestSelections,
  preTestLockReason,
  resolvePreTestRequired,
} from '../lib/jobTestCriteria'
import { isReliefValveType } from '../lib/reliefValveTest'
import { TEST_PROCEDURE_OTHER } from '../lib/testLogProcedure'
import { JobTestCriteriaFields } from './JobTestCriteriaFields'
import { buildTestLogEntryHref } from '../lib/testLogEntryPrefill'
import { type JobCardSaveFields, toDateInputValue } from '../lib/jobCardSave'
import { isPretestLogText, type ShopTestKind } from '../lib/testKind'
import { supabase } from '../lib/supabase'
import { openValveTicketPdfForPrint } from '../lib/valveTicketPrint'
import {
  formatOutsourcedExpectedLabel,
  listValveOutsourcedItems,
  summarizeOutsourcedItemsForCard,
  type OutsourcedCardSummary,
} from '../lib/valveOutsourcedItems'
import type { Technician, TestLogEntry, Valve } from '../types'
import { ValveAttachmentsPanel } from './ValveAttachmentsPanel'
import { ValveOutsourcedItemsPanel } from './ValveOutsourcedItemsPanel'

export type JobCardTab = 'summary' | 'details' | 'itp' | 'test-log' | 'photos' | 'outsourced' | 'notes'

const JOB_CARD_TABS: { id: JobCardTab; label: string }[] = [
  { id: 'summary', label: 'Summary' },
  { id: 'details', label: 'Details' },
  { id: 'outsourced', label: 'Parts' },
  { id: 'itp', label: 'ITP' },
  { id: 'test-log', label: 'Test Log' },
  { id: 'photos', label: 'Photos' },
  { id: 'notes', label: 'Notes' },
]

function JobCardMaximizeIcon({ expanded }: { expanded: boolean }) {
  if (expanded) {
    return (
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        <path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3" />
      </svg>
    )
  }
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
    </svg>
  )
}

function jobCardMetaParts(valve: Valve, descriptionDraft: string): string[] {
  const parts: string[] = []
  const sz = (valve.size ?? '').trim()
  if (sz) parts.push(sz.includes('"') ? sz : `${sz}"`)
  const pc = (valve.pressure_class ?? '').trim()
  if (pc) parts.push(`Class ${pc}`)
  const d = (descriptionDraft ?? '').trim().replace(/\s+/g, ' ')
  if (d) parts.push(d)
  const ot = (valve.order_type ?? '').trim()
  if (ot) parts.push(ot)
  const jt = normalizeJobType(valve.job_type)
  if (jt) parts.push(jt)
  const cust = (valve.customer ?? '').trim()
  if (cust) parts.push(cust)
  const closed = (valve.date_closed ?? '').trim()
  if (closed) {
    parts.push(
      valve.status === 'Completed' || valve.order_type === 'Completed'
        ? `Completed ${closed}`
        : `Closed ${closed}`,
    )
  }
  return parts
}

interface StatusChangeModalProps {
  valve: Valve
  selectedStatus: string
  onSelectStatus: (status: string) => void
  isPriority: boolean
  onTogglePriority: () => void
  onCancel: () => void
  isSaving: boolean
  onSaveAll: (fields: JobCardSaveFields) => void | Promise<void>
  /** Persist Pre-tested / Final tested dates from the Test Log tab. */
  onUpdateShopTestDates?: (dates: {
    date_pre_tested: string | null
    date_tested: string | null
  }) => void | Promise<void>
  canEditJobDetails?: boolean
  assignedTechnicianIds: number[]
  assignedTechnicianId?: number | null
  onAssignmentsChanged?: () => void
  onAttachmentsChanged?: () => void
  onOutsourcedChanged?: () => void
  onOpenItp: () => void
  onOpenFullPage?: () => void
  onCopy?: () => void
  onOpenPcms?: () => void
  forceMaximized?: boolean
  /** Open to a specific tab (e.g. outsourced from board badge). */
  initialTab?: JobCardTab
}

export function StatusChangeModal({
  valve,
  selectedStatus,
  onSelectStatus,
  isPriority,
  onTogglePriority,
  onCancel,
  isSaving,
  onSaveAll,
  onUpdateShopTestDates,
  assignedTechnicianIds,
  assignedTechnicianId = null,
  onAssignmentsChanged,
  onAttachmentsChanged,
  onOutsourcedChanged,
  onOpenItp,
  onOpenFullPage,
  onCopy,
  onOpenPcms,
  forceMaximized = false,
  canEditJobDetails = true,
  initialTab = 'summary',
}: StatusChangeModalProps) {
  const navigate = useNavigate()
  const { showToast } = useToast()
  const workflow = useCompanyWorkflow()
  const STATUS_ORDER = workflow.statusOrder
  const [activeTab, setActiveTab] = useState<JobCardTab>(initialTab)
  const [description, setDescription] = useState(valve.description ?? '')
  const [notes, setNotes] = useState(valve.notes ?? '')
  const [bowlTypeDraft, setBowlTypeDraft] = useState(valve.bowl_type ?? '')
  const [valveTypeDraft, setValveTypeDraft] = useState(valve.valve_type ?? '')
  const [valveTypeOptions, setValveTypeOptions] = useState<string[]>([])
  const [pressureClassOptions, setPressureClassOptions] = useState<string[]>([])
  const [pressureClassDraft, setPressureClassDraft] = useState(valve.pressure_class ?? '')
  const [bodyMaterialOptions, setBodyMaterialOptions] = useState<string[]>([])
  const [bodyMaterialDraft, setBodyMaterialDraft] = useState(valve.body_material ?? '')
  const [valveTypeUnlocked, setValveTypeUnlocked] = useState(false)
  const [pinPromptOpen, setPinPromptOpen] = useState(false)
  const [pinDraft, setPinDraft] = useState('')
  const [pinError, setPinError] = useState(false)
  const [testLogRows, setTestLogRows] = useState<TestLogEntry[]>([])
  const [testLogLoading, setTestLogLoading] = useState(false)
  const [turnaroundDraft, setTurnaroundDraft] = useState(() => valve.is_turnaround === true)
  const [needsFailureAnalysisDraft, setNeedsFailureAnalysisDraft] = useState(
    () => valve.needs_failure_analysis === true,
  )
  const [preTestRequiredDraft, setPreTestRequiredDraft] = useState(
    () =>
      valve.pre_test_required === true ||
      valve.needs_failure_analysis === true ||
      /failure\s*analysis/i.test(valve.status),
  )
  const [isMaximized, setIsMaximized] = useState(forceMaximized)
  const [assignedTechDraft, setAssignedTechDraft] = useState<number[]>(assignedTechnicianIds)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [addingTechId, setAddingTechId] = useState('')
  const [savingAssignments, setSavingAssignments] = useState(false)
  const [assignedTechSingleDraft, setAssignedTechSingleDraft] = useState<number | null>(assignedTechnicianId)
  const [technicians, setTechnicians] = useState<Technician[]>([])
  const [customerDraft, setCustomerDraft] = useState(valve.customer ?? '')
  const [cellDraft, setCellDraft] = useState(valve.cell ?? '')
  const [sizeDraft, setSizeDraft] = useState(valve.size ?? '')
  const [jobTypeDraft, setJobTypeDraft] = useState(valve.job_type ?? 'Valve Repair')
  const [orderTypeDraft, setOrderTypeDraft] = useState(valve.order_type ?? '')
  const [dueDateDraft, setDueDateDraft] = useState(toDateInputValue(valve.due_date))
  const [dateReceivedDraft, setDateReceivedDraft] = useState(toDateInputValue(valve.date_received))
  const [testTypesDraft, setTestTypesDraft] = useState<string[]>([])
  const [testTypeOtherDraft, setTestTypeOtherDraft] = useState('')
  const [materialSpecDraft, setMaterialSpecDraft] = useState(valve.material_spec ?? '')
  const [drawingPoNumberDraft, setDrawingPoNumberDraft] = useState(valve.drawing_po_number ?? '')
  const [finishCellOptions, setFinishCellOptions] = useState<string[]>([])
  const [sizeOptions, setSizeOptions] = useState<string[]>([])
  const [orderTypeOptions, setOrderTypeOptions] = useState<string[]>([])
  const [testTypeOptions, setTestTypeOptions] = useState<string[]>([])
  const [customers, setCustomers] = useState<{ id: number; name: string; organizationIds: string[] | null }[]>([])
  const customerCompany = useCustomerCompany()
  const shareNote = useCustomerShareNotes()
  const [outsourcedSummary, setOutsourcedSummary] = useState<Omit<OutsourcedCardSummary, 'valveRowId'> | null>(null)
  const [preTestedDraft, setPreTestedDraft] = useState(() => toDateInputValue(valve.date_pre_tested))
  const [finalTestedDraft, setFinalTestedDraft] = useState(() => toDateInputValue(valve.date_tested))
  const [savingShopTestDates, setSavingShopTestDates] = useState(false)
  const travelerValveId = (valve.valve_id ?? '').trim()
  const assignedTechKey = useMemo(() => assignedTechnicianIds.slice().sort((a, b) => a - b).join(','), [assignedTechnicianIds])

  const refreshOutsourcedSummary = async () => {
    try {
      const rows = await listValveOutsourcedItems(valve.id)
      setOutsourcedSummary(summarizeOutsourcedItemsForCard(rows))
    } catch {
      setOutsourcedSummary(null)
    }
  }

  useEffect(() => {
    setIsMaximized(forceMaximized)
    setActiveTab(initialTab)
  }, [valve.id, forceMaximized, initialTab])

  // Keep the board behind the card from scrolling with the mouse wheel.
  useEffect(() => {
    const html = document.documentElement
    const body = document.body
    const prevHtmlOverflow = html.style.overflow
    const prevBodyOverflow = body.style.overflow
    const prevBodyPaddingRight = body.style.paddingRight
    const scrollbarGap = window.innerWidth - html.clientWidth

    html.style.overflow = 'hidden'
    body.style.overflow = 'hidden'
    if (scrollbarGap > 0) {
      body.style.paddingRight = `${scrollbarGap}px`
    }

    const onWheel = (event: WheelEvent) => {
      const target = event.target
      if (!(target instanceof Element)) {
        event.preventDefault()
        return
      }
      const scrollRoot = target.closest(
        '.job-card-body, .modal-job-card-body--max-scroll, .modal-test-log-list, .job-card-shell textarea',
      )
      if (scrollRoot instanceof HTMLElement) {
        const { scrollTop, scrollHeight, clientHeight } = scrollRoot
        const maxScroll = scrollHeight - clientHeight
        if (maxScroll > 1) {
          const next = Math.min(maxScroll, Math.max(0, scrollTop + event.deltaY))
          if (next !== scrollTop) {
            scrollRoot.scrollTop = next
          }
        }
        event.preventDefault()
        return
      }
      // Header, footer, tabs, or dimmed overlay — do not scroll the page.
      event.preventDefault()
    }

    document.addEventListener('wheel', onWheel, { passive: false, capture: true })
    return () => {
      html.style.overflow = prevHtmlOverflow
      body.style.overflow = prevBodyOverflow
      body.style.paddingRight = prevBodyPaddingRight
      document.removeEventListener('wheel', onWheel, { capture: true })
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const rows = await listValveOutsourcedItems(valve.id)
        if (!cancelled) setOutsourcedSummary(summarizeOutsourcedItemsForCard(rows))
      } catch {
        if (!cancelled) setOutsourcedSummary(null)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [valve.id])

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

  useEffect(() => {
    setAssignedTechDraft(assignedTechnicianIds)
    setPickerOpen(false)
    setAddingTechId('')
    setAssignedTechSingleDraft(assignedTechnicianId)
  }, [valve.id, assignedTechKey, assignedTechnicianId])

  useEffect(() => {
    void loadLookupOptionsMap().then((map) => {
      setValveTypeOptions(map.valve_type ?? [])
      setPressureClassOptions(map.pressure_class ?? [])
      setBodyMaterialOptions(map.body_material ?? [])
      setFinishCellOptions(
        workflow.key === 'vsi' ? [...workflow.workCells] : (map.finish_cell ?? [...workflow.workCells]),
      )
      setSizeOptions(map.valve_size ?? [])
      setOrderTypeOptions(map.order_type ?? [])
      setTestTypeOptions(map.test_procedure ?? [])
    })
  }, [workflow.key, workflow.workCells])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      const result = await loadCustomersWithSalesRep()
      if (cancelled || result.error) return
      setCustomers(result.data)
    })()
    return () => {
      cancelled = true
    }
  }, [])

  const listedCustomers = customers.filter((row) => {
    const columnReady = customers.length > 0 && customers.every((item) => item.organizationIds != null)
    return filterCustomersForCompany([row], customerCompany.loading ? null : customerCompany.companyId, { columnReady }).length === 1
  })

  useEffect(() => {
    let cancelled = false
    const vid = (valve.valve_id ?? '').trim()
    if (!vid) {
      setTestLogRows([])
      return
    }
    setTestLogLoading(true)
    void (async () => {
      const { data, error } = await supabase
        .from('test_logs')
        .select(
          'id,tested_on,valve_id,test_type,pass_fail,tester,action_taken,pressure,worked,size,manufacturer,valve_type',
        )
        .eq('valve_id', vid)
        .order('tested_on', { ascending: false })
        .order('created_at', { ascending: false })
        .limit(12)

      if (cancelled) return
      setTestLogLoading(false)
      if (error) {
        setTestLogRows([])
        return
      }
      setTestLogRows((data as TestLogEntry[]) ?? [])
    })()
    return () => {
      cancelled = true
    }
  }, [valve.id, valve.valve_id])

  useEffect(() => {
    setDescription(valve.description ?? '')
    setNotes(valve.notes ?? '')
    setBowlTypeDraft(valve.bowl_type ?? '')
    setPressureClassDraft(valve.pressure_class ?? '')
    setBodyMaterialDraft(valve.body_material ?? '')
    setCustomerDraft(valve.customer ?? '')
    setCellDraft(valve.cell ?? '')
    setSizeDraft(valve.size ?? '')
    setJobTypeDraft(valve.job_type ?? 'Valve Repair')
    setOrderTypeDraft(valve.order_type ?? '')
    setDueDateDraft(toDateInputValue(valve.due_date))
    setDateReceivedDraft(toDateInputValue(valve.date_received))
    const parsed = parseJobTestSelections(valve.test_type, valve.valve_type, testTypeOptions)
    setTestTypesDraft(parsed.selected)
    setTestTypeOtherDraft(parsed.otherText)
    setPreTestRequiredDraft(
      valve.pre_test_required === true ||
        parsed.preTestRequired ||
        valve.needs_failure_analysis === true ||
        /failure\s*analysis/i.test(valve.status),
    )
    setMaterialSpecDraft(valve.material_spec ?? '')
    setDrawingPoNumberDraft(valve.drawing_po_number ?? '')
    setPreTestedDraft(toDateInputValue(valve.date_pre_tested))
    setFinalTestedDraft(toDateInputValue(valve.date_tested))
  }, [
    valve.id,
    valve.description,
    valve.notes,
    valve.bowl_type,
    valve.pressure_class,
    valve.body_material,
    valve.customer,
    valve.cell,
    valve.size,
    valve.job_type,
    valve.order_type,
    valve.due_date,
    valve.date_received,
    valve.test_type,
    valve.valve_type,
    valve.pre_test_required,
    valve.needs_failure_analysis,
    valve.status,
    valve.material_spec,
    valve.drawing_po_number,
    valve.date_pre_tested,
    valve.date_tested,
    testTypeOptions,
  ])

  useEffect(() => {
    if (
      isPreTestRequiredForced({
        needsFailureAnalysis: needsFailureAnalysisDraft,
        status: selectedStatus,
      })
    ) {
      setPreTestRequiredDraft(true)
    }
  }, [needsFailureAnalysisDraft, selectedStatus])

  const reliefTypeDraft = isReliefValveType(valveTypeDraft)
  const prevReliefTypeDraft = useRef(reliefTypeDraft)
  useEffect(() => {
    if (prevReliefTypeDraft.current === reliefTypeDraft) return
    prevReliefTypeDraft.current = reliefTypeDraft
    setTestTypesDraft([])
    setTestTypeOtherDraft('')
  }, [reliefTypeDraft])

  useEffect(() => {
    setValveTypeDraft(valve.valve_type ?? '')
    setValveTypeUnlocked(false)
    setPinPromptOpen(false)
    setPinDraft('')
    setPinError(false)
  }, [valve.id])

  useEffect(() => {
    if (!valveTypeUnlocked) {
      setValveTypeDraft(valve.valve_type ?? '')
    }
  }, [valve.valve_type, valveTypeUnlocked])

  const techniciansSorted = useMemo(() => {
    return [...technicians].sort((a, b) => {
      if (a.active !== b.active) return a.active ? -1 : 1
      return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
    })
  }, [technicians])

  const activeTechnicians = useMemo(() => techniciansSorted.filter((t) => t.active), [techniciansSorted])

  const addTechnician = async () => {
    if (!canEditJobDetails) return

    const techId = Number.parseInt(addingTechId, 10)
    if (!Number.isFinite(techId) || techId <= 0) return
    if (assignedTechDraft.includes(techId)) return
    setSavingAssignments(true)
    const { error } = await supabase.from('job_technicians').insert({ valve_row_id: valve.id, technician_id: techId })
    setSavingAssignments(false)
    if (error) {
      showToast(`Could not add technician: ${error.message}`)
      return
    }
    setAssignedTechDraft((prev) => [...prev, techId])
    setAddingTechId('')
    setPickerOpen(false)
    showToast('Technician assigned')
    onAssignmentsChanged?.()
  }

  const removeTechnician = async (techId: number) => {
    if (!canEditJobDetails) return

    setSavingAssignments(true)
    const { error } = await supabase
      .from('job_technicians')
      .delete()
      .eq('valve_row_id', valve.id)
      .eq('technician_id', techId)
    setSavingAssignments(false)
    if (error) {
      showToast(`Could not remove technician: ${error.message}`)
      return
    }
    setAssignedTechDraft((prev) => prev.filter((id) => id !== techId))
    showToast('Technician removed')
    onAssignmentsChanged?.()
  }

  const valveTypeSelectOptions = useMemo(() => {
    const s = new Set(valveTypeOptions)
    const cur = (valveTypeDraft ?? '').trim()
    if (cur) s.add(cur)
    return [...s].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
  }, [valveTypeOptions, valveTypeDraft])

  const displayValveType = (valveTypeUnlocked ? valveTypeDraft : (valve.valve_type ?? '')).trim() || '—'
  const metaParts = jobCardMetaParts(valve, description)
  const bowlSummaryLabel =
    bowlTypeDraft.trim() === '' ? 'Auto (from valve type)' : itpTemplateLabel(bowlTypeDraft)

  const liveJobTestType =
    formatJobTestSelections({
      valveType: valveTypeUnlocked ? valveTypeDraft : valve.valve_type,
      selected: testTypesDraft,
      otherText: testTypeOtherDraft,
    }) || valve.test_type
  const livePreTestRequired = resolvePreTestRequired({
    preTestRequired: preTestRequiredDraft,
    needsFailureAnalysis: needsFailureAnalysisDraft,
    status: selectedStatus,
  })

  const testLogEntryHref = useMemo(
    () =>
      buildTestLogEntryHref({
        valveId: valve.valve_id,
        size: valve.size,
        pressure: valve.pressure_class,
        valveType: (valveTypeUnlocked ? valveTypeDraft : (valve.valve_type ?? '')).trim() || null,
        testType: liveJobTestType,
        customer: valve.customer,
        cell: valve.cell,
        description,
        jobStatus: selectedStatus,
        preTestRequired: livePreTestRequired,
      }),
    [
      valve.valve_id,
      valve.size,
      valve.pressure_class,
      liveJobTestType,
      valve.customer,
      valve.cell,
      valve.valve_type,
      valveTypeUnlocked,
      valveTypeDraft,
      description,
      selectedStatus,
      livePreTestRequired,
    ],
  )

  const tryUnlockValveType = () => {
    if (pinDraft === VALVE_TYPE_EDIT_PIN) {
      setValveTypeUnlocked(true)
      setPinPromptOpen(false)
      setPinDraft('')
      setPinError(false)
    } else {
      setPinError(true)
    }
  }

  const cancelPinPrompt = () => {
    setPinPromptOpen(false)
    setPinDraft('')
    setPinError(false)
  }

  const lockValveType = () => {
    setValveTypeUnlocked(false)
    setValveTypeDraft(valve.valve_type ?? '')
  }

  const reprintJobCard = () => {
    try {
      openValveTicketPdfForPrint({
        ...valve,
        description: description.trim() || null,
        customer: customerDraft.trim() || null,
        cell: cellDraft.trim() || null,
        size: sizeDraft.trim() || null,
        pressure_class: pressureClassDraft.trim() || null,
        due_date: dueDateDraft.trim() || null,
      })
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Could not open job card for printing')
    }
  }

  const save = () => {
    if (!canEditJobDetails) {
      showToast('You do not have permission to edit this job card')
      return
    }
    const normalizedJobType = normalizeJobType(jobTypeDraft)
    const valveRelated = isValveRelatedJobType(normalizedJobType)
    if (valveRelated && isReliefValveType(valveTypeDraft) && testTypesDraft.includes('Other') && !testTypeOtherDraft.trim()) {
      showToast('Describe the other test media')
      return
    }
    if (valveRelated && testTypesDraft.includes(TEST_PROCEDURE_OTHER) && !testTypeOtherDraft.trim()) {
      showToast('Describe the other test type')
      return
    }
    void onSaveAll({
      description,
      notes,
      bowlType: bowlTypeDraft.trim() || null,
      valveType: valveTypeDraft.trim() || null,
      isTurnaround: turnaroundDraft,
      needsFailureAnalysis: needsFailureAnalysisDraft,
      preTestRequired: resolvePreTestRequired({
        preTestRequired: preTestRequiredDraft,
        needsFailureAnalysis: needsFailureAnalysisDraft,
        status: selectedStatus,
      }),
      assignedTechnicianId: assignedTechSingleDraft,
      pressureClass: pressureClassDraft.trim() || null,
      bodyMaterial: bodyMaterialDraft.trim() || null,
      customer: customerDraft.trim() || null,
      cell: cellDraft.trim() || null,
      size: sizeDraft.trim() || null,
      jobType: normalizedJobType,
      orderType: orderTypeDraft.trim() || null,
      dueDate: dueDateDraft.trim() || null,
      dateReceived: dateReceivedDraft.trim() || null,
      testType: valveRelated
        ? formatJobTestSelections({
            valveType: valveTypeDraft,
            selected: testTypesDraft,
            otherText: testTypeOtherDraft,
          }) || null
        : null,
      materialSpec: valveRelated ? null : materialSpecDraft.trim() || null,
      drawingPoNumber: valveRelated ? null : drawingPoNumberDraft.trim() || null,
    })
  }

  const normalizedJobType = normalizeJobType(jobTypeDraft)
  const valveRelatedJob = isValveRelatedJobType(normalizedJobType)
  const preTestForced = isPreTestRequiredForced({
    needsFailureAnalysis: needsFailureAnalysisDraft,
    status: selectedStatus,
  })
  const preTestForcedReason = preTestLockReason({
    needsFailureAnalysis: needsFailureAnalysisDraft,
    status: selectedStatus,
  })
  const allowNaSizeAndClass =
    !valveRelatedJob || (valveRelatedJob && /actuator/i.test((valveTypeDraft ?? '').trim()))

  const renderValveTypeEditor = (inPanel?: boolean) => (
    <div className={inPanel ? 'job-card-panel-body' : ''}>
      {!valveTypeUnlocked ? (
        <>
          <div className="modal-static-text job-card-readonly-value" title={valve.valve_type ?? undefined}>
            {(valve.valve_type ?? '').trim() || '—'}
          </div>
          {pinPromptOpen ? (
            <div className="modal-valve-type-pin-gate">
              <input
                type="password"
                inputMode="numeric"
                autoComplete="off"
                className="modal-pin-input"
                value={pinDraft}
                onChange={(e) => {
                  setPinDraft(e.target.value)
                  setPinError(false)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') tryUnlockValveType()
                }}
                placeholder="PIN"
                aria-label="PIN to edit valve type"
                disabled={isSaving}
              />
              <button type="button" className="button-secondary" onClick={tryUnlockValveType} disabled={isSaving}>
                Unlock
              </button>
              <button type="button" className="button-secondary" onClick={cancelPinPrompt} disabled={isSaving}>
                Cancel
              </button>
              {pinError ? <p className="modal-pin-error">Incorrect PIN.</p> : null}
            </div>
          ) : (
            <button
              type="button"
              className="button-secondary job-card-edit-btn"
              onClick={() => setPinPromptOpen(true)}
              disabled={isSaving}
            >
              Edit
            </button>
          )}
        </>
      ) : (
        <div className="modal-valve-type-edit-row">
          <div className="modal-valve-type-combobox-wrap">
            <input
              type="text"
              id="modal-valve-type-select"
              className="modal-status-select modal-valve-type-combobox"
              list={`job-modal-valve-type-dl-${valve.id}`}
              value={valveTypeDraft}
              onChange={(e) => setValveTypeDraft(e.target.value)}
              disabled={isSaving}
              aria-label="Valve type"
              placeholder="Choose from list or type…"
              autoComplete="off"
            />
            <datalist id={`job-modal-valve-type-dl-${valve.id}`}>
              {valveTypeSelectOptions.map((v) => (
                <option key={v} value={v} />
              ))}
            </datalist>
            <p className="modal-save-hint-subtle modal-valve-type-combobox-hint">
              Suggestions from Manage lists. Type any value if not listed.
            </p>
          </div>
          <button type="button" className="button-secondary" onClick={lockValveType} disabled={isSaving}>
            Lock
          </button>
        </div>
      )}
    </div>
  )

  const saveShopTestDates = async (next: {
    date_pre_tested: string | null
    date_tested: string | null
  }) => {
    if (!canEditJobDetails) {
      showToast('You do not have permission to edit this job card')
      return
    }
    if (!onUpdateShopTestDates) {
      showToast('Shop test dates cannot be updated here')
      return
    }
    setSavingShopTestDates(true)
    try {
      await onUpdateShopTestDates(next)
      setPreTestedDraft(toDateInputValue(next.date_pre_tested))
      setFinalTestedDraft(toDateInputValue(next.date_tested))
      showToast('Shop test stamps updated')
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Could not update shop test stamps')
    } finally {
      setSavingShopTestDates(false)
    }
  }

  const stampLogAsKind = async (row: TestLogEntry, kind: ShopTestKind) => {
    const date = toDateInputValue(row.tested_on)
    if (!date) {
      showToast('That test log entry has no test date')
      return
    }
    const currentPre = toDateInputValue(valve.date_pre_tested) || null
    const currentFinal = toDateInputValue(valve.date_tested) || null
    if (kind === 'pre') {
      await saveShopTestDates({
        date_pre_tested: date,
        date_tested: currentFinal === date ? null : currentFinal,
      })
      return
    }
    await saveShopTestDates({
      date_tested: date,
      date_pre_tested: currentPre === date ? null : currentPre,
    })
  }

  const renderTestLogBody = (compact?: boolean) => (
    <>
      <div className="modal-shop-test-stamps">
        <div className="modal-shop-test-stamps-title">Shop board stamps</div>
        <p className="modal-save-hint-subtle">
          These drive the Pre-tested / Final tested badges. Fix a wrong stamp here without rewriting the whole card.
        </p>
        <div className="modal-shop-test-stamps-grid">
          <label>
            Pre-tested
            <input
              type="date"
              value={preTestedDraft}
              onChange={(e) => setPreTestedDraft(e.target.value)}
              disabled={isSaving || savingShopTestDates || !canEditJobDetails || !onUpdateShopTestDates}
            />
          </label>
          <label>
            Final tested
            <input
              type="date"
              value={finalTestedDraft}
              onChange={(e) => setFinalTestedDraft(e.target.value)}
              disabled={isSaving || savingShopTestDates || !canEditJobDetails || !onUpdateShopTestDates}
            />
          </label>
        </div>
        <div className="modal-shop-test-stamps-actions">
          <button
            type="button"
            className="button-secondary"
            disabled={
              isSaving ||
              savingShopTestDates ||
              !canEditJobDetails ||
              !onUpdateShopTestDates ||
              (preTestedDraft === toDateInputValue(valve.date_pre_tested) &&
                finalTestedDraft === toDateInputValue(valve.date_tested))
            }
            onClick={() =>
              void saveShopTestDates({
                date_pre_tested: preTestedDraft.trim() || null,
                date_tested: finalTestedDraft.trim() || null,
              })
            }
          >
            {savingShopTestDates ? 'Saving…' : 'Save stamps'}
          </button>
          {toDateInputValue(valve.date_tested) && !toDateInputValue(valve.date_pre_tested) ? (
            <button
              type="button"
              className="button-secondary"
              disabled={isSaving || savingShopTestDates || !canEditJobDetails || !onUpdateShopTestDates}
              onClick={() =>
                void saveShopTestDates({
                  date_pre_tested: toDateInputValue(valve.date_tested) || null,
                  date_tested: null,
                })
              }
            >
              Move Final → Pre-tested
            </button>
          ) : null}
          {toDateInputValue(valve.date_pre_tested) && !toDateInputValue(valve.date_tested) ? (
            <button
              type="button"
              className="button-secondary"
              disabled={isSaving || savingShopTestDates || !canEditJobDetails || !onUpdateShopTestDates}
              onClick={() =>
                void saveShopTestDates({
                  date_tested: toDateInputValue(valve.date_pre_tested) || null,
                  date_pre_tested: null,
                })
              }
            >
              Move Pre → Final tested
            </button>
          ) : null}
        </div>
      </div>
      {valve.date_closed ? (
        <p className="modal-save-hint-subtle modal-test-log-shop-date">
          {valve.status === 'Completed' || valve.order_type === 'Completed' ? (
            <>
              Date completed (shipped): <strong>{valve.date_closed}</strong>
            </>
          ) : (
            <>
              Date closed: <strong>{valve.date_closed}</strong>
            </>
          )}
        </p>
      ) : null}
      {testLogLoading ? (
        <p className="job-card-muted">Loading test log…</p>
      ) : testLogRows.length === 0 ? (
        <p className="job-card-muted">No bench/hydro entries yet.</p>
      ) : (
        <ul className={`modal-test-log-list${compact ? ' job-card-test-log-list--compact' : ''}`}>
          {testLogRows.map((r) => {
            const looksPre = isPretestLogText(r.test_type, r.worked, r.action_taken)
            return (
              <li key={r.id} className="modal-test-log-item">
                <span className="modal-test-log-line">
                  <strong>{r.tested_on}</strong>
                  {r.test_type ? ` · ${r.test_type}` : ''}
                  {r.pass_fail ? ` · ${r.pass_fail}` : ''}
                  {r.tester ? ` · ${r.tester}` : ''}
                  {looksPre ? <span className="modal-test-log-pre-hint"> · looks like pre-test</span> : null}
                </span>
                {r.pressure ? <span className="modal-test-log-meta">Pressure: {r.pressure}</span> : null}
                {r.worked ? <span className="modal-test-log-meta">Worked: {r.worked}</span> : null}
                {r.action_taken ? (
                  <span className="modal-test-log-action" title={r.action_taken}>
                    {r.action_taken}
                  </span>
                ) : null}
                <div className="modal-test-log-stamp-actions">
                  <Link
                    to={buildTestLogEntryHref({
                      valveId: valve.valve_id,
                      size: valve.size,
                      pressure: valve.pressure_class,
                      valveType:
                        (valveTypeUnlocked ? valveTypeDraft : (valve.valve_type ?? '')).trim() || null,
                      testType: liveJobTestType,
                      customer: valve.customer,
                      cell: valve.cell,
                      description,
                      jobStatus: selectedStatus,
                      preTestRequired: livePreTestRequired,
                      editId: r.id,
                    })}
                    className="button-secondary modal-test-log-stamp-btn"
                  >
                    Open in Test Log
                  </Link>
                  {canEditJobDetails && onUpdateShopTestDates ? (
                    <>
                      <button
                        type="button"
                        className="button-secondary modal-test-log-stamp-btn"
                        disabled={savingShopTestDates || isSaving}
                        onClick={() => void stampLogAsKind(r, 'pre')}
                      >
                        Stamp as Pre-tested
                      </button>
                      <button
                        type="button"
                        className="button-secondary modal-test-log-stamp-btn"
                        disabled={savingShopTestDates || isSaving}
                        onClick={() => void stampLogAsKind(r, 'final')}
                      >
                        Stamp as Final tested
                      </button>
                    </>
                  ) : null}
                </div>
              </li>
            )
          })}
        </ul>
      )}
      <p className="modal-save-hint-subtle">
        <Link to={testLogEntryHref} className="modal-inline-link">
          {testLogRows.length === 0 ? 'Add test log entry' : 'Open Test Log'}
        </Link>{' '}
        for a new entry or full history.
      </p>
    </>
  )

  return createPortal(
    <div
      className={`modal-overlay${isMaximized ? ' modal-overlay--job-max' : ''}`}
      role="dialog"
      aria-modal="true"
      aria-labelledby="job-modal-title"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onCancel()
      }}
    >
      <div
        className={`modal-card modal-card-job-detail modal-card-with-attachments job-card-shell${
          isMaximized ? ' modal-card-job-detail--max' : ''
        }`}
      >
        <header className="job-card-header">
          <div className="job-card-header-top">
            <div className="job-card-header-text">
              <div className="job-card-title-row">
                <div id="job-modal-title" className="job-card-job-id">
                  {valve.valve_id}
                </div>
                <div className="job-card-valve-type-title">{displayValveType}</div>
              </div>
              <div className="job-card-meta-row" aria-label="Job summary">
                {(metaParts.length > 0 ? metaParts : ['Add description on the Details tab']).map((part, index) => (
                  <span key={`${index}-${part.slice(0, 24)}`} className="job-card-meta-chip" title={part}>
                    {part}
                  </span>
                ))}
              </div>
              <div className="job-card-header-chips">
                <label className="job-card-turnaround-pill">
                  <input
                    type="checkbox"
                    checked={turnaroundDraft}
                    onChange={(e) => setTurnaroundDraft(e.target.checked)}
                    disabled={isSaving || !canEditJobDetails}
                  />
                  <span>Turnaround</span>
                </label>
                <label className="job-card-turnaround-pill job-card-failure-analysis-pill">
                  <input
                    type="checkbox"
                    checked={needsFailureAnalysisDraft}
                    onChange={(e) => {
                      const checked = e.target.checked
                      setNeedsFailureAnalysisDraft(checked)
                      if (checked) setPreTestRequiredDraft(true)
                    }}
                    disabled={isSaving || !canEditJobDetails}
                  />
                  <span>Failure analysis</span>
                </label>
                <label className="job-card-turnaround-pill job-card-pretest-required-pill">
                  <input
                    type="checkbox"
                    checked={preTestRequiredDraft}
                    onChange={(e) => setPreTestRequiredDraft(e.target.checked)}
                    disabled={isSaving || !canEditJobDetails || preTestForced}
                  />
                  <span>Pre-Test Required</span>
                </label>
                <div className="job-card-status-field">
                  <span className="job-card-status-prefix" id="job-card-status-label">
                    Status:
                  </span>
                  <select
                    className="job-card-status-select"
                    value={selectedStatus}
                    onChange={(e) => onSelectStatus(e.target.value)}
                    disabled={isSaving || !canEditJobDetails}
                    aria-labelledby="job-card-status-label"
                  >
                    {STATUS_ORDER.map((status) => (
                      <option key={status} value={status}>
                        {status}
                      </option>
                    ))}
                    {!STATUS_ORDER.includes(selectedStatus) && selectedStatus ? (
                      <option value={selectedStatus}>{selectedStatus}</option>
                    ) : null}
                  </select>
                </div>
              </div>
            </div>
            <div className="job-card-header-actions">
              <button
                type="button"
                className="modal-window-toggle job-card-window-toggle"
                onClick={() => {
                  if (onOpenFullPage && !forceMaximized) {
                    onOpenFullPage()
                    return
                  }
                  setIsMaximized((m) => !m)
                }}
                disabled={isSaving}
                aria-label={isMaximized ? 'Exit full screen' : 'Full screen'}
                title={isMaximized ? 'Exit full screen' : 'Full screen'}
              >
                <JobCardMaximizeIcon expanded={isMaximized} />
              </button>
              <button
                type="button"
                className="modal-close-x job-card-close-x"
                onClick={onCancel}
                disabled={isSaving}
                aria-label="Close"
                title="Close"
              >
                ×
              </button>
            </div>
          </div>
          <nav className="job-card-tabs" role="tablist" aria-label="Job card sections">
            {JOB_CARD_TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={activeTab === t.id}
                className={`job-card-tab${activeTab === t.id ? ' job-card-tab--active' : ''}`}
                onClick={() => setActiveTab(t.id)}
              >
                {t.label}
              </button>
            ))}
          </nav>
        </header>

        <div className={`job-card-body${isMaximized ? ' modal-job-card-body--max-scroll' : ''}`}>
          {activeTab === 'summary' ? (
            <>
              <div className="job-card-section-head">
                <h3 className="job-card-section-title">Job details</h3>
              </div>

              <div className="job-card-panel">
                <div className="job-card-panel-head">
                  <span className="job-card-panel-title">Priority queue</span>
                </div>
                <div className="job-card-panel-body job-card-priority-inline">
                  <span className="job-card-muted">Flag this job for the shop priority column.</span>
                  <button
                    type="button"
                    className="button-secondary"
                    onClick={onTogglePriority}
                    disabled={isSaving || !canEditJobDetails}
                    title={canEditJobDetails ? undefined : 'View only — ask an Admin or Manager to make changes'}
                  >
                    {isPriority ? 'Remove from priority' : 'Add to priority'}
                  </button>
                </div>
              </div>

              <div className="job-card-panel">
                <div className="job-card-panel-head">
                  <span className="job-card-panel-title">Parts</span>
                </div>
                <div className="job-card-panel-body">
                  {outsourcedSummary ? (
                    <button
                      type="button"
                      className={`job-card-outsourced job-card-outsourced--${outsourcedSummary.tone} job-card-outsourced--in-modal`}
                      onClick={() => setActiveTab('outsourced')}
                    >
                      <span className="job-card-outsourced-label">Parts</span>
                      {outsourcedSummary.tone === 'received' ? (
                        <span className="job-card-outsourced-meta">All received</span>
                      ) : formatOutsourcedExpectedLabel(outsourcedSummary.latestExpectedBack) ? (
                        <span className="job-card-outsourced-meta">
                          Expect by {formatOutsourcedExpectedLabel(outsourcedSummary.latestExpectedBack)}
                          {outsourcedSummary.openCount > 1 ? ` · ${outsourcedSummary.openCount} open` : ''}
                        </span>
                      ) : (
                        <span className="job-card-outsourced-meta">
                          {outsourcedSummary.openCount} open · open details
                        </span>
                      )}
                    </button>
                  ) : (
                    <div className="job-card-priority-inline">
                      <span className="job-card-muted">No parts logged for this job yet.</span>
                      <button
                        type="button"
                        className="button-secondary"
                        onClick={() => setActiveTab('outsourced')}
                        disabled={isSaving}
                      >
                        Add parts
                      </button>
                    </div>
                  )}
                </div>
              </div>

              <div className="job-card-panel">
                <div className="job-card-panel-head">
                  <span className="job-card-panel-title">Valve info</span>
                </div>
                <div className="job-card-panel-row">
                  <span className="job-card-row-label">Valve type</span>
                  <div className="job-card-row-value">{renderValveTypeEditor(true)}</div>
                </div>
                {(valve.pressure_class ?? '').trim() ? (
                  <div className="job-card-panel-row">
                    <span className="job-card-row-label">Pressure class</span>
                    <div className="job-card-row-value job-card-readonly-value">{valve.pressure_class}</div>
                  </div>
                ) : null}
                {(valve.body_material ?? '').trim() ? (
                  <div className="job-card-panel-row">
                    <span className="job-card-row-label">Body material</span>
                    <div className="job-card-row-value job-card-readonly-value">{valve.body_material}</div>
                  </div>
                ) : null}
                <button
                  type="button"
                  className="job-card-template-trigger"
                  onClick={() => setActiveTab('details')}
                  disabled={isSaving}
                >
                  <span className="job-card-template-trigger-label">Checklist template</span>
                  <span className="job-card-template-trigger-value">{bowlSummaryLabel}</span>
                  <span className="job-card-chevron" aria-hidden>
                    ›
                  </span>
                </button>
                {(valve.customer ?? '').trim() || (valve.cell ?? '').trim() ? (
                  <p className="job-card-panel-foot">
                    {(valve.customer ?? '').trim() || '—'}
                    {shareNote(valve.customer) ? ` · ${shareNote(valve.customer)}` : ''}
                    {(valve.cell ?? '').trim() ? ` · Cell: ${(valve.cell ?? '').trim()}` : ''}
                  </p>
                ) : null}
              </div>

              <div className="job-card-panel">
                <div className="job-card-panel-head">
                  <span className="job-card-panel-title">Assigned technicians</span>
                </div>
                <div className="job-card-panel-body">
                  <label className="modal-label" htmlFor={`assigned-tech-${valve.id}`}>
                    Assign Technician (Primary)
                  </label>
                  <select
                    id={`assigned-tech-${valve.id}`}
                    className="modal-status-select"
                    value={assignedTechSingleDraft ?? ''}
                    onChange={(e) => {
                      const next = e.target.value ? Number.parseInt(e.target.value, 10) : null
                      setAssignedTechSingleDraft(Number.isFinite(next as number) ? next : null)
                    }}
                    disabled={isSaving}
                  >
                    <option value="">Unassigned</option>
                    {activeTechnicians.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                  <p className="job-card-tech-assign-hint">Add or remove assigned technicians for this job card.</p>
                  {assignedTechDraft.length === 0 ? (
                    <p className="job-card-muted">No technicians assigned yet.</p>
                  ) : (
                    <div className="job-card-tech-assigned-list" role="list" aria-label="Assigned technicians">
                      {assignedTechDraft.map((id) => {
                        const t = techniciansSorted.find((row) => row.id === id)
                        if (!t) return null
                        return (
                          <div key={id} className="job-card-tech-assigned-pill" role="listitem">
                            <span>
                              {t.name}
                              {t.group_team?.trim() ? <span className="job-card-muted"> · {t.group_team.trim()}</span> : null}
                            </span>
                            <button
                              type="button"
                              className="job-card-tech-remove"
                              onClick={() => void removeTechnician(id)}
                              disabled={isSaving || savingAssignments || !canEditJobDetails}
                              aria-label={`Remove ${t.name}`}
                            >
                              ×
                            </button>
                          </div>
                        )
                      })}
                    </div>
                  )}
                  {activeTechnicians.length === 0 ? (
                    <p className="job-card-muted">No technicians in the database yet.</p>
                  ) : (
                    <div className="job-card-tech-add-wrap">
                      <button
                        type="button"
                        className="button-secondary admin-list-btn"
                        onClick={() => setPickerOpen((v) => !v)}
                        disabled={isSaving || savingAssignments || !canEditJobDetails}
                      >
                        Add technician
                      </button>
                      {pickerOpen ? (
                        <div className="job-card-tech-add-controls">
                          <select
                            value={addingTechId}
                            onChange={(e) => setAddingTechId(e.target.value)}
                            disabled={isSaving || savingAssignments}
                          >
                            <option value="">Select technician…</option>
                            {activeTechnicians
                              .filter((t) => !assignedTechDraft.includes(t.id))
                              .map((t) => (
                                <option key={t.id} value={t.id}>
                                  {t.name}
                                  {t.group_team?.trim() ? ` · ${t.group_team.trim()}` : ''}
                                </option>
                              ))}
                          </select>
                          <button
                            type="button"
                            className="button-primary admin-list-btn"
                            onClick={() => void addTechnician()}
                            disabled={!addingTechId || isSaving || savingAssignments}
                          >
                            Add
                          </button>
                        </div>
                      ) : null}
                    </div>
                  )}
                </div>
              </div>

              <div className="job-card-panel">
                <div className="job-card-panel-head job-card-panel-head--split">
                  <span className="job-card-panel-title">Test log</span>
                  <Link to={testLogEntryHref} className="button-secondary job-card-panel-link-btn">
                    Add test log entry
                  </Link>
                </div>
                <div className="job-card-panel-body">{renderTestLogBody(true)}</div>
              </div>

            </>
          ) : null}

          {activeTab === 'details' ? (
            <div className="job-card-tab-pad">
              {canEditJobDetails ? (
                <>
                  <h3 className="job-card-section-title">Job info</h3>
                  <p className="modal-save-hint-subtle">Edit the same fields as when creating a new job. Click Save changes when done.</p>

                  <label className="modal-label" htmlFor="modal-job-type">
                    Job type
                  </label>
                  <select
                    id="modal-job-type"
                    className="modal-status-select"
                    value={jobTypeDraft}
                    onChange={(e) => setJobTypeDraft(e.target.value)}
                    disabled={isSaving}
                  >
                    {JOB_TYPES.map((jt) => (
                      <option key={jt} value={jt}>
                        {jt}
                      </option>
                    ))}
                  </select>

                  <label className="modal-label" htmlFor="modal-customer">
                    Customer
                  </label>
                  <select
                    id="modal-customer"
                    className="modal-status-select"
                    value={customerDraft}
                    onChange={(e) => setCustomerDraft(e.target.value)}
                    disabled={isSaving}
                  >
                    <option value="">— Select customer —</option>
                    {customerDraft && !listedCustomers.some((c) => c.name === customerDraft) ? (
                      <option value={customerDraft}>{customerDraft}</option>
                    ) : null}
                    {listedCustomers.map((c) => (
                      <option key={c.id} value={c.name}>
                        {c.name}
                      </option>
                    ))}
                  </select>

                  <label className="modal-label" htmlFor="modal-cell">
                    {workflow.workCellLabel}
                  </label>
                  <select
                    id="modal-cell"
                    className="modal-status-select"
                    value={cellDraft}
                    onChange={(e) => setCellDraft(e.target.value)}
                    disabled={isSaving}
                  >
                    <option value="">— Select {workflow.workCellLabel.toLowerCase()} —</option>
                    {finishCellOptions.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                    {cellDraft && !finishCellOptions.includes(cellDraft) ? (
                      <option value={cellDraft}>{cellDraft}</option>
                    ) : null}
                  </select>

                  <label className="modal-label" htmlFor="modal-size">
                    Size
                  </label>
                  <select
                    id="modal-size"
                    className="modal-status-select"
                    value={sizeDraft}
                    onChange={(e) => setSizeDraft(e.target.value)}
                    disabled={isSaving}
                  >
                    <option value="">— Select size —</option>
                    {allowNaSizeAndClass ? <option value="N/A">N/A</option> : null}
                    {sizeOptions.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>

                  <label className="modal-label" htmlFor="modal-order-type">
                    Order type
                  </label>
                  <select
                    id="modal-order-type"
                    className="modal-status-select"
                    value={orderTypeDraft}
                    onChange={(e) => setOrderTypeDraft(e.target.value)}
                    disabled={isSaving}
                  >
                    <option value="">— Select order type —</option>
                    {orderTypeOptions.map((ot) => (
                      <option key={ot} value={ot}>
                        {ot}
                      </option>
                    ))}
                  </select>

                  <label className="modal-label" htmlFor="modal-date-received">
                    Received date
                  </label>
                  <input
                    id="modal-date-received"
                    type="date"
                    className="modal-status-select"
                    value={dateReceivedDraft}
                    onChange={(e) => setDateReceivedDraft(e.target.value)}
                    disabled={isSaving}
                    title="Demand / receipt date used in demand reports (falls back to due date when blank)"
                  />

                  <label className="modal-label" htmlFor="modal-due-date">
                    Due date
                  </label>
                  <input
                    id="modal-due-date"
                    type="date"
                    className="modal-status-select"
                    value={dueDateDraft}
                    onChange={(e) => setDueDateDraft(e.target.value)}
                    disabled={isSaving}
                  />

                  {(valve.date_closed ?? '').trim() ? (
                    <>
                      <label className="modal-label" htmlFor="modal-date-completed">
                        {valve.status === 'Completed' || valve.order_type === 'Completed'
                          ? 'Date completed'
                          : 'Date closed'}
                      </label>
                      <input
                        id="modal-date-completed"
                        type="date"
                        className="modal-status-select"
                        value={(valve.date_closed ?? '').trim()}
                        readOnly
                        disabled
                        title="Set automatically when the card moves to Warehouse RTS, Completed, Junked, or Replaced"
                      />
                      <p className="job-card-muted">
                        {valve.status === 'Completed' || valve.order_type === 'Completed'
                          ? 'Date this job was moved to Completed (shipped).'
                          : 'Date this job was closed (Warehouse RTS, Junked, or Replaced).'}
                      </p>
                      {valve.shipment_closed_by || valve.shipment_closed_at ? (
                        <p className="job-card-muted">
                          Shipped / closed by{' '}
                          <strong>{valve.shipment_closed_by?.trim() || '—'}</strong>
                          {valve.shipment_closed_at
                            ? ` · ${new Date(valve.shipment_closed_at).toLocaleString()}`
                            : ''}
                        </p>
                      ) : null}
                    </>
                  ) : null}

                  {valveRelatedJob ? (
                    <>
                      <label className="modal-label" htmlFor="modal-valve-type-details">
                        Valve type
                      </label>
                      <input
                        id="modal-valve-type-details"
                        type="text"
                        className="modal-status-select"
                        list={`job-modal-valve-type-dl-details-${valve.id}`}
                        value={valveTypeDraft}
                        onChange={(e) => setValveTypeDraft(e.target.value)}
                        disabled={isSaving}
                        placeholder="Choose from list or type…"
                      />
                      <datalist id={`job-modal-valve-type-dl-details-${valve.id}`}>
                        {valveTypeSelectOptions.map((v) => (
                          <option key={v} value={v} />
                        ))}
                      </datalist>

                      <JobTestCriteriaFields
                        idPrefix={`job-modal-${valve.id}`}
                        valveType={valveTypeDraft}
                        procedureOptions={testTypeOptions}
                        selected={testTypesDraft}
                        otherText={testTypeOtherDraft}
                        onSelectedChange={setTestTypesDraft}
                        onOtherTextChange={setTestTypeOtherDraft}
                        preTestRequired={preTestRequiredDraft}
                        onPreTestRequiredChange={setPreTestRequiredDraft}
                        preTestLocked={preTestForced}
                        preTestLockReason={preTestForcedReason}
                        disabled={isSaving}
                        layout="modal"
                      />
                    </>
                  ) : (
                    <>
                      <label className="modal-label" htmlFor="modal-material-spec">
                        Material / spec
                      </label>
                      <input
                        id="modal-material-spec"
                        type="text"
                        className="modal-status-select"
                        value={materialSpecDraft}
                        onChange={(e) => setMaterialSpecDraft(e.target.value)}
                        disabled={isSaving}
                      />

                      <label className="modal-label" htmlFor="modal-drawing-po">
                        Drawing / PO number
                      </label>
                      <input
                        id="modal-drawing-po"
                        type="text"
                        className="modal-status-select"
                        value={drawingPoNumberDraft}
                        onChange={(e) => setDrawingPoNumberDraft(e.target.value)}
                        disabled={isSaving}
                      />
                    </>
                  )}
                </>
              ) : (
                <p className="modal-save-hint-subtle">You can view this card but not edit job details.</p>
              )}

              <label className="modal-label" htmlFor="modal-bowl-type">
                Bowl type (inspection checklist)
              </label>
              <select
                id="modal-bowl-type"
                className="modal-status-select"
                value={bowlTypeDraft}
                onChange={(e) => setBowlTypeDraft(e.target.value)}
                disabled={isSaving || !canEditJobDetails}
              >
                <option value="">Auto (from valve type)</option>
                {ITP_BOWL_TYPE_OPTIONS.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.label}
                  </option>
                ))}
              </select>
              <p className="modal-save-hint-subtle">
                Sets inspection sections on the Traveler inspection checklist. Leave Auto to infer from valve type when possible.
              </p>

              <label className="modal-label" htmlFor="modal-pressure-class">
                Pressure class
              </label>
              <select
                id="modal-pressure-class"
                className="modal-status-select"
                value={pressureClassDraft}
                onChange={(e) => setPressureClassDraft(e.target.value)}
                disabled={isSaving || !canEditJobDetails}
              >
                <option value="">— Select pressure class —</option>
                {allowNaSizeAndClass ? <option value="N/A">N/A</option> : null}
                {pressureClassOptions.map((pc) => (
                  <option key={pc} value={pc}>{pc}</option>
                ))}
              </select>

              <label className="modal-label" htmlFor="modal-body-material">
                Body material
              </label>
              <select
                id="modal-body-material"
                className="modal-status-select"
                value={bodyMaterialDraft}
                onChange={(e) => setBodyMaterialDraft(e.target.value)}
                disabled={isSaving || !canEditJobDetails}
              >
                <option value="">— Select body material —</option>
                {bodyMaterialOptions.map((m) => (
                  <option key={m} value={m}>{m}</option>
                ))}
              </select>

              <div className="modal-label">Description</div>
              <textarea
                className="modal-textarea"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Job or valve description"
                rows={4}
                disabled={isSaving || !canEditJobDetails}
              />

              <p className="modal-save-hint">
                Status and turnaround are in the header. Use <strong>Save changes</strong> below for job info, description,
                notes, bowl type, and valve type.
              </p>
            </div>
          ) : null}

          {activeTab === 'itp' ? (
            <div className="job-card-tab-pad job-card-itp-tab">
              <div className="job-card-empty-state job-card-empty-state--large">
                <span className="job-card-empty-icon" aria-hidden>
                  ◇
                </span>
                <p>Open the Inspection &amp; Test Plan in full screen to record body, plug, stem, and the rest of the checklist.</p>
                <button type="button" className="button-primary job-card-itp-open" onClick={onOpenItp} disabled={isSaving}>
                  Open ITP ›
                </button>
              </div>
            </div>
          ) : null}

          {activeTab === 'test-log' ? <div className="job-card-tab-pad">{renderTestLogBody()}</div> : null}

          {activeTab === 'photos' ? (
            <div className="job-card-tab-pad">
              <ValveAttachmentsPanel
                valveRowId={valve.id}
                disabled={isSaving || !canEditJobDetails}
                onListChange={onAttachmentsChanged}
              />
            </div>
          ) : null}

          {activeTab === 'outsourced' ? (
            <div className="job-card-tab-pad">
              <ValveOutsourcedItemsPanel
                valveRowId={valve.id}
                disabled={isSaving || !canEditJobDetails}
                onListChange={() => {
                  onOutsourcedChanged?.()
                  void refreshOutsourcedSummary()
                }}
              />
            </div>
          ) : null}

          {activeTab === 'notes' ? (
            <div className="job-card-tab-pad">
              <div className="modal-label">Internal notes</div>
              <textarea
                className="modal-textarea"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Internal notes, follow-ups, etc."
                rows={12}
                disabled={isSaving || !canEditJobDetails}
              />
              <p className="modal-save-hint-subtle">Saved with the rest of the card when you click Save changes.</p>
            </div>
          ) : null}
        </div>

        <footer className="job-card-footer">
          <button type="button" className="button-secondary" onClick={onCancel} disabled={isSaving}>
            Cancel
          </button>
          <div className="job-card-footer-right">
            <button type="button" className="button-primary" disabled={isSaving || !canEditJobDetails} onClick={save}>
              {isSaving ? 'Saving…' : 'Save changes'}
            </button>
            {onCopy ? (
              <button type="button" className="button-secondary" onClick={onCopy} disabled={isSaving}>
                Copy job
              </button>
            ) : null}
            <button
              type="button"
              className="button-secondary job-card-footer-reprint"
              onClick={reprintJobCard}
              disabled={isSaving}
              title="Reprint production job card"
            >
              Reprint
            </button>
            {onOpenPcms ? (
              <button
                type="button"
                className="button-secondary"
                onClick={onOpenPcms}
                disabled={isSaving}
                title="Fill and print PCMS / RV-1958 test & repair form"
              >
                PCMS
              </button>
            ) : null}
            <button
              type="button"
              className="button-secondary"
              onClick={() => navigate(`/quality-team/incrs/new?valveRowId=${valve.id}`)}
              disabled={isSaving}
              title="Start an Internal Non-Conformance Report for this job"
            >
              Start INCR
            </button>
            <button type="button" className="button-primary job-card-footer-itp" onClick={onOpenItp} disabled={isSaving}>
              Open ITP
            </button>
            <button
              type="button"
              className="button-primary job-card-footer-itp"
              onClick={() => navigate(`/itp/${valve.id}/traveler`)}
              disabled={isSaving}
            >
              Open Traveler
            </button>
            <button
              type="button"
              className="button-secondary job-card-footer-itp"
              onClick={() => navigate(`/traveler/${encodeURIComponent(travelerValveId)}`)}
              disabled={isSaving || !travelerValveId}
              title="Legacy shop traveler form (welding, parts tables)"
            >
              Shop form
            </button>
          </div>
        </footer>
      </div>
    </div>,
    document.body,
  )
}
