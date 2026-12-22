import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useAuth } from '../contexts/AuthContext'
import { raiseItpItemFlag } from '../lib/itpFlagIssue'
import { can, permissionDeniedReason } from '../lib/roles'
import { useToast } from './ToastNotification'
import { ItpFlagIssueModal } from './ItpFlagIssueModal'
import { SignedFileAnchor, SignedFileImg } from './SignedFile'
import {
  deleteItpLibraryAttachment,
  isItpLibraryAttachmentImage,
  isItpLibraryAttachmentPdf,
  uploadItpFlagPhoto,
  uploadItpLibraryAttachment,
} from '../lib/itpLibraryAttachments'
import {
  clampLinePhotoMax,
  clampLinePhotoMin,
  linePhotoRequirementLabel,
  dropdownOptionSource,
  followUpApplies,
  followUpFieldId,
  followUpLabelOf,
  getFieldPhotos,
  getMeasValue,
  isNaAnswer,
  itemRequiresMeasurements,
  itemRequiresPicture,
  markDoneBlockedReason,
  measFieldCurrentlyRequired,
  NA_MEAS_VALUE,
  patchMeasValue,
  pictureFieldMax,
  resolveDropdownChoices,
  resolveJobCardField,
  resolvedMeasFields,
  stampLoggedInTech,
} from '../lib/itpItemRequirements'
import {
  isNameplateTravelerStep,
  mergeNameplateMeasFields,
  nameplateIncompleteReason,
  nameplateValuesFromJobCard,
  prefillExecFromJobCard,
  type JobCardNameplateSource,
} from '../lib/itpTravelerNameplate'
import {
  emptyItemExec,
  emptyItemSel,
  isOpenItpFlag,
  type ItpLibraryAttachment,
  type ItpLibraryItemExec,
  type ItpLibraryItemSel,
  type ItpLibraryPlanPayload,
} from '../types/itpLibraryPlan'
import {
  describeUnlockItemsForValue,
  fieldHasUnlockRoutes,
} from '../lib/itpMeasUnlocks'
import type { ItpMeasFieldDef } from '../types/itpMeasFields'
import type { ItpTravelerReportItem } from '../lib/itpTravelerReport'
import { loadManufacturerDropdownNames } from '../lib/specDocuments'
import { loadLookupOptionsMap } from '../lib/lookupValues'
import { notifyQualityTeamWelderOverride } from '../lib/messages'
import {
  isQualityTeamFlagOwner,
  loadCurrentUserQualityTeamLevel,
} from '../lib/qualityTeam'
import {
  loadTravelerWeldCatalog,
  recordTravelerWeldContinuity,
  selectedWeldIds,
  stepUsesWeldDropdowns,
  travelerWelderBlockReason,
  welderChoiceLabel,
  weldersQualifiedForWps,
  wpsChoiceLabel,
  type TravelerWeldCatalog,
} from '../lib/welderQualifications'
import type { QualityTeamLevel } from '../types/employees'
import {
  PMI_MATERIALS_LOOKUP_CATEGORY,
  type LookupCategory,
} from '../constants/lookupCategories'
import { ItpOptionalNotes } from './ItpOptionalNotes'
import { ItpOemProcedureDocs } from './ItpOemProcedureDocs'
import { stepUsesOemOrProcedure } from '../lib/itpOemProcedure'
import { JobNeededPartsList } from './JobNeededPartsList'
import { OrderReplacementPartsForm } from './OrderReplacementPartsForm'
import {
  ensureMaterialIdentificationItemSel,
  growPmiMaterialsFromExec,
  isOrderReplacementPartsItem,
  isPmiReportFieldLabel,
} from '../lib/itpOrderParts'
import {
  groupValveKeepTechFields,
  valveKeepKeyFromFieldId,
} from '../lib/valveKeepFields'
import type { JobNeededPart, JobNeededPartDraft } from '../lib/jobNeededParts'

type TechFieldSection = { id: string; title: string; fields: ItpMeasFieldDef[] }

function classifyTechField(field: ItpMeasFieldDef): { id: string; title: string } {
  const key = resolveJobCardField(field)
  const label = field.label.trim().toLowerCase()
  if (
    key === 'valve_type' ||
    key === 'size' ||
    key === 'pressure_class' ||
    key === 'body_material' ||
    /\b(outlet|inlet|end\s*connect|connection|trim|figure)\b/.test(label)
  ) {
    return { id: 'valve', title: 'Valve' }
  }
  if (
    key === 'customer' ||
    key === 'po_number' ||
    key === 'due_date' ||
    /customer\s*id|purchase\s*order|\bpo\b/.test(label)
  ) {
    return { id: 'customer', title: 'Customer & job' }
  }
  if (
    key === 'valve_id' ||
    key === 'manufacturer' ||
    /\b(turnaround|location|serial|\bsn\b|manufacturer)\b/.test(label)
  ) {
    return { id: 'ids', title: 'IDs & manufacturer' }
  }
  return { id: 'other', title: 'Other details' }
}

function groupTechFields(fields: ItpMeasFieldDef[]): TechFieldSection[] {
  if (fields.length <= 4) return [{ id: 'all', title: '', fields }]
  const map = new Map<string, TechFieldSection>()
  for (const field of fields) {
    const { id, title } = classifyTechField(field)
    const existing = map.get(id)
    if (existing) existing.fields.push(field)
    else map.set(id, { id, title, fields: [field] })
  }
  const preferred = ['valve', 'customer', 'ids', 'other']
  const extra = [...map.keys()].filter((id) => !preferred.includes(id))
  return [...preferred, ...extra]
    .map((id) => map.get(id))
    .filter((section): section is TechFieldSection => Boolean(section && section.fields.length))
}

function attachmentFromLocalFile(file: File): ItpLibraryAttachment {
  return {
    id: `local-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    fileName: file.name || 'photo.jpg',
    url: URL.createObjectURL(file),
    storagePath: '',
    contentType: file.type || 'image/jpeg',
    uploadedAt: new Date().toISOString(),
    caption: '',
  }
}

type ItpTravelerStepModalProps = {
  item: ItpTravelerReportItem
  sel: ItpLibraryItemSel
  exec: ItpLibraryItemExec
  plan?: ItpLibraryPlanPayload
  valveRowId: number
  /** Job card fields used for “Transfer from job card” on nameplate steps. */
  jobCard: JobCardNameplateSource
  /** Template preview — do not upload photos or persist to a job. */
  previewMode?: boolean
  canSignOffHold: boolean
  signerName: string
  signerUserId: string | null
  saving: boolean
  onClose: () => void
  onSave: (next: { sel: ItpLibraryItemSel; exec: ItpLibraryItemExec }) => Promise<void>
  neededParts?: JobNeededPart[]
  onNeedPart?: () => void
  onSaveNeededPart?: (draft: JobNeededPartDraft) => Promise<boolean>
  onUpsertNeededPart?: (draft: JobNeededPartDraft) => Promise<boolean>
  onRemoveNeededPart?: (id: string) => void
}

export function ItpTravelerStepModal({
  item,
  sel: initialSel,
  exec: initialExec,
  plan,
  valveRowId,
  jobCard,
  previewMode = false,
  canSignOffHold,
  signerName,
  signerUserId,
  saving,
  onClose,
  onSave,
  neededParts = [],
  onNeedPart,
  onSaveNeededPart,
  onUpsertNeededPart,
  onRemoveNeededPart,
}: ItpTravelerStepModalProps) {
  const { showToast } = useToast()
  const { user, username, role } = useAuth()
  const canFlagIssues = can(role, 'flagItpItem')
  const [flagModalOpen, setFlagModalOpen] = useState(false)
  const [flagBusy, setFlagBusy] = useState(false)
  const fileRef = useRef<HTMLInputElement | null>(null)
  const cameraRef = useRef<HTMLInputElement | null>(null)
  const fieldFileRef = useRef<HTMLInputElement | null>(null)
  const fieldCameraRef = useRef<HTMLInputElement | null>(null)
  const [photoFieldId, setPhotoFieldId] = useState<string | null>(null)
  const isNameplate = isNameplateTravelerStep({
    id: item.id,
    name: item.name,
    ref: item.ref,
    requireNameplate: initialSel.requireNameplate || item.requireNameplate,
  })
  const [sel, setSel] = useState<ItpLibraryItemSel>(() => {
    const base = { ...emptyItemSel(), ...initialSel }
    if (item.requirePicture) {
      base.requirePicture = true
      if (!base.pictureLabel.trim()) base.pictureLabel = item.pictureLabel || 'Required photo'
      base.minPhotos = clampLinePhotoMin(base.minPhotos ?? item.minPhotos ?? 1)
      base.maxPhotos = clampLinePhotoMax(base.maxPhotos ?? item.maxPhotos, base.minPhotos)
    }
    return isNameplate
      ? { ...base, requireNameplate: true, measFields: mergeNameplateMeasFields(base.measFields) }
      : base
  })
  const initialFields = isNameplate
    ? mergeNameplateMeasFields(resolvedMeasFields(sel))
    : resolvedMeasFields(sel)
  const [exec, setExec] = useState<ItpLibraryItemExec>(() =>
    prefillExecFromJobCard({ ...emptyItemExec(), ...initialExec }, initialFields, jobCard),
  )
  const [uploading, setUploading] = useState(false)
  const [manufacturerNames, setManufacturerNames] = useState<string[]>([])
  const [lookupOptions, setLookupOptions] = useState<Partial<Record<LookupCategory, string[]>>>({})
  const [weldCatalog, setWeldCatalog] = useState<TravelerWeldCatalog | null>(null)
  const [qualityTeamLevel, setQualityTeamLevel] = useState<QualityTeamLevel>('none')
  const weldOverrideReason = useRef('')
  /** Parts-table photo cells revealed via "Add photos" before Work = Replaced. */
  const [revealedPhotoFields, setRevealedPhotoFields] = useState<Record<string, true>>({})
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [restoreDraftOffer, setRestoreDraftOffer] = useState(false)
  const [removedAttachments, setRemovedAttachments] = useState<ItpLibraryAttachment[]>([])
  const baselineRef = useRef<{ sel: ItpLibraryItemSel; exec: ItpLibraryItemExec } | null>(null)
  const pendingDraftRef = useRef<{ sel: ItpLibraryItemSel; exec: ItpLibraryItemExec } | null>(null)
  const draftKey =
    !previewMode && valveRowId > 0 ? `itp-draft:${valveRowId}:${item.id}` : null

  useEffect(() => {
    const nameplate = isNameplateTravelerStep({
      id: item.id,
      name: item.name,
      ref: item.ref,
      requireNameplate: initialSel.requireNameplate || item.requireNameplate,
    })
    const base = { ...emptyItemSel(), ...initialSel }
    if (item.requirePicture) {
      base.requirePicture = true
      if (!base.pictureLabel.trim()) base.pictureLabel = item.pictureLabel || 'Required photo'
      base.minPhotos = clampLinePhotoMin(base.minPhotos ?? item.minPhotos ?? 1)
      base.maxPhotos = clampLinePhotoMax(base.maxPhotos ?? item.maxPhotos, base.minPhotos)
    }
    const nextSel = nameplate
      ? { ...base, requireNameplate: true, measFields: mergeNameplateMeasFields(base.measFields) }
      : ensureMaterialIdentificationItemSel(item.id, base, {
          valveType: jobCard.valve_type,
        })
    setSel(nextSel)
    const fields = nameplate
      ? mergeNameplateMeasFields(resolvedMeasFields(nextSel))
      : resolvedMeasFields(nextSel)
    const nextExec = prefillExecFromJobCard({ ...emptyItemExec(), ...initialExec }, fields, jobCard)
    setExec(nextExec)
    baselineRef.current = { sel: nextSel, exec: nextExec }
    setRemovedAttachments([])
    setConfirmDiscard(false)
    setRestoreDraftOffer(false)
    pendingDraftRef.current = null
    if (!previewMode && valveRowId > 0) {
      try {
        const raw = window.localStorage.getItem(`itp-draft:${valveRowId}:${item.id}`)
        if (raw) {
          const parsed = JSON.parse(raw) as {
            sel?: ItpLibraryItemSel
            exec?: ItpLibraryItemExec
            draftAt?: string
          }
          const draftAt = String(parsed.draftAt ?? '')
          const savedAt = String(plan?.updatedAt ?? '')
          if (parsed.sel && parsed.exec && draftAt && (!savedAt || draftAt > savedAt)) {
            pendingDraftRef.current = { sel: parsed.sel, exec: parsed.exec }
            setRestoreDraftOffer(true)
          }
        }
      } catch {
        // Ignore unreadable drafts.
      }
    }
  }, [initialSel, initialExec, item, jobCard, plan?.updatedAt, previewMode, valveRowId])

  const measFields = useMemo(() => {
    const resolved = resolvedMeasFields(sel)
    return isNameplate ? mergeNameplateMeasFields(resolved) : resolved
  }, [sel, isNameplate])

  const isInlineDocumentField = (field: ItpMeasFieldDef) => {
    const key = valveKeepKeyFromFieldId(field.id)
    if (key && /^js_pd_.+_(found|left)$/i.test(key)) return true
    return (
      isPmiReportFieldLabel(field.label) ||
      (Boolean(String(field.requiredWhenLabel ?? '').trim()) &&
        Boolean(String(field.requiredWhenValue ?? '').trim()))
    )
  }

  /** Ungated picture fields sit in the Photos block (with step-level photos). */
  const pictureFields = useMemo(
    () => measFields.filter((field) => field.type === 'picture' && !isInlineDocumentField(field)),
    [measFields],
  )
  /** Text / yes-no / PMI report (PDF) stay in field order with technician inputs. */
  const nonPictureFields = useMemo(
    () =>
      measFields.filter(
        (field) => field.type !== 'picture' || isInlineDocumentField(field),
      ),
    [measFields],
  )

  const valveKeepGroups = useMemo(
    () => groupValveKeepTechFields(nonPictureFields),
    [nonPictureFields],
  )
  const measSections = useMemo(
    () => groupTechFields(valveKeepGroups.rest),
    [valveKeepGroups.rest],
  )

  const jobCardSig = [
    jobCard.customer,
    jobCard.size,
    jobCard.pressure_class,
    jobCard.body_material,
    jobCard.material_spec,
    jobCard.due_date,
    jobCard.valve_type,
    jobCard.valve_id,
    jobCard.manufacturer,
  ].join('|')

  useEffect(() => {
    setExec((prev) => prefillExecFromJobCard(prev, measFields, jobCard))
  }, [jobCardSig, measFields, jobCard])
  const needsManufacturerList = useMemo(
    () => measFields.some((field) => dropdownOptionSource(field) === 'manufacturers'),
    [measFields],
  )
  const needsLookupLists = useMemo(
    () =>
      measFields.some(
        (field) =>
          dropdownOptionSource(field) === 'lookup' || Boolean(field.followUpLookupCategory),
      ),
    [measFields],
  )

  useEffect(() => {
    if (!needsManufacturerList) {
      setManufacturerNames([])
      return
    }
    let cancelled = false
    void loadManufacturerDropdownNames().then(({ names, error }) => {
      if (cancelled) return
      setManufacturerNames(names)
      if (error && names.length === 0) showToast(error)
    })
    return () => {
      cancelled = true
    }
  }, [needsManufacturerList, showToast])

  useEffect(() => {
    void loadCurrentUserQualityTeamLevel({ userId: user?.id, username }).then(setQualityTeamLevel)
  }, [user?.id, username])

  useEffect(() => {
    if (!stepUsesWeldDropdowns(resolvedMeasFields(sel))) return
    let cancelled = false
    void loadTravelerWeldCatalog().then((catalog) => {
      if (!cancelled) setWeldCatalog(catalog)
    })
    return () => {
      cancelled = true
    }
  }, [sel])

  useEffect(() => {
    if (!needsLookupLists) return
    let cancelled = false
    void loadLookupOptionsMap().then((map) => {
      if (!cancelled) setLookupOptions(map)
    })
    return () => {
      cancelled = true
    }
  }, [needsLookupLists])

  const requirePicture = itemRequiresPicture(sel)
  const requireMeasurement = itemRequiresMeasurements(sel) || isNameplate
  const photoMin = clampLinePhotoMin(sel.minPhotos)
  const photoMax = clampLinePhotoMax(sel.maxPhotos, photoMin)
  const photoCount = exec.photos?.length ?? 0
  const photosMet = photoCount >= photoMin
  const photosAtMax = photoCount >= photoMax

  const transferFromJobCard = () => {
    const values = nameplateValuesFromJobCard(jobCard)
    setExec((prev) => {
      let next = { ...prev, measValues: { ...prev.measValues } }
      for (const [fieldId, value] of Object.entries(values)) {
        if (!value.trim()) continue
        next = { ...next, ...patchMeasValue(next, fieldId, value) }
      }
      return next
    })
    showToast('Nameplate fields filled from job card — review and save')
  }

  const applyCompleteToggle = async () => {
    if (exec.done || exec.holdPending) {
      setExec((prev) => ({
        ...prev,
        done: false,
        holdPending: false,
        holdSignedOffAt: null,
        holdSignedOffByUserId: null,
        holdSignedOffByName: null,
        checkedOffAt: null,
      }))
      return
    }

    const blocked =
      markDoneBlockedReason(
        isNameplate ? { ...sel, measFields } : sel,
        exec,
      ) ?? (isNameplate ? nameplateIncompleteReason(exec) : null)
    if (blocked) {
      showToast(blocked)
      return
    }

    const weldFields = resolvedMeasFields(sel)
    if (stepUsesWeldDropdowns(weldFields)) {
      const catalog = weldCatalog ?? (await loadTravelerWeldCatalog())
      if (!weldCatalog) setWeldCatalog(catalog)
      const picked = selectedWeldIds(weldFields, (fieldId) => getMeasValue(exec, fieldId))
      const weldBlock = travelerWelderBlockReason({ ...picked, catalog })
      if (weldBlock) {
        const canOverride = isQualityTeamFlagOwner(qualityTeamLevel) || role === 'admin'
        if (!canOverride) {
          showToast(weldBlock)
          return
        }
        const reason = window.prompt(`${weldBlock}\n\nQuality Team override. Enter the reason.`)
        if (!reason?.trim()) return
        weldOverrideReason.current = reason.trim()
      }
    }

    if (sel.holdPoint) {
      if (canSignOffHold) {
        setExec((prev) =>
          stampLoggedInTech(
            {
              ...prev,
              done: true,
              holdPending: false,
              holdSignedOffAt: new Date().toISOString(),
              holdSignedOffByUserId: signerUserId,
              holdSignedOffByName: signerName || 'QC',
              checkedOffAt: new Date().toISOString(),
            },
            signerName,
          ),
        )
        return
      }
      setExec((prev) => stampLoggedInTech({ ...prev, done: false, holdPending: true }, signerName))
      return
    }

    setExec((prev) =>
      stampLoggedInTech(
        { ...prev, done: true, holdPending: false, checkedOffAt: new Date().toISOString() },
        signerName,
      ),
    )
  }

  const addFieldPhotos = async (fieldId: string, fileList: FileList | null) => {
    if (!fileList?.length || uploading) return
    const field = measFields.find((row) => row.id === fieldId)
    const max = pictureFieldMax(field)
    const already = getFieldPhotos(exec, fieldId).length
    const remaining = Math.max(0, max - already)
    if (remaining <= 0) {
      showToast(`This field allows up to ${max} picture${max === 1 ? '' : 's'}`)
      setPhotoFieldId(null)
      if (fieldFileRef.current) fieldFileRef.current.value = ''
      if (fieldCameraRef.current) fieldCameraRef.current.value = ''
      return
    }
    const files = Array.from(fileList).slice(0, remaining)
    if (previewMode) {
      const uploaded = files.map(attachmentFromLocalFile)
      setExec((prev) => ({
        ...prev,
        fieldPhotos: {
          ...(prev.fieldPhotos ?? {}),
          [fieldId]: [...getFieldPhotos(prev, fieldId), ...uploaded],
        },
      }))
      showToast(uploaded.length === 1 ? 'Picture added' : `${uploaded.length} pictures added`)
      setPhotoFieldId(null)
      if (fieldFileRef.current) fieldFileRef.current.value = ''
      if (fieldCameraRef.current) fieldCameraRef.current.value = ''
      return
    }
    setUploading(true)
    try {
      const uploaded: ItpLibraryAttachment[] = []
      for (const file of files) {
        const { attachment, error } = await uploadItpLibraryAttachment(valveRowId, file)
        if (error || !attachment) {
          showToast(error || 'Upload failed')
          continue
        }
        uploaded.push(attachment)
      }
      if (uploaded.length === 0) return
      setExec((prev) => ({
        ...prev,
        fieldPhotos: {
          ...(prev.fieldPhotos ?? {}),
          [fieldId]: [...getFieldPhotos(prev, fieldId), ...uploaded],
        },
      }))
      showToast(uploaded.length === 1 ? 'File added' : `${uploaded.length} files added`)
    } finally {
      setUploading(false)
      setPhotoFieldId(null)
      if (fieldFileRef.current) fieldFileRef.current.value = ''
      if (fieldCameraRef.current) fieldCameraRef.current.value = ''
    }
  }

  const removeFieldPhoto = async (fieldId: string, attachment: ItpLibraryAttachment) => {
    if (uploading) return
    if (!window.confirm(`Remove “${attachment.fileName}”?`)) return
    const dropLocal = () => {
      if (attachment.url.startsWith('blob:')) URL.revokeObjectURL(attachment.url)
      setExec((prev) => ({
        ...prev,
        fieldPhotos: {
          ...(prev.fieldPhotos ?? {}),
          [fieldId]: getFieldPhotos(prev, fieldId).filter((p) => p.id !== attachment.id),
        },
      }))
    }
    if (previewMode || !attachment.storagePath) {
      dropLocal()
      return
    }
    setRemovedAttachments((prev) =>
      prev.some((row) => row.id === attachment.id) ? prev : [...prev, attachment],
    )
    setExec((prev) => ({
      ...prev,
      fieldPhotos: {
        ...(prev.fieldPhotos ?? {}),
        [fieldId]: getFieldPhotos(prev, fieldId).filter((p) => p.id !== attachment.id),
      },
    }))
  }

  const setFieldValue = (fieldId: string, value: string) => {
    setExec((prev) => {
      const measSources = { ...(prev.measSources ?? {}) }
      delete measSources[fieldId]
      return {
        ...prev,
        ...patchMeasValue(prev, fieldId, value),
        measSources,
      }
    })
  }

  const toggleFieldNa = (fieldId: string) => {
    setExec((prev) => {
      const current = getMeasValue(prev, fieldId)
      const measSources = { ...(prev.measSources ?? {}) }
      delete measSources[fieldId]
      return {
        ...prev,
        ...patchMeasValue(prev, fieldId, isNaAnswer(current) ? '' : NA_MEAS_VALUE),
        measSources,
      }
    })
  }

  const renderNaToggle = (fieldId: string, naOn: boolean) => (
    <button
      type="button"
      className={`itp-traveler-na-btn${naOn ? ' on' : ''}`}
      disabled={saving}
      aria-pressed={naOn}
      title={naOn ? 'Clear N/A and enter a value' : 'Mark this field not applicable'}
      onClick={() => toggleFieldNa(fieldId)}
    >
      N/A
    </button>
  )

  const renderFieldHeader = (
    field: ItpMeasFieldDef,
    required: boolean,
    naOn: boolean,
    options?: { naInHeader?: boolean },
  ) => {
    const jobKey = resolveJobCardField(field)
    const fromJobCard = Boolean(jobKey)
    const testLogSource = exec.measSources?.[field.id]
    const testLogDate = testLogSource?.kind === 'test_log' ? testLogSource.testedOn.trim() : ''
    const testLogTester = testLogSource?.kind === 'test_log' ? testLogSource.tester.trim() : ''
    const testLogNote =
      testLogSource?.kind === 'test_log' && (testLogDate || testLogTester)
        ? testLogDate && testLogTester
          ? `From test log ${testLogDate}, ${testLogTester}`
          : testLogDate
            ? `From test log ${testLogDate}`
            : `From test log, ${testLogTester}`
        : null
    return (
      <div className="itp-traveler-step-field-hdr">
        <div className="itp-traveler-step-field-title">
          <span className="itp-traveler-step-field-name">
            {field.label}
            {required ? (
              <span className="itp-traveler-step-field-req" aria-hidden>
                *
              </span>
            ) : null}
          </span>
          {fromJobCard ? <span className="itp-traveler-jobcard-hint">Job card</span> : null}
          {testLogNote ? <span className="itp-traveler-testlog-hint">{testLogNote}</span> : null}
        </div>
        {options?.naInHeader ? renderNaToggle(field.id, naOn) : null}
      </div>
    )
  }

  const renderFieldControl = (fieldId: string, naOn: boolean, control: ReactNode) => (
    <div className="itp-traveler-step-field-control">
      {control}
      {renderNaToggle(fieldId, naOn)}
    </div>
  )

  const valveKeepOptionCode = (raw: string): string => {
    const trimmed = raw.trim()
    if (!trimmed) return '—'
    if (isNaAnswer(trimmed)) return 'N/A'
    const dash = trimmed.match(/^([A-Za-z0-9\[\]#*]+)\s*-/)
    if (dash?.[1]) return dash[1]
    return trimmed.slice(0, 2)
  }

  const renderTechField = (
    field: ItpMeasFieldDef,
    opts?: { compact?: boolean; codeSelect?: boolean },
  ) => {
    const compact = Boolean(opts?.compact)
    const codeSelect = Boolean(opts?.codeSelect)
    const required = measFieldCurrentlyRequired(field, measFields, (fieldId) =>
      getMeasValue(exec, fieldId),
    )
    const value = getMeasValue(exec, field.id)
    const naOn = isNaAnswer(value)
    const gatedBy =
      field.requiredWhenFieldId || field.requiredWhenLabel
        ? measFields.find(
            (candidate) =>
              candidate.id === field.requiredWhenFieldId ||
              candidate.label.trim().toLowerCase() ===
                (field.requiredWhenLabel || '').trim().toLowerCase(),
          )
        : null
    if (field.type === 'picture') {
      const photos = getFieldPhotos(exec, field.id)
      const max = pictureFieldMax(field)
      const met = photos.length > 0
      const atMax = photos.length >= max
      const isPmiReport = isPmiReportFieldLabel(field.label)
      if (compact) {
        const showPhotoControls =
          required || photos.length > 0 || Boolean(revealedPhotoFields[field.id])
        return (
          <div
            key={field.id}
            className={`itp-traveler-step-field itp-traveler-step-field--picture vk-cell-field${
              required && !naOn ? ` itp-traveler-req-photo${met ? ' is-met' : ''}` : ''
            }${naOn ? ' is-na' : ''}${showPhotoControls ? '' : ' vk-cell-field--photo-collapsed'}`}
          >
            {!showPhotoControls ? (
              <button
                type="button"
                className="vk-cell-add-photos"
                disabled={saving}
                onClick={() =>
                  setRevealedPhotoFields((prev) => ({ ...prev, [field.id]: true }))
                }
              >
                Add photos
              </button>
            ) : (
              <>
                {required && !met && !naOn ? (
                  <p className="placeholder-copy vk-cell-hint vk-cell-hint--req">Required</p>
                ) : null}
                {photos.length > 0 ? (
                  <div className="itp-traveler-step-photos-grid vk-cell-photos">
                    {photos.map((photo) => (
                      <div key={photo.id} className="itp-traveler-step-photo">
                        <SignedFileAnchor
                          pathOrUrl={photo.storagePath || photo.url}
                          target="_blank"
                          rel="noreferrer"
                          title={photo.fileName}
                        >
                          {isItpLibraryAttachmentImage(photo) ? (
                            <SignedFileImg pathOrUrl={photo.storagePath || photo.url} alt={photo.fileName} />
                          ) : (
                            <span className="itp-traveler-file-chip">
                              {isItpLibraryAttachmentPdf(photo) ? 'PDF' : 'File'}
                            </span>
                          )}
                        </SignedFileAnchor>
                        <button
                          type="button"
                          className="button-secondary"
                          disabled={saving || uploading}
                          onClick={() => void removeFieldPhoto(field.id, photo)}
                        >
                          ×
                        </button>
                      </div>
                    ))}
                  </div>
                ) : null}
                {!naOn ? (
                  <div className="itp-traveler-req-photo-actions vk-cell-photo-actions">
                    <span className="itp-traveler-photo-count">
                      {photos.length}/{max}
                    </span>
                    <button
                      type="button"
                      className="button-primary"
                      disabled={saving || uploading || atMax}
                      aria-label={`${field.label} upload`}
                      onClick={() => {
                        setPhotoFieldId(field.id)
                        window.setTimeout(() => fieldFileRef.current?.click(), 0)
                      }}
                    >
                      {uploading && photoFieldId === field.id ? '…' : 'Up'}
                    </button>
                    <button
                      type="button"
                      className="button-secondary"
                      disabled={saving || uploading || atMax}
                      aria-label={`${field.label} camera`}
                      onClick={() => {
                        setPhotoFieldId(field.id)
                        window.setTimeout(() => fieldCameraRef.current?.click(), 0)
                      }}
                    >
                      Cam
                    </button>
                  </div>
                ) : null}
              </>
            )}
          </div>
        )
      }
      return (
        <div
          key={field.id}
          className={`itp-traveler-step-field itp-traveler-step-field--picture${
            required && !naOn ? ` itp-traveler-req-photo${met ? ' is-met' : ''}` : ''
          }${naOn ? ' is-na' : ''}`}
        >
          {renderFieldHeader(field, required, naOn, {
            // Conditional uploads (PMI report) must be attached when the gate is Yes.
            // Keep the toggle visible if N/A was already set so the tech can clear it.
            naInHeader: !(gatedBy && required) || naOn,
          })}
          {gatedBy && !required ? (
            <p className="placeholder-copy">
              {isPmiReport
                ? `Upload the PMI report (PDF or image) when ${gatedBy.label} is ${field.requiredWhenValue || 'Yes'}.`
                : `Required when ${gatedBy.label} is ${field.requiredWhenValue || 'Yes'}.`}
            </p>
          ) : null}
          {naOn ? (
            <p className="placeholder-copy">
              {gatedBy && required
                ? `N/A is not allowed when ${gatedBy.label} is ${field.requiredWhenValue || 'Yes'} — clear N/A and upload the report.`
                : 'Marked N/A — no file required on this job.'}
            </p>
          ) : (
            <>
              <p className="placeholder-copy">
                {isPmiReport
                  ? required
                    ? 'Upload the PMI report as a PDF or image (up to ' + max + ').'
                    : gatedBy
                      ? `Optional unless ${gatedBy.label} is ${field.requiredWhenValue || 'Yes'}. PDF or image.`
                      : `Upload the PMI report as a PDF or image (up to ${max}).`
                  : required
                    ? max === 1
                      ? 'Upload 1 file (image or PDF), or take a photo.'
                      : `Upload at least 1 file (up to ${max}). Images or PDF.`
                    : gatedBy
                      ? `Optional unless ${gatedBy.label} is ${field.requiredWhenValue || 'Yes'} (up to ${max}).`
                      : `Optional — up to ${max} file${max === 1 ? '' : 's'} (image or PDF).`}
              </p>
              {photos.length === 0 ? (
                <p className="itp-traveler-req-photo-empty">
                  {required
                    ? isPmiReport
                      ? 'No PMI report yet — upload a PDF or image.'
                      : 'No file yet — this upload is required.'
                    : isPmiReport
                      ? `No PMI report uploaded (0/${max}).`
                      : `No files yet (0/${max}).`}
                </p>
              ) : (
                <div className="itp-traveler-step-photos-grid">
                  {photos.map((photo) => (
                    <div key={photo.id} className="itp-traveler-step-photo">
                      <SignedFileAnchor
                        pathOrUrl={photo.storagePath || photo.url}
                        target="_blank"
                        rel="noreferrer"
                        title={photo.fileName}
                      >
                        {isItpLibraryAttachmentImage(photo) ? (
                          <SignedFileImg pathOrUrl={photo.storagePath || photo.url} alt={photo.fileName} />
                        ) : (
                          <span className="itp-traveler-file-chip">
                            {isItpLibraryAttachmentPdf(photo) ? 'PDF' : 'File'}: {photo.fileName}
                          </span>
                        )}
                      </SignedFileAnchor>
                      <button
                        type="button"
                        className="button-secondary"
                        disabled={saving || uploading}
                        onClick={() => void removeFieldPhoto(field.id, photo)}
                      >
                        Remove
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <div className="itp-traveler-req-photo-actions">
                <span className="itp-traveler-photo-count">
                  {photos.length}/{max}
                </span>
                <button
                  type="button"
                  className="button-primary"
                  disabled={saving || uploading || atMax}
                  onClick={() => {
                    setPhotoFieldId(field.id)
                    window.setTimeout(() => fieldFileRef.current?.click(), 0)
                  }}
                >
                  {uploading && photoFieldId === field.id
                    ? 'Uploading…'
                    : isPmiReport
                      ? 'Upload report'
                      : 'Upload'}
                </button>
                <button
                  type="button"
                  className="button-secondary"
                  disabled={saving || uploading || atMax}
                  onClick={() => {
                    setPhotoFieldId(field.id)
                    window.setTimeout(() => fieldCameraRef.current?.click(), 0)
                  }}
                >
                  Take photo
                </button>
              </div>
            </>
          )}
        </div>
      )
    }

    if (field.type === 'textarea') {
      return (
        <div
          key={field.id}
          className={`itp-traveler-step-field itp-traveler-step-field--wide${compact ? ' vk-cell-field' : ''}${naOn ? ' is-na' : ''}`}
        >
          {compact ? null : renderFieldHeader(field, required, naOn, { naInHeader: true })}
          {naOn ? (
            <input value={NA_MEAS_VALUE} disabled readOnly aria-label={`${field.label} not applicable`} />
          ) : (
            <textarea
              rows={compact ? 2 : 3}
              value={value}
              disabled={saving}
              aria-label={field.label}
              placeholder={required ? 'Required' : 'Optional'}
              onChange={(e) => setFieldValue(field.id, e.target.value)}
            />
          )}
        </div>
      )
    }

    if (field.type === 'dropdown') {
      const weldSource = dropdownOptionSource(field)
      const weldChoices =
        weldSource === 'wps'
          ? (weldCatalog?.wps ?? []).map((row) => ({ value: String(row.id), label: wpsChoiceLabel(row) }))
          : weldSource === 'welder'
            ? (() => {
                const picked = selectedWeldIds(measFields, (fieldId) => getMeasValue(exec, fieldId))
                const qualified = weldCatalog ? weldersQualifiedForWps(weldCatalog, picked.wpsId) : []
                const current = weldCatalog?.welders.find((row) => row.id === value)
                const list = current && !qualified.some((row) => row.id === current.id) ? [current, ...qualified] : qualified
                return list.map((row) => ({ value: row.id, label: welderChoiceLabel(row) }))
              })()
            : null
      const fromList = weldChoices
        ? weldChoices.map((row) => row.value)
        : resolveDropdownChoices(field, {
            manufacturers: manufacturerNames,
            lookups: lookupOptions,
          })
      const options = fromList.some((opt) => isNaAnswer(opt)) ? [...fromList] : [...fromList, NA_MEAS_VALUE]
      if (value && !options.some((opt) => opt === value)) options.unshift(value)
      const optionLabel = (opt: string) => weldChoices?.find((row) => row.value === opt)?.label ?? opt
      const loadingList =
        dropdownOptionSource(field) === 'manufacturers' && manufacturerNames.length === 0
      const showFollowUp = followUpApplies(field, value) && !naOn
      const followUpId = followUpFieldId(field.id)
      const followUpValue = getMeasValue(exec, followUpId)
      const followUpNa = isNaAnswer(followUpValue)
      const followUpChoices = field.followUpLookupCategory
        ? resolveDropdownChoices(
            {
              ...field,
              type: 'dropdown',
              optionSource: 'lookup',
              lookupCategory: field.followUpLookupCategory,
              options: [],
            },
            { manufacturers: manufacturerNames, lookups: lookupOptions },
          )
        : []
      const unlockAdds =
        plan && fieldHasUnlockRoutes(field) && value && !naOn
          ? describeUnlockItemsForValue(plan, field, value)
          : null
      const selectOnChange = (next: string) => {
        setExec((prev) => {
          let patch = patchMeasValue(prev, field.id, next)
          if (!followUpApplies(field, next)) {
            patch = { ...patch, ...patchMeasValue({ ...prev, ...patch }, followUpId, '') }
          }
          return { ...prev, ...patch }
        })
      }
      const selectEl = codeSelect ? (
        <div className="vk-code-select" title={value || undefined}>
          <span className="vk-code-select-face" aria-hidden="true">
            {valveKeepOptionCode(value)}
          </span>
          <select
            className="vk-code-select-input"
            value={value}
            disabled={saving}
            aria-label={field.label}
            title={value || undefined}
            onChange={(e) => selectOnChange(e.target.value)}
          >
            <option value="">{loadingList ? '— Loading —' : '—'}</option>
            {options.map((opt) => (
              <option key={opt} value={opt}>
                {optionLabel(opt)}
              </option>
            ))}
          </select>
        </div>
      ) : (
        <select
          value={value}
          disabled={saving}
          aria-label={field.label}
          onChange={(e) => selectOnChange(e.target.value)}
        >
          <option value="">{loadingList ? '— Loading manufacturers —' : '— Select —'}</option>
          {options.map((opt) => (
            <option key={opt} value={opt}>
              {optionLabel(opt)}
            </option>
          ))}
        </select>
      )
      return (
        <div
          key={field.id}
          className={`itp-traveler-step-field${compact ? ' vk-cell-field' : ''}${naOn ? ' is-na' : ''}`}
        >
          {compact ? null : renderFieldHeader(field, required, naOn)}
          {compact ? (
            <div className="itp-traveler-step-field-control vk-cell-control">{selectEl}</div>
          ) : (
            renderFieldControl(field.id, naOn, selectEl)
          )}
          {!compact && unlockAdds ? (
            <div className="itp-traveler-unlock-preview">
              {unlockAdds.length === 0 ? (
                <span>This choice does not add extra steps.</span>
              ) : (
                <>
                  <div className="itp-traveler-unlock-preview-title">This repair adds:</div>
                  <ul>
                    {unlockAdds.map((row) => (
                      <li key={row.id}>
                        {row.name}
                        {row.shopAreaLabel ? (
                          <span className="itp-template-station-badge">Station: {row.shopAreaLabel}</span>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          ) : null}
          {!compact && showFollowUp ? (
            <label className="itp-traveler-followup">
              <span>
                {followUpLabelOf(field)}
                <span className="itp-traveler-step-field-req" aria-hidden>
                  {' '}
                  *
                </span>
              </span>
              {field.followUpLookupCategory ? (
                <select
                  value={followUpNa ? NA_MEAS_VALUE : followUpValue}
                  disabled={saving}
                  aria-label={followUpLabelOf(field)}
                  onChange={(e) => setFieldValue(followUpId, e.target.value)}
                >
                  <option value="">— Select {followUpLabelOf(field).toLowerCase()} —</option>
                  {followUpChoices.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                  {followUpChoices.some((opt) => isNaAnswer(opt)) ? null : (
                    <option value={NA_MEAS_VALUE}>{NA_MEAS_VALUE}</option>
                  )}
                </select>
              ) : (
                <input
                  type="text"
                  value={followUpNa ? NA_MEAS_VALUE : followUpValue}
                  disabled={saving}
                  placeholder={`${followUpLabelOf(field)} required`}
                  aria-label={followUpLabelOf(field)}
                  onChange={(e) => setFieldValue(followUpId, e.target.value)}
                />
              )}
            </label>
          ) : null}
        </div>
      )
    }

    if (field.type === 'yes_no') {
      return (
        <div
          key={field.id}
          className={`itp-traveler-step-field${compact ? ' vk-cell-field' : ''}${naOn ? ' is-na' : ''}`}
        >
          {compact ? null : renderFieldHeader(field, required, naOn)}
          {compact ? (
            <div className="itp-traveler-step-field-control vk-cell-control">
              <select
                value={value}
                disabled={saving}
                aria-label={field.label}
                onChange={(e) => setFieldValue(field.id, e.target.value)}
              >
                <option value="">—</option>
                <option value="Yes">Yes</option>
                <option value="No">No</option>
                <option value={NA_MEAS_VALUE}>{NA_MEAS_VALUE}</option>
              </select>
            </div>
          ) : (
            renderFieldControl(
              field.id,
              naOn,
              <select
                value={value}
                disabled={saving}
                onChange={(e) => setFieldValue(field.id, e.target.value)}
              >
                <option value="">— Select —</option>
                <option value="Yes">Yes</option>
                <option value="No">No</option>
                <option value={NA_MEAS_VALUE}>{NA_MEAS_VALUE}</option>
              </select>,
            )
          )}
        </div>
      )
    }

    return (
      <div
        key={field.id}
        className={`itp-traveler-step-field${compact ? ' vk-cell-field' : ''}${naOn ? ' is-na' : ''}`}
      >
        {compact ? null : renderFieldHeader(field, required, naOn)}
        {compact ? (
          <div className="itp-traveler-step-field-control vk-cell-control">
            <input
              type={field.type === 'number' ? 'number' : 'text'}
              value={value}
              disabled={saving || naOn}
              readOnly={naOn}
              aria-label={field.label}
              placeholder={required ? 'Required' : ''}
              onChange={(e) => setFieldValue(field.id, e.target.value)}
            />
          </div>
        ) : (
          renderFieldControl(
            field.id,
            naOn,
            <input
              type={field.type === 'number' ? 'number' : 'text'}
              value={value}
              disabled={saving || naOn}
              readOnly={naOn}
              placeholder={required ? 'Enter value' : ''}
              onChange={(e) => setFieldValue(field.id, e.target.value)}
            />,
          )
        )}
      </div>
    )
  }

  const addPhotos = async (fileList: FileList | null) => {
    if (!fileList?.length || uploading) return
    const remaining = Math.max(0, photoMax - (exec.photos?.length ?? 0))
    if (remaining <= 0) {
      showToast(`This step allows up to ${photoMax} photo${photoMax === 1 ? '' : 's'}`)
      if (fileRef.current) fileRef.current.value = ''
      if (cameraRef.current) cameraRef.current.value = ''
      return
    }
    const files = Array.from(fileList).slice(0, remaining)
    if (previewMode) {
      const uploaded = files.map(attachmentFromLocalFile)
      setExec((prev) => ({
        ...prev,
        photos: [...(prev.photos ?? []), ...uploaded],
      }))
      showToast(uploaded.length === 1 ? 'Photo added' : `${uploaded.length} photos added`)
      if (fileRef.current) fileRef.current.value = ''
      if (cameraRef.current) cameraRef.current.value = ''
      return
    }
    setUploading(true)
    try {
      const uploaded: ItpLibraryAttachment[] = []
      for (const file of files) {
        const { attachment, error } = await uploadItpFlagPhoto(valveRowId, item.id, file)
        if (error || !attachment) {
          showToast(error || 'Upload failed')
          continue
        }
        uploaded.push(attachment)
      }
      if (uploaded.length === 0) return
      setExec((prev) => ({
        ...prev,
        photos: [...(prev.photos ?? []), ...uploaded],
      }))
      showToast(uploaded.length === 1 ? 'Photo added' : `${uploaded.length} photos added`)
    } finally {
      setUploading(false)
      if (fileRef.current) fileRef.current.value = ''
      if (cameraRef.current) cameraRef.current.value = ''
    }
  }

  const removePhoto = async (attachment: ItpLibraryAttachment) => {
    if (uploading) return
    if (!window.confirm(`Remove “${attachment.fileName}”?`)) return
    if (attachment.url.startsWith('blob:')) URL.revokeObjectURL(attachment.url)
    if (!previewMode && attachment.storagePath) {
      setRemovedAttachments((prev) =>
        prev.some((row) => row.id === attachment.id) ? prev : [...prev, attachment],
      )
    }
    setExec((prev) => ({
      ...prev,
      photos: (prev.photos ?? []).filter((p) => p.id !== attachment.id),
    }))
  }

  const stepHasUnsavedChanges = () => {
    const baseline = baselineRef.current
    if (!baseline) return removedAttachments.length > 0
    return (
      removedAttachments.length > 0 ||
      JSON.stringify(sel) !== JSON.stringify(baseline.sel) ||
      JSON.stringify(exec) !== JSON.stringify(baseline.exec)
    )
  }

  const clearStepDraft = () => {
    if (!draftKey) return
    try {
      window.localStorage.removeItem(draftKey)
    } catch {
      // Ignore quota / private mode.
    }
  }

  const requestClose = () => {
    if (saving || uploading) return
    if (stepHasUnsavedChanges()) {
      setConfirmDiscard(true)
      return
    }
    onClose()
  }

  const discardAndClose = () => {
    clearStepDraft()
    setConfirmDiscard(false)
    onClose()
  }

  const handleSave = async () => {
    if (isNameplate) {
      const blocked = nameplateIncompleteReason(exec)
      if (blocked && (exec.done || exec.holdPending)) {
        showToast(blocked)
        return
      }
    }
    const stamped = exec.done || exec.holdPending ? stampLoggedInTech(exec, signerName) : exec
    const { exec: withMaterials, added } = previewMode
      ? { exec: stamped, added: [] as string[] }
      : await growPmiMaterialsFromExec(measFields, stamped)
    if (added.length > 0) {
      setLookupOptions((prev) => {
        const current = prev[PMI_MATERIALS_LOOKUP_CATEGORY] ?? []
        const seen = new Set(current.map((opt) => opt.trim().toLowerCase()))
        const merged = [...current]
        for (const grade of added) {
          const key = grade.trim().toLowerCase()
          if (!key || seen.has(key) || key === 'other') continue
          seen.add(key)
          merged.push(grade)
        }
        const withoutOther = merged.filter((opt) => opt.trim().toLowerCase() !== 'other')
        return {
          ...prev,
          [PMI_MATERIALS_LOOKUP_CATEGORY]: [...withoutOther, 'Other'],
        }
      })
    }
    if (withMaterials !== stamped) setExec(withMaterials)
    const notes = withMaterials.notes
    const overrideNote = weldOverrideReason.current
      ? `Welder qualification override: ${weldOverrideReason.current}`
      : ''
    const savedNotes = overrideNote && !notes.includes(overrideNote) ? [notes, overrideNote].filter(Boolean).join('\n') : notes
    const nextSel: ItpLibraryItemSel = isNameplate
      ? { ...sel, notes: savedNotes, measFields }
      : { ...sel, notes: savedNotes }
    try {
      await onSave({
        sel: nextSel,
        exec: { ...withMaterials, notes: savedNotes },
      })
    } catch {
      return
    }
    if (!previewMode) {
      for (const attachment of removedAttachments) {
        const { error } = await deleteItpLibraryAttachment(attachment)
        if (error) showToast(error)
      }
      setRemovedAttachments([])
      clearStepDraft()
    }
    if (!previewMode && withMaterials.done) {
      const fields = isNameplate ? measFields : resolvedMeasFields(sel)
      const picked = selectedWeldIds(fields, (fieldId) => getMeasValue(withMaterials, fieldId))
      if (picked.welderId && picked.wpsId) {
        const continuityError = await recordTravelerWeldContinuity({
          welderEmployeeId: picked.welderId,
          wpsDocumentId: picked.wpsId,
          valveId: String((jobCard as { valve_id?: string }).valve_id ?? ''),
          valveRowId,
          itpItemId: item.id,
          enteredBy: signerName,
        })
        if (continuityError) showToast(continuityError)
      }
      if (weldOverrideReason.current && user?.id) {
        const notified = await notifyQualityTeamWelderOverride({
          valveRowId,
          valveId: String((jobCard as { valve_id?: string }).valve_id ?? ''),
          customer: (jobCard as { customer?: string | null }).customer ?? null,
          itemName: item.name,
          reason: weldOverrideReason.current,
          senderUserId: user.id,
          senderName: signerName,
        })
        if (notified.error) showToast(notified.error)
        weldOverrideReason.current = ''
      }
    }
  }

  const confirmFlagIssue = async (input: { reason: string; photos: ItpLibraryAttachment[] }) => {
    if (previewMode) {
      showToast('Flagging is not available in template preview')
      return
    }
    if (!canFlagIssues) {
      showToast(permissionDeniedReason('flagItpItem'))
      return
    }
    if (!user?.id) {
      showToast('Sign in required to flag an item and notify Quality Team')
      return
    }
    const notes = exec.notes
    const nextSel: ItpLibraryItemSel = isNameplate
      ? { ...sel, notes, measFields }
      : { ...sel, notes }
    const valveId = String(jobCard.valve_id ?? '').trim() || String(valveRowId)
    const customer = jobCard.customer?.trim() || null
    const actor = {
      userId: user.id,
      name: username || signerName || 'Technician',
    }
    setFlagBusy(true)
    try {
      const { toast } = await raiseItpItemFlag({
        currentExec: { ...exec, notes },
        reason: input.reason,
        photos: input.photos,
        actor,
        itemName: item.name,
        valveRowId,
        valveId,
        customer,
        save: async (nextExec) => {
          setExec(nextExec)
          await onSave({ sel: nextSel, exec: nextExec })
        },
      })
      showToast(toast)
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to flag item')
      setFlagBusy(false)
    }
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (flagModalOpen || confirmDiscard) return
      event.preventDefault()
      requestClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  useEffect(() => {
    if (!draftKey) return
    const timer = window.setInterval(() => {
      if (!stepHasUnsavedChanges()) return
      try {
        window.localStorage.setItem(
          draftKey,
          JSON.stringify({
            sel,
            exec,
            draftAt: new Date().toISOString(),
            planUpdatedAt: plan?.updatedAt ?? null,
          }),
        )
      } catch {
        // Ignore quota / private mode.
      }
    }, 2000)
    return () => window.clearInterval(timer)
  }, [draftKey, sel, exec, removedAttachments, plan?.updatedAt])

  const completeLabel = exec.holdPending && !exec.done
    ? canSignOffHold
      ? 'Sign off hold'
      : 'Waiting for hold sign-off'
    : exec.done
      ? 'Mark incomplete'
      : sel.holdPoint
        ? canSignOffHold
          ? 'Complete (sign hold)'
          : 'Request hold sign-off'
        : 'Mark complete'

  return createPortal(
    <div
      className="modal-overlay itp-traveler-step-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="itp-traveler-step-title"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !saving && !uploading) requestClose()
      }}
    >
      <div className={`modal-card itp-traveler-step-modal${measFields.length > 4 ? ' is-wide' : ''}`}>
        <header className="itp-traveler-step-hdr">
          <div className="itp-traveler-step-hdr-main">
            <div className="itp-traveler-step-kicker-row">
              <p className="itp-traveler-step-kicker">{item.secTitle}</p>
              {item.shopAreaLabel ? (
                <span className="itp-template-station-badge">{item.shopAreaLabel}</span>
              ) : null}
              {item.holdPoint ? <span className="itp-traveler-step-hold-badge">Hold point</span> : null}
            </div>
            <h2 id="itp-traveler-step-title">{item.name}</h2>
            {item.ref ? <p className="itp-traveler-step-ref">{item.ref}</p> : null}
          </div>
          <button
            type="button"
            className="button-secondary itp-traveler-step-close"
            disabled={saving || uploading}
            onClick={requestClose}
          >
            Close
          </button>
        </header>

        {restoreDraftOffer ? (
          <div className="itp-traveler-step-body">
            <p className="placeholder-copy" role="status">
              Unsaved entries from earlier are available.
            </p>
            <div className="modal-actions">
              <button
                type="button"
                className="button-primary"
                onClick={() => {
                  const draft = pendingDraftRef.current
                  if (draft) {
                    setSel(draft.sel)
                    setExec(draft.exec)
                  }
                  setRestoreDraftOffer(false)
                }}
              >
                Restore unsaved entries
              </button>
              <button
                type="button"
                className="button-secondary"
                onClick={() => {
                  clearStepDraft()
                  pendingDraftRef.current = null
                  setRestoreDraftOffer(false)
                }}
              >
                Keep saved data
              </button>
            </div>
          </div>
        ) : null}

        <div className="itp-traveler-step-body">
          {stepUsesOemOrProcedure(item.name) || (sel.resourceDocs?.length ?? 0) > 0 ? (
            <ItpOemProcedureDocs
              docs={sel.resourceDocs ?? []}
              valveType={jobCard.valve_type ?? ''}
              readOnly={previewMode}
              onChange={(resourceDocs) => setSel((prev) => ({ ...prev, resourceDocs }))}
            />
          ) : null}

          {isOrderReplacementPartsItem(item.id) && onSaveNeededPart && onUpsertNeededPart ? (
            <OrderReplacementPartsForm
              rows={neededParts}
              canEdit
              saving={saving}
              showBoardLink={!previewMode}
              valveType={jobCard.valve_type ?? ''}
              onSaveKind={onUpsertNeededPart}
              onAddOther={onSaveNeededPart}
              onRemove={onRemoveNeededPart}
            />
          ) : !isOrderReplacementPartsItem(item.id) && onNeedPart ? (
            <JobNeededPartsList
              rows={neededParts.filter((row) => row.itpItemId === item.id)}
              canEdit
              showBoardLink={!previewMode}
              title="Parts requested from this step"
              onAdd={onNeedPart}
              onRemove={onRemoveNeededPart}
            />
          ) : null}

          {requirePicture || pictureFields.length > 0 ? (
            <div className="itp-traveler-step-photos-block">
              {pictureFields.map((field) => renderTechField(field))}
              {requirePicture ? (
                <div
                  className={`itp-traveler-req-photo${photosMet ? ' is-met' : ''}`}
                >
                  <div className="itp-traveler-req-photo-hdr">
                    <h3>
                      {sel.pictureLabel.trim() || (photoMin === 0 ? 'Photos' : 'Required photo')}
                      {photoMin > 0 ? <span>*</span> : null}
                    </h3>
                    <span>
                      {photoCount}/{photoMax}
                      {photoMin === 0
                        ? ' optional'
                        : photoMin === photoMax
                          ? ' required'
                          : ` · ${photoMin} required`}
                    </span>
                  </div>
                  <p className="placeholder-copy">
                    Take a photo with the camera or upload a file.{' '}
                    {photoMin === 0
                      ? `${linePhotoRequirementLabel(photoMin, photoMax)}.`
                      : `This step needs ${
                          photoMin === photoMax
                            ? `${photoMin} photo${photoMin === 1 ? '' : 's'}`
                            : `at least ${photoMin} photo${photoMin === 1 ? '' : 's'} (up to ${photoMax})`
                        } before it can be marked complete.`}
                  </p>
                  {photoCount === 0 ? (
                    <p className="itp-traveler-req-photo-empty">No photo yet.</p>
                  ) : (
                    <div className="itp-traveler-step-photos-grid">
                      {(exec.photos ?? []).map((photo) => (
                        <div key={photo.id} className="itp-traveler-step-photo">
                          <SignedFileAnchor
                            pathOrUrl={photo.storagePath || photo.url}
                            target="_blank"
                            rel="noreferrer"
                            title={photo.fileName}
                          >
                            <SignedFileImg pathOrUrl={photo.storagePath || photo.url} alt={photo.fileName} />
                          </SignedFileAnchor>
                          <button
                            type="button"
                            className="button-secondary"
                            disabled={saving || uploading}
                            onClick={() => void removePhoto(photo)}
                          >
                            Remove
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="itp-traveler-req-photo-actions">
                    <button
                      type="button"
                      className="button-primary"
                      disabled={saving || uploading || photosAtMax}
                      onClick={() => cameraRef.current?.click()}
                    >
                      {uploading ? 'Uploading…' : photosAtMax ? 'Photo limit reached' : 'Take photo'}
                    </button>
                    <button
                      type="button"
                      className="button-secondary"
                      disabled={saving || uploading || photosAtMax}
                      onClick={() => fileRef.current?.click()}
                    >
                      Upload
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}

          {isNameplate ? (
            <div className="itp-traveler-step-meas itp-traveler-step-nameplate">
              <div className="itp-traveler-step-nameplate-hdr">
                <div className="itp-traveler-step-meas-intro">
                  <h3>Nameplate / basic information</h3>
                  <p className="placeholder-copy">
                    Fill every required field, or mark N/A. Job-card values can be edited here.
                  </p>
                </div>
                <button
                  type="button"
                  className="button-secondary"
                  disabled={saving}
                  onClick={transferFromJobCard}
                >
                  Transfer from job card
                </button>
              </div>
              {measSections.map((section) => (
                <section key={section.id} className="itp-traveler-step-section">
                  {section.title ? <h4>{section.title}</h4> : null}
                  <div className="itp-traveler-step-meas-grid">
                    {section.fields.map((field) => renderTechField(field))}
                  </div>
                </section>
              ))}
            </div>
          ) : requireMeasurement &&
            (nonPictureFields.length > 0 ||
              valveKeepGroups.partsRows.length > 0 ||
              valveKeepGroups.dimRows.length > 0 ||
              valveKeepGroups.pdescRows.length > 0) ? (
            <div className="itp-traveler-step-meas">
              <div className="itp-traveler-step-meas-intro">
                <h3>
                  {isOrderReplacementPartsItem(item.id) ? 'Parts record' : 'Technician inputs'}
                </h3>
                <p className="placeholder-copy">
                  {isOrderReplacementPartsItem(item.id)
                    ? 'Record studs, slips, and soft goods details for this job. Mark N/A if a field does not apply.'
                    : valveKeepGroups.partsRows.length > 0 || valveKeepGroups.dimRows.length > 0
                      ? 'ValveKeep form fields. Mark a part “1- Replaced” to require as-found and as-left photos for that part.'
                      : 'Job-card fields fill in automatically. Edit a value or mark N/A if it does not apply.'}
                </p>
              </div>
              {valveKeepGroups.partsRows.length > 0 ? (
                <section className="itp-traveler-step-section vk-table-section">
                  <h4>Parts Details</h4>
                  <div className="vk-table-wrap vk-table-wrap--parts">
                    <table className="vk-parts-table">
                      <thead>
                        <tr>
                          <th>Part</th>
                          <th>Cond</th>
                          <th>Cond 2</th>
                          <th>Work</th>
                          <th>Rec</th>
                          <th>As-found</th>
                          <th>As-left</th>
                        </tr>
                      </thead>
                      <tbody>
                        {valveKeepGroups.partsRows.map((row) => (
                          <tr key={row.partKey}>
                            <td className="vk-part-name-cell">
                              {row.name ? renderTechField(row.name, { compact: true }) : row.partLabel}
                            </td>
                            <td>
                              {row.cond
                                ? renderTechField(row.cond, { compact: true, codeSelect: true })
                                : null}
                            </td>
                            <td>
                              {row.cond2
                                ? renderTechField(row.cond2, { compact: true, codeSelect: true })
                                : null}
                            </td>
                            <td>
                              {row.work
                                ? renderTechField(row.work, { compact: true, codeSelect: true })
                                : null}
                            </td>
                            <td>
                              {row.rec
                                ? renderTechField(row.rec, { compact: true, codeSelect: true })
                                : null}
                            </td>
                            <td>{row.found ? renderTechField(row.found, { compact: true }) : null}</td>
                            <td>{row.left ? renderTechField(row.left, { compact: true }) : null}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              ) : null}
              {valveKeepGroups.dimRows.length > 0 ? (
                <section className="itp-traveler-step-section vk-table-section">
                  <h4>Critical Dimensions</h4>
                  <div className="vk-table-wrap">
                    <table className="vk-dims-table">
                      <thead>
                        <tr>
                          <th>Dimension</th>
                          <th>As Found</th>
                          <th>Mfg</th>
                          <th>Mach. By</th>
                          <th>As Shipped</th>
                        </tr>
                      </thead>
                      <tbody>
                        {valveKeepGroups.dimRows.map((row) => (
                          <tr key={row.dimKey}>
                            <td className="vk-part-name-cell">{row.dimLabel}</td>
                            <td>{row.found ? renderTechField(row.found, { compact: true }) : null}</td>
                            <td>{row.mfg ? renderTechField(row.mfg, { compact: true }) : null}</td>
                            <td>{row.mach ? renderTechField(row.mach, { compact: true }) : null}</td>
                            <td>{row.shipped ? renderTechField(row.shipped, { compact: true }) : null}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              ) : null}
              {valveKeepGroups.pdescRows.length > 0 ? (
                <section className="itp-traveler-step-section vk-table-section">
                  <h4>Parts Description</h4>
                  <div className="vk-table-wrap">
                    <table className="vk-pdesc-table">
                      <thead>
                        <tr>
                          <th>#</th>
                          <th>Part Name</th>
                          <th>Part Number</th>
                          <th>Heat #</th>
                        </tr>
                      </thead>
                      <tbody>
                        {valveKeepGroups.pdescRows.map((row) => (
                          <tr key={row.index}>
                            <td>{row.index}</td>
                            <td>{row.name ? renderTechField(row.name, { compact: true }) : null}</td>
                            <td>{row.number ? renderTechField(row.number, { compact: true }) : null}</td>
                            <td>{row.heat ? renderTechField(row.heat, { compact: true }) : null}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              ) : null}
              {measSections.map((section) => (
                <section key={section.id} className="itp-traveler-step-section">
                  {section.title ? <h4>{section.title}</h4> : null}
                  <div className="itp-traveler-step-meas-grid">
                    {section.fields.map((field) => renderTechField(field))}
                  </div>
                </section>
              ))}
            </div>
          ) : null}

          <p className="itp-traveler-step-tech">
            {exec.done || exec.holdPending
              ? `Checked by ${exec.techInitials || signerName}${
                  exec.checkedOffAt || exec.holdSignedOffAt
                    ? ` · ${new Date(exec.checkedOffAt || exec.holdSignedOffAt || '').toLocaleString()}`
                    : ''
                }`
              : `Tech: ${signerName || 'logged-in user'} (recorded when the line is checked)`}
          </p>

          <ItpOptionalNotes
            notes={exec.notes}
            disabled={saving}
            onChange={(notes) => setExec((prev) => ({ ...prev, notes }))}
          />

          <input
            ref={fieldCameraRef}
            type="file"
            accept="image/*"
            capture="environment"
            hidden
            onChange={(e) => {
              const fieldId = photoFieldId
              if (!fieldId) return
              void addFieldPhotos(fieldId, e.target.files)
            }}
          />
          <input
            ref={fieldFileRef}
            type="file"
            accept="image/*,application/pdf"
            multiple
            hidden
            onChange={(e) => {
              const fieldId = photoFieldId
              if (!fieldId) return
              void addFieldPhotos(fieldId, e.target.files)
            }}
          />

          {!requirePicture && (exec.photos?.length ?? 0) > 0 ? (
            <div className="itp-traveler-step-photos">
              <div className="itp-traveler-step-photos-hdr">
                <h3>
                  Photos
                  <span> ({exec.photos?.length})</span>
                </h3>
              </div>
              <div className="itp-traveler-step-photos-grid">
                {(exec.photos ?? []).map((photo) => (
                  <div key={photo.id} className="itp-traveler-step-photo">
                    <SignedFileAnchor
                      pathOrUrl={photo.storagePath || photo.url}
                      target="_blank"
                      rel="noreferrer"
                      title={photo.fileName}
                    >
                      <SignedFileImg pathOrUrl={photo.storagePath || photo.url} alt={photo.fileName} />
                    </SignedFileAnchor>
                    <button
                      type="button"
                      className="button-secondary"
                      disabled={saving || uploading}
                      onClick={() => void removePhoto(photo)}
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          <input
            ref={cameraRef}
            type="file"
            accept="image/*"
            capture="environment"
            hidden
            onChange={(e) => void addPhotos(e.target.files)}
          />
          <input
            ref={fileRef}
            type="file"
            accept="image/*,application/pdf"
            multiple
            hidden
            onChange={(e) => void addPhotos(e.target.files)}
          />

          {exec.holdSignedOffByName && exec.done ? (
            <p className="itp-traveler-step-hold-note">
              Hold signed off by {exec.holdSignedOffByName}
              {exec.holdSignedOffAt ? ` · ${new Date(exec.holdSignedOffAt).toLocaleString()}` : ''}
            </p>
          ) : null}
        </div>

        <footer className="itp-traveler-step-footer">
          <button
            type="button"
            className="button-secondary"
            disabled={saving || uploading}
            onClick={applyCompleteToggle}
          >
            {completeLabel}
          </button>
          <div className="itp-traveler-step-footer-right">
            {!previewMode && canFlagIssues ? (
              <button
                type="button"
                className={`button-secondary${isOpenItpFlag(exec) ? ' itp-library-flag-btn on' : ''}`}
                disabled={saving || uploading || flagBusy || isOpenItpFlag(exec)}
                title={
                  isOpenItpFlag(exec)
                    ? 'Already flagged — Quality Team will see it on QA/QC'
                    : 'Flag this step for Quality Team'
                }
                onClick={() => setFlagModalOpen(true)}
              >
                {isOpenItpFlag(exec) ? '⚑ Flagged' : '⚑ Flag for QC'}
              </button>
            ) : null}
            <button type="button" className="button-secondary" disabled={saving || uploading || flagBusy} onClick={requestClose}>
              Cancel
            </button>
            <button
              type="button"
              className="button-primary"
              disabled={saving || uploading || flagBusy}
              onClick={() => void handleSave()}
            >
              {saving || flagBusy ? 'Saving…' : 'Save step'}
            </button>
          </div>
        </footer>
      </div>
      {confirmDiscard ? (
        <div className="modal-overlay" role="dialog" aria-modal="true" aria-labelledby="itp-step-discard-title">
          <div className="modal-card">
            <h2 id="itp-step-discard-title">Discard changes to this step?</h2>
            <div className="modal-actions">
              <button type="button" className="button-secondary" onClick={() => setConfirmDiscard(false)}>
                Keep editing
              </button>
              <button type="button" className="button-primary" onClick={discardAndClose}>
                Discard
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {flagModalOpen ? (
        <ItpFlagIssueModal
          valveRowId={valveRowId}
          itemId={item.id}
          itemName={item.name}
          busy={flagBusy || saving}
          onCancel={() => {
            if (!flagBusy) setFlagModalOpen(false)
          }}
          onConfirm={(input) => void confirmFlagIssue(input)}
          showToast={showToast}
        />
      ) : null}
    </div>,
    document.body,
  )
}
