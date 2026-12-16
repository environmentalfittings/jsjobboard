import QRCode from 'qrcode'
import { supabase } from './supabase'
import { loadLookupOptionsMap, addLookupValue } from './lookupValues'
import { API_TRIMS, PRESSURE_CLASSES, VALVE_SIZES } from '../constants/jobLookups'
import { attachmentPublicUrl, VALVE_ATTACHMENTS_BUCKET } from './valveAttachments'

export type InventoryRecord = {
  id: string
  customer: string | null
  manufacturer_id: string | null
  manufacturer_name: string | null
  valve_type_id: string | null
  valve_type_label: string | null
  body_material: string | null
  api_trim: string | null
  size: string | null
  pressure: string | null
  operator: string | null
  customer_id_no: string | null
  notes: string | null
  js_inventory_id: string | null
  origin: string | null
  condition: InventoryCondition | null
  manufacturer_serial_no: string | null
  repair_tag_number: string | null
  document_url: string | null
  document_name: string | null
  document_storage_path: string | null
  traveler_link: string | null
  hf_acid: boolean
  is_valve_part: boolean
  part_type: string | null
  removed_at: string | null
  removed_reason: string | null
  removed_po_number: string | null
  removed_destination_valve_id: string | null
  removed_by_user_id: string | null
  removed_by_name: string | null
  image_url: string | null
  valve_image_url: string | null
  tag_image_url: string | null
  qr_code_data_url: string | null
  created_at: string
  updated_at: string
}

export type InventoryFormState = {
  jsInventoryId: string
  customer: string
  manufacturerName: string
  valveType: string
  bodyMaterial: string
  apiTrim: string
  size: string
  pressure: string
  operator: string
  customerIdNo: string
  origin: string
  originOther: string
  condition: InventoryCondition | ''
  manufacturerSerialNo: string
  repairTagNumber: string
  travelerLink: string
  notes: string
  hfAcid: boolean
  /** When true, this item is a valve part; otherwise it is a complete valve. */
  isValvePart: boolean
  partType: string
  /** Required when adding (or restoring) an item — logged in inventory_events. */
  changeReason: string
}

export type InventoryEventType = 'added' | 'removed' | 'restored'

export type InventoryEvent = {
  id: number
  inventory_id: string
  event_type: InventoryEventType
  reason: string
  po_number: string | null
  js_inventory_id: string | null
  customer: string | null
  customer_id_no: string | null
  created_by_user_id: string | null
  created_by_name: string | null
  created_at: string
}

export type InventoryPhotoDraft = {
  file: File | null
  previewUrl: string | null
  existingUrl: string | null
}

export type InventoryDocumentDraft = {
  file: File | null
  existingUrl: string | null
  existingName: string | null
  existingPath: string | null
}

export const INVENTORY_OPERATORS = [
  'Handwheel',
  'Lever',
  'Bare stem',
  'Gear Op.',
  'Air Act.',
  'Electric Act.',
  'Other',
] as const
export const INVENTORY_ORIGINS = ['JS Warehouse', 'JS Yard', 'JS Cage', 'other'] as const
/** Stored/displayed valve type when the item is a valve part. */
export const INVENTORY_PART_VALVE_TYPE_LABEL = 'Part'
export const INVENTORY_CONDITIONS = [
  { value: 'new', label: 'New' },
  { value: 'reconditioned', label: 'Reconditioned' },
] as const
export type InventoryCondition = (typeof INVENTORY_CONDITIONS)[number]['value']
export const INVENTORY_MAX_IMAGE_BYTES = 8 * 1024 * 1024
export const INVENTORY_MAX_DOCUMENT_BYTES = 20 * 1024 * 1024
/** Abort hung Storage uploads (large PDFs / flaky networks / OneDrive placeholders). */
export const INVENTORY_UPLOAD_TIMEOUT_MS = 90_000
export const JS_INVENTORY_ID_PREFIX = 'JS-INV-'
export const JS_INVENTORY_ID_START = 1001

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`${label} timed out after ${Math.round(ms / 1000)}s — try a smaller file or check your connection`))
        }, ms)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/** Fail fast when Windows/OneDrive has not downloaded the local file yet. */
export async function assertInventoryFileReadable(
  file: File,
  timeoutMs = 8_000,
): Promise<string | null> {
  try {
    await withTimeout(file.slice(0, Math.min(64, Math.max(file.size, 1))).arrayBuffer(), timeoutMs, 'Reading file')
    return null
  } catch (error) {
    return error instanceof Error
      ? error.message
      : 'Could not read that file — if it is on OneDrive/SharePoint, open it once locally first'
  }
}

export type InventoryOriginOption = (typeof INVENTORY_ORIGINS)[number]

export function inventoryConditionLabel(condition: string | null | undefined): string {
  if (condition === 'new') return 'New'
  if (condition === 'reconditioned') return 'Reconditioned'
  return ''
}

/** Normalize a pasted traveler / SharePoint link for storage and opening. */
export function normalizeTravelerLink(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return trimmed
  return `https://${trimmed}`
}

export function formatJsInventoryId(sequence: number): string {
  return `${JS_INVENTORY_ID_PREFIX}${sequence}`
}

export function parseJsInventorySequence(raw: string | null | undefined): number | null {
  const value = String(raw ?? '').trim().toUpperCase()
  if (!value) return null
  // JS-INV-2001 (canonical), plus common variants people type/say aloud.
  const match =
    new RegExp(`^${JS_INVENTORY_ID_PREFIX}(\\d+)$`, 'i').exec(value) ||
    /^JS[\s_-]*INV(?:ENTORY)?[\s_-]*(\d+)$/i.exec(value) ||
    /^(\d{3,})$/.exec(value)
  if (!match) return null
  const n = Number(match[1])
  return Number.isFinite(n) ? n : null
}

async function jsInventoryIdExists(id: string): Promise<boolean> {
  const { data, error } = await supabase
    .from('inventory')
    .select('id')
    .eq('js_inventory_id', id)
    .limit(1)
  if (error) return false
  return (data?.length ?? 0) > 0
}

/**
 * Next unused JS-INV-#### based on existing rows (starts at 1001).
 * Pages through every row — PostgREST/Supabase often caps a single response at ~1000,
 * so a plain .limit(5000) without paging can miss the true max and reuse an ID.
 */
export async function allocateNextJsInventoryId(): Promise<{ id: string; error: string | null }> {
  const pageSize = 1000
  let from = 0
  let max = JS_INVENTORY_ID_START - 1
  let lastError: string | null = null

  for (;;) {
    const { data, error } = await supabase
      .from('inventory')
      .select('js_inventory_id')
      .not('js_inventory_id', 'is', null)
      .range(from, from + pageSize - 1)

    if (error) {
      lastError = error.message
      break
    }

    const rows = data ?? []
    for (const row of rows) {
      const sequence = parseJsInventorySequence(
        (row as { js_inventory_id?: string | null }).js_inventory_id,
      )
      if (sequence != null && sequence > max) max = sequence
    }

    if (rows.length < pageSize) break
    from += pageSize
    // Safety cap so a runaway table cannot hang the modal forever.
    if (from >= 50_000) break
  }

  if (lastError && max < JS_INVENTORY_ID_START) {
    return { id: formatJsInventoryId(JS_INVENTORY_ID_START), error: lastError }
  }

  let candidate = max + 1
  while (candidate < max + 100) {
    const id = formatJsInventoryId(candidate)
    // Confirm the candidate is free (handles races and non-canonical legacy IDs).
    const taken = await jsInventoryIdExists(id)
    if (!taken) return { id, error: null }
    candidate += 1
  }

  return { id: formatJsInventoryId(candidate), error: lastError }
}

/** Split a stored origin into dropdown value + optional custom text for "other". */
export function splitInventoryOrigin(raw: string | null | undefined): {
  origin: string
  originOther: string
} {
  const value = String(raw ?? '').trim()
  if (!value) return { origin: '', originOther: '' }
  if ((INVENTORY_ORIGINS as readonly string[]).includes(value) && value !== 'other') {
    return { origin: value, originOther: '' }
  }
  if (value === 'other') return { origin: 'other', originOther: '' }
  return { origin: 'other', originOther: value }
}

export function resolveInventoryOrigin(origin: string, originOther: string): string {
  const selected = origin.trim()
  if (!selected) return ''
  if (selected === 'other') return originOther.trim() || 'other'
  return selected
}

/** Human-readable location label for list views (warehouse, yard, custom text, etc.). */
export function formatInventoryLocationLabel(raw: string | null | undefined): string {
  const value = String(raw ?? '').trim()
  if (!value) return ''
  if (value === 'other') return 'Other'
  return value
}

export function inventoryHasMtrPdf(row: Pick<InventoryRecord, 'document_url'>): boolean {
  return Boolean(row.document_url?.trim())
}

export function inventoryHasTravelerLink(row: Pick<InventoryRecord, 'traveler_link'>): boolean {
  return Boolean(row.traveler_link?.trim())
}

/** Single label for list filters: MTR PDF, traveler link, both, or none. */
export function inventoryAttachmentLabel(
  row: Pick<InventoryRecord, 'document_url' | 'traveler_link'>,
): string {
  const hasPdf = inventoryHasMtrPdf(row)
  const hasLink = inventoryHasTravelerLink(row)
  if (hasPdf && hasLink) return 'MTR PDF + traveler link'
  if (hasPdf) return 'MTR PDF'
  if (hasLink) return 'Traveler link'
  return 'None'
}

const PRODUCTION_APP_ORIGIN = 'https://jsjobboard.vercel.app'

export const INVENTORY_SELECT =
  'id,customer,manufacturer_id,manufacturer_name,valve_type_id,body_material,api_trim,size,pressure,operator,customer_id_no,notes,js_inventory_id,origin,image_url,created_at,updated_at'

const INVENTORY_CONDITION_SELECT =
  'condition,manufacturer_serial_no,repair_tag_number,document_url,document_name,document_storage_path,traveler_link'

const INVENTORY_REMOVAL_SELECT =
  'removed_at,removed_reason,removed_po_number,removed_destination_valve_id,removed_by_user_id,removed_by_name'

type InventoryRow = {
  id: string
  customer: string | null
  manufacturer_id: string | null
  manufacturer_name: string | null
  valve_type_id: string | null
  body_material: string | null
  api_trim: string | null
  size: string | null
  pressure: string | null
  operator: string | null
  customer_id_no: string | null
  notes: string | null
  js_inventory_id: string | null
  origin: string | null
  image_url: string | null
  valve_image_url?: string | null
  tag_image_url?: string | null
  qr_code_data_url?: string | null
  hf_acid?: boolean | null
  is_valve_part?: boolean | null
  part_type?: string | null
  condition?: string | null
  manufacturer_serial_no?: string | null
  repair_tag_number?: string | null
  document_url?: string | null
  document_name?: string | null
  document_storage_path?: string | null
  traveler_link?: string | null
  removed_at?: string | null
  removed_reason?: string | null
  removed_po_number?: string | null
  removed_destination_valve_id?: string | null
  removed_by_user_id?: string | null
  removed_by_name?: string | null
  created_at: string
  updated_at: string
  valve_types?: { label: string | null } | { label: string | null }[] | null
}

type PackedMedia = {
  valveImageUrl?: string | null
  tagImageUrl?: string | null
  qrCodeDataUrl?: string | null
  hfAcid?: boolean
  isValvePart?: boolean
}

export function emptyInventoryForm(): InventoryFormState {
  return {
    jsInventoryId: '',
    customer: '',
    manufacturerName: '',
    valveType: '',
    bodyMaterial: '',
    apiTrim: '',
    size: '',
    pressure: '',
    operator: '',
    customerIdNo: '',
    origin: '',
    originOther: '',
    condition: '',
    manufacturerSerialNo: '',
    repairTagNumber: '',
    travelerLink: '',
    notes: '',
    hfAcid: false,
    isValvePart: false,
    partType: '',
    changeReason: '',
  }
}

export function emptyPhotoDraft(existingUrl: string | null = null): InventoryPhotoDraft {
  return { file: null, previewUrl: existingUrl, existingUrl }
}

export function emptyDocumentDraft(
  existing?: Pick<InventoryRecord, 'document_url' | 'document_name' | 'document_storage_path'> | null,
): InventoryDocumentDraft {
  return {
    file: null,
    existingUrl: existing?.document_url ?? null,
    existingName: existing?.document_name ?? null,
    existingPath: existing?.document_storage_path ?? null,
  }
}

function normalizeInventoryCondition(raw: string | null | undefined): InventoryCondition | null {
  const value = String(raw ?? '').trim().toLowerCase()
  if (value === 'new' || value === 'reconditioned') return value
  return null
}

function unpackMedia(raw: string | null | undefined): PackedMedia {
  const value = String(raw ?? '').trim()
  if (!value) return {}
  if (value.startsWith('{')) {
    try {
      const parsed = JSON.parse(value) as Record<string, unknown>
      return {
        valveImageUrl:
          (typeof parsed.valveImageUrl === 'string' && parsed.valveImageUrl) ||
          (typeof parsed.v === 'string' && parsed.v) ||
          null,
        tagImageUrl:
          (typeof parsed.tagImageUrl === 'string' && parsed.tagImageUrl) ||
          (typeof parsed.t === 'string' && parsed.t) ||
          null,
        qrCodeDataUrl:
          (typeof parsed.qrCodeDataUrl === 'string' && parsed.qrCodeDataUrl) ||
          (typeof parsed.q === 'string' && parsed.q) ||
          null,
        hfAcid: parsed.hfAcid === true || parsed.hf_acid === true,
        isValvePart: parsed.isValvePart === true || parsed.is_valve_part === true,
      }
    } catch {
      return { valveImageUrl: value }
    }
  }
  return { valveImageUrl: value }
}

function packMedia(media: PackedMedia): string | null {
  const valveImageUrl = media.valveImageUrl?.trim() || null
  const tagImageUrl = media.tagImageUrl?.trim() || null
  const qrCodeDataUrl = media.qrCodeDataUrl?.trim() || null
  const hfAcid = Boolean(media.hfAcid)
  const isValvePart = Boolean(media.isValvePart)
  if (!valveImageUrl && !tagImageUrl && !qrCodeDataUrl && !hfAcid && !isValvePart) return null
  return JSON.stringify({ valveImageUrl, tagImageUrl, qrCodeDataUrl, hfAcid, isValvePart })
}

export function inventoryToForm(row: InventoryRecord): InventoryFormState {
  const originParts = splitInventoryOrigin(row.origin)
  return {
    jsInventoryId: row.js_inventory_id ?? '',
    customer: row.customer ?? '',
    manufacturerName: row.manufacturer_name ?? '',
    valveType: row.valve_type_label || row.valve_type_id || '',
    bodyMaterial: row.body_material ?? '',
    apiTrim: row.api_trim ?? '',
    size: row.size ?? '',
    pressure: row.pressure ?? '',
    operator: row.operator ?? '',
    customerIdNo: row.customer_id_no ?? '',
    origin: originParts.origin,
    originOther: originParts.originOther,
    condition: row.condition ?? '',
    manufacturerSerialNo: row.manufacturer_serial_no ?? '',
    repairTagNumber: row.repair_tag_number ?? '',
    travelerLink: row.traveler_link ?? '',
    notes: row.notes ?? '',
    hfAcid: Boolean(row.hf_acid),
    isValvePart: Boolean(row.is_valve_part),
    partType: row.part_type ?? '',
    changeReason: '',
  }
}

function mapInventoryRow(
  row: InventoryRow,
  options?: { includeQr?: boolean },
): InventoryRecord {
  const includeQr = options?.includeQr !== false
  const joined = row.valve_types
  const label = Array.isArray(joined) ? joined[0]?.label : joined?.label
  const packed = unpackMedia(row.image_url)
  const valveImageUrl = row.valve_image_url?.trim() || packed.valveImageUrl || null
  const tagImageUrl = row.tag_image_url?.trim() || packed.tagImageUrl || null
  const qrCodeDataUrl = includeQr
    ? row.qr_code_data_url?.trim() || packed.qrCodeDataUrl || null
    : null
  return {
    id: row.id,
    customer: row.customer,
    manufacturer_id: row.manufacturer_id,
    manufacturer_name: row.manufacturer_name,
    valve_type_id: row.valve_type_id,
    valve_type_label: label ?? row.valve_type_id,
    body_material: row.body_material,
    api_trim: row.api_trim,
    size: row.size,
    pressure: row.pressure,
    operator: row.operator,
    customer_id_no: row.customer_id_no,
    notes: row.notes,
    js_inventory_id: row.js_inventory_id,
    origin: row.origin,
    condition: normalizeInventoryCondition(row.condition),
    manufacturer_serial_no: row.manufacturer_serial_no?.trim() || null,
    repair_tag_number: row.repair_tag_number?.trim() || null,
    document_url: row.document_url?.trim() || null,
    document_name: row.document_name?.trim() || null,
    document_storage_path: row.document_storage_path?.trim() || null,
    traveler_link: row.traveler_link?.trim() || null,
    hf_acid: row.hf_acid === true || packed.hfAcid === true,
    is_valve_part: row.is_valve_part === true || packed.isValvePart === true,
    part_type: row.part_type?.trim() || null,
    removed_at: row.removed_at?.trim() || null,
    removed_reason: row.removed_reason?.trim() || null,
    removed_po_number: row.removed_po_number?.trim() || null,
    removed_destination_valve_id: row.removed_destination_valve_id?.trim() || null,
    removed_by_user_id: row.removed_by_user_id ? String(row.removed_by_user_id) : null,
    removed_by_name: row.removed_by_name?.trim() || null,
    image_url: row.image_url,
    valve_image_url: valveImageUrl,
    tag_image_url: tagImageUrl,
    qr_code_data_url: qrCodeDataUrl,
    created_at: row.created_at,
    updated_at: row.updated_at,
  }
}

export function isInventoryRemoved(row: Pick<InventoryRecord, 'removed_at'>): boolean {
  return Boolean(row.removed_at?.trim())
}

export function inventoryEventLabel(eventType: string): string {
  if (eventType === 'added') return 'Added'
  if (eventType === 'removed') return 'Removed'
  if (eventType === 'restored') return 'Added back'
  return eventType
}

/** Type column value — valve parts always show as Part. */
export function inventoryValveTypeDisplay(
  row: Pick<InventoryRecord, 'is_valve_part' | 'valve_type_label' | 'valve_type_id'>,
): string {
  if (row.is_valve_part) {
    return row.valve_type_label?.trim() || INVENTORY_PART_VALVE_TYPE_LABEL
  }
  return row.valve_type_label?.trim() || row.valve_type_id?.trim() || ''
}

const INVENTORY_FULL_SELECT = `${INVENTORY_SELECT},valve_image_url,tag_image_url,qr_code_data_url,hf_acid,is_valve_part,part_type,${INVENTORY_CONDITION_SELECT},${INVENTORY_REMOVAL_SELECT},valve_types(label)`

/** Lean list columns — skips qr_code_data_url (often large base64) and packed image_url JSON. */
const INVENTORY_LIST_SELECT = `id,customer,manufacturer_id,manufacturer_name,valve_type_id,body_material,api_trim,size,pressure,operator,customer_id_no,notes,js_inventory_id,origin,valve_image_url,tag_image_url,hf_acid,is_valve_part,part_type,${INVENTORY_CONDITION_SELECT},${INVENTORY_REMOVAL_SELECT},created_at,updated_at,valve_types(label)`

const INVENTORY_LIST_SELECT_FALLBACKS = [
  `id,customer,manufacturer_id,manufacturer_name,valve_type_id,body_material,api_trim,size,pressure,operator,customer_id_no,notes,js_inventory_id,origin,valve_image_url,tag_image_url,hf_acid,is_valve_part,part_type,${INVENTORY_CONDITION_SELECT},created_at,updated_at,valve_types(label)`,
  `id,customer,manufacturer_id,manufacturer_name,valve_type_id,body_material,api_trim,size,pressure,operator,customer_id_no,notes,js_inventory_id,origin,valve_image_url,tag_image_url,hf_acid,is_valve_part,part_type,created_at,updated_at,valve_types(label)`,
  `id,customer,manufacturer_id,manufacturer_name,valve_type_id,body_material,api_trim,size,pressure,operator,customer_id_no,notes,js_inventory_id,origin,valve_image_url,tag_image_url,created_at,updated_at,valve_types(label)`,
] as const

async function logInventoryEvent(options: {
  inventoryId: string
  eventType: InventoryEventType
  reason: string
  poNumber?: string | null
  record?: Pick<InventoryRecord, 'js_inventory_id' | 'customer' | 'customer_id_no'> | null
  createdByUserId?: string | null
  createdByName?: string | null
}): Promise<{ error: string | null }> {
  const reason = options.reason.trim()
  if (!reason) return { error: 'A reason is required' }

  const { error } = await supabase.from('inventory_events').insert({
    inventory_id: options.inventoryId,
    event_type: options.eventType,
    reason,
    po_number: options.poNumber?.trim() || null,
    js_inventory_id: options.record?.js_inventory_id ?? null,
    customer: options.record?.customer ?? null,
    customer_id_no: options.record?.customer_id_no ?? null,
    created_by_user_id: options.createdByUserId ?? null,
    created_by_name: options.createdByName?.trim() || null,
  })

  if (!error) return { error: null }
  if (/inventory_events|schema cache|does not exist/i.test(error.message)) {
    return {
      error: 'Run supabase/migration-inventory-events.sql in Supabase to keep add/remove history.',
    }
  }
  return { error: error.message }
}

export async function loadInventoryEvents(): Promise<{ data: InventoryEvent[]; error: string | null }> {
  const { data, error } = await supabase
    .from('inventory_events')
    .select(
      'id,inventory_id,event_type,reason,po_number,js_inventory_id,customer,customer_id_no,created_by_user_id,created_by_name,created_at',
    )
    .order('created_at', { ascending: false })
    .limit(2000)

  if (error) {
    if (/inventory_events|schema cache|does not exist/i.test(error.message)) {
      return { data: [], error: null }
    }
    return { data: [], error: error.message }
  }

  return {
    data: ((data ?? []) as InventoryEvent[]).map((row) => ({
      ...row,
      id: Number(row.id),
      inventory_id: String(row.inventory_id),
      event_type: row.event_type,
      reason: String(row.reason ?? ''),
      po_number: row.po_number ? String(row.po_number) : null,
      js_inventory_id: row.js_inventory_id ? String(row.js_inventory_id) : null,
      customer: row.customer ? String(row.customer) : null,
      customer_id_no: row.customer_id_no ? String(row.customer_id_no) : null,
      created_by_user_id: row.created_by_user_id ? String(row.created_by_user_id) : null,
      created_by_name: row.created_by_name ? String(row.created_by_name) : null,
      created_at: String(row.created_at),
    })),
    error: null,
  }
}

/** All events for one customer (for accurate report period counts). */
export async function loadInventoryEventsForCustomer(
  customer: string,
): Promise<{ data: InventoryEvent[]; error: string | null }> {
  const name = customer.trim()
  if (!name) return { data: [], error: null }

  const { data, error } = await supabase
    .from('inventory_events')
    .select(
      'id,inventory_id,event_type,reason,po_number,js_inventory_id,customer,customer_id_no,created_by_user_id,created_by_name,created_at',
    )
    .ilike('customer', name)
    .order('created_at', { ascending: false })
    .limit(5000)

  if (error) {
    if (/inventory_events|schema cache|does not exist/i.test(error.message)) {
      return { data: [], error: null }
    }
    // ilike may fail on some setups — fall back to unfiltered load
    const fallback = await loadInventoryEvents()
    if (fallback.error) return fallback
    const key = name.toLowerCase()
    return {
      data: fallback.data.filter((event) => (event.customer ?? '').trim().toLowerCase() === key),
      error: null,
    }
  }

  return {
    data: ((data ?? []) as InventoryEvent[]).map((row) => ({
      ...row,
      id: Number(row.id),
      inventory_id: String(row.inventory_id),
      event_type: row.event_type,
      reason: String(row.reason ?? ''),
      po_number: row.po_number ? String(row.po_number) : null,
      js_inventory_id: row.js_inventory_id ? String(row.js_inventory_id) : null,
      customer: row.customer ? String(row.customer) : null,
      customer_id_no: row.customer_id_no ? String(row.customer_id_no) : null,
      created_by_user_id: row.created_by_user_id ? String(row.created_by_user_id) : null,
      created_by_name: row.created_by_name ? String(row.created_by_name) : null,
      created_at: String(row.created_at),
    })),
    error: null,
  }
}

export async function loadRemovedInventoryRecords(): Promise<{
  data: InventoryRecord[]
  error: string | null
}> {
  const attempts = [INVENTORY_LIST_SELECT, ...INVENTORY_LIST_SELECT_FALLBACKS]
  for (const columns of attempts) {
    const { data, error } = await supabase
      .from('inventory')
      .select(columns)
      .not('removed_at', 'is', null)
      .order('removed_at', { ascending: false })
      .limit(2000)

    if (!error) {
      return {
        data: ((data ?? []) as unknown as InventoryRow[]).map((row) =>
          mapInventoryRow(row, { includeQr: false }),
        ),
        error: null,
      }
    }
    if (/removed_at|schema cache|column/i.test(error.message) && columns === INVENTORY_LIST_SELECT) {
      return { data: [], error: null }
    }
    if (!/column|schema cache|does not exist/i.test(error.message)) {
      return { data: [], error: error.message }
    }
  }
  return { data: [], error: null }
}

export const INVENTORY_LOAD_LIMIT_ALL = 2000

/** Names that may appear on inventory.customer for one selected customer (canonical + aliases). */
async function inventoryCustomerNameVariants(customer: string): Promise<string[]> {
  const name = customer.trim()
  if (!name) return []
  const names = new Set<string>([name])

  try {
    const variants = await supabase.rpc('customer_name_variants', { p_name: name })
    if (!variants.error && Array.isArray(variants.data)) {
      for (const item of variants.data) {
        const text = String(item ?? '').trim()
        if (text) names.add(text)
      }
      return [...names]
    }
  } catch {
    // The helper is added with the customer-companies SQL. The lookup below still works before that.
  }

  try {
    const { data: byName } = await supabase.from('customers').select('id,name').ilike('name', name).limit(5)
    for (const row of byName ?? []) {
      if (row?.name) names.add(String(row.name).trim())
      const id = Number(row?.id)
      if (!id) continue
      const { data: aliases } = await supabase
        .from('customer_aliases')
        .select('alias_text')
        .eq('customer_id', id)
        .limit(50)
      for (const alias of aliases ?? []) {
        const text = String(alias?.alias_text ?? '').trim()
        if (text) names.add(text)
      }
    }

    const { data: aliasHit } = await supabase
      .from('customer_aliases')
      .select('customer_id,alias_text')
      .ilike('alias_text', name)
      .limit(5)
    for (const hit of aliasHit ?? []) {
      const text = String(hit?.alias_text ?? '').trim()
      if (text) names.add(text)
      const customerId = Number(hit?.customer_id)
      if (!customerId) continue
      const { data: canonical } = await supabase
        .from('customers')
        .select('id,name')
        .eq('id', customerId)
        .maybeSingle()
      if (canonical?.name) names.add(String(canonical.name).trim())
      const { data: siblings } = await supabase
        .from('customer_aliases')
        .select('alias_text')
        .eq('customer_id', customerId)
        .limit(50)
      for (const alias of siblings ?? []) {
        const sibling = String(alias?.alias_text ?? '').trim()
        if (sibling) names.add(sibling)
      }
    }
  } catch {
    // customers / customer_aliases may be missing — still filter by the selected name.
  }

  return [...names].filter(Boolean)
}

function escapePostgrestOrValue(value: string): string {
  // Double-quote so commas / spaces in customer names stay one filter value.
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

/** Active inventory for the admin table — lean payload (no QR base64 / packed image_url). */
export async function loadInventoryRecords(options?: {
  /** Most recently updated first. Use INVENTORY_LOAD_LIMIT_ALL for full list. */
  limit?: number
  /** When set, load that customer's active items (ignores Last N — returns up to ALL). */
  customer?: string
}): Promise<{ data: InventoryRecord[]; error: string | null }> {
  const customer = options?.customer?.trim() ?? ''
  const limit = customer
    ? INVENTORY_LOAD_LIMIT_ALL
    : Math.max(1, Math.min(options?.limit ?? INVENTORY_LOAD_LIMIT_ALL, INVENTORY_LOAD_LIMIT_ALL))
  const nameVariants = customer ? await inventoryCustomerNameVariants(customer) : []
  const attempts = [INVENTORY_LIST_SELECT, ...INVENTORY_LIST_SELECT_FALLBACKS, INVENTORY_SELECT]
  let lastError: string | null = null

  for (const columns of attempts) {
    let query = supabase.from('inventory').select(columns).order('updated_at', { ascending: false }).limit(limit)
    if (columns.includes('removed_at')) {
      query = query.is('removed_at', null)
    }
    if (nameVariants.length === 1) {
      query = query.ilike('customer', nameVariants[0])
    } else if (nameVariants.length > 1) {
      query = query.or(nameVariants.map((name) => `customer.ilike.${escapePostgrestOrValue(name)}`).join(','))
    }
    const { data, error } = await query
    if (!error) {
      return {
        data: ((data ?? []) as unknown as InventoryRow[]).map((row) =>
          mapInventoryRow(row, { includeQr: false }),
        ),
        error: null,
      }
    }
    lastError = error.message
    if (!/column|schema cache|does not exist/i.test(error.message)) {
      return { data: [], error: error.message }
    }
  }

  return { data: [], error: lastError || 'Could not load inventory' }
}

export async function getInventoryRecordById(
  id: string,
): Promise<{ data: InventoryRecord | null; error: string | null }> {
  const full = await supabase
    .from('inventory')
    .select(
      `${INVENTORY_SELECT},valve_image_url,tag_image_url,qr_code_data_url,hf_acid,is_valve_part,part_type,${INVENTORY_CONDITION_SELECT},${INVENTORY_REMOVAL_SELECT},valve_types(label)`,
    )
    .eq('id', id)
    .maybeSingle()

  if (!full.error && full.data) {
    return { data: mapInventoryRow(full.data as InventoryRow), error: null }
  }

  if (full.error && /removed_at|removed_reason|removed_po/i.test(full.error.message)) {
    const withoutRemoval = await supabase
      .from('inventory')
      .select(
        `${INVENTORY_SELECT},valve_image_url,tag_image_url,qr_code_data_url,hf_acid,is_valve_part,part_type,${INVENTORY_CONDITION_SELECT},valve_types(label)`,
      )
      .eq('id', id)
      .maybeSingle()
    if (!withoutRemoval.error && withoutRemoval.data) {
      return { data: mapInventoryRow(withoutRemoval.data as InventoryRow), error: null }
    }
    if (!withoutRemoval.error) return { data: null, error: null }
    return { data: null, error: withoutRemoval.error.message }
  }

  if (full.error) return { data: null, error: full.error.message }
  return { data: null, error: null }
}

export async function removeInventoryRecord(options: {
  id: string
  reason: string
  poNumber: string
  /** Required when removing a valve part — valve ID / tag the part is going into. */
  destinationValveId?: string | null
  isValvePart?: boolean
  removedByUserId: string | null
  removedByName: string | null
}): Promise<{ data: InventoryRecord | null; error: string | null }> {
  const reason = options.reason.trim()
  const poNumber = options.poNumber.trim()
  const destinationValveId = (options.destinationValveId ?? '').trim()
  if (!reason) return { data: null, error: 'Enter a reason for removing this item' }
  if (!poNumber) return { data: null, error: 'Enter the customer purchase order number' }
  if (options.isValvePart && !destinationValveId) {
    return { data: null, error: 'Enter the valve ID this part is going into' }
  }

  const payload = {
    removed_at: new Date().toISOString(),
    removed_reason: reason,
    removed_po_number: poNumber,
    removed_destination_valve_id: options.isValvePart ? destinationValveId : null,
    removed_by_user_id: options.removedByUserId,
    removed_by_name: options.removedByName?.trim() || null,
    updated_at: new Date().toISOString(),
  }

  const { data, error } = await supabase
    .from('inventory')
    .update(payload)
    .eq('id', options.id)
    .is('removed_at', null)
    .select(
      `${INVENTORY_SELECT},valve_image_url,tag_image_url,qr_code_data_url,hf_acid,is_valve_part,part_type,${INVENTORY_CONDITION_SELECT},${INVENTORY_REMOVAL_SELECT},valve_types(label)`,
    )
    .maybeSingle()

  if (error) {
    if (/removed_destination_valve_id/i.test(error.message) && /column|schema|does not exist/i.test(error.message)) {
      return {
        data: null,
        error: 'Run supabase/migration-inventory-part-removal-valve-id.sql in Supabase, then try again',
      }
    }
    if (/removed_at|removed_reason|removed_po|schema cache|column/i.test(error.message)) {
      return {
        data: null,
        error: 'Run supabase/migration-inventory-removal.sql in Supabase, then try again',
      }
    }
    return { data: null, error: friendlyInventoryError(error.message) }
  }
  if (!data) {
    return { data: null, error: 'Item was already removed or could not be found' }
  }
  const mapped = mapInventoryRow(data as InventoryRow)
  const logReason =
    options.isValvePart && destinationValveId
      ? `${reason} (installed on valve ${destinationValveId})`
      : reason
  const log = await logInventoryEvent({
    inventoryId: mapped.id,
    eventType: 'removed',
    reason: logReason,
    poNumber,
    record: mapped,
    createdByUserId: options.removedByUserId,
    createdByName: options.removedByName,
  })
  return { data: mapped, error: log.error }
}

export async function restoreInventoryRecord(options: {
  id: string
  reason: string
  restoredByUserId: string | null
  restoredByName: string | null
}): Promise<{ data: InventoryRecord | null; error: string | null }> {
  const reason = options.reason.trim()
  if (!reason) return { data: null, error: 'Enter a reason for adding this item back' }

  const payload = {
    removed_at: null,
    removed_reason: null,
    removed_po_number: null,
    removed_destination_valve_id: null,
    removed_by_user_id: null,
    removed_by_name: null,
    updated_at: new Date().toISOString(),
  }

  const { data, error } = await supabase
    .from('inventory')
    .update(payload)
    .eq('id', options.id)
    .not('removed_at', 'is', null)
    .select(INVENTORY_FULL_SELECT)
    .maybeSingle()

  if (error) {
    if (/removed_at|removed_reason|removed_po|schema cache|column/i.test(error.message)) {
      return {
        data: null,
        error: 'Run supabase/migration-inventory-removal.sql in Supabase, then try again',
      }
    }
    return { data: null, error: friendlyInventoryError(error.message) }
  }
  if (!data) {
    return { data: null, error: 'Item is not currently removed, or could not be found' }
  }
  const mapped = mapInventoryRow(data as InventoryRow)
  const log = await logInventoryEvent({
    inventoryId: mapped.id,
    eventType: 'restored',
    reason,
    record: mapped,
    createdByUserId: options.restoredByUserId,
    createdByName: options.restoredByName,
  })
  return { data: mapped, error: log.error }
}

/** Distinct Customer ID # values already used for a given customer in inventory. */
export function customerIdNosForCustomer(rows: InventoryRecord[], customer: string): string[] {
  const key = customer.trim().toLowerCase()
  if (!key) return []
  const ids = new Set<string>()
  for (const row of rows) {
    if ((row.customer ?? '').trim().toLowerCase() !== key) continue
    const id = row.customer_id_no?.trim()
    if (id) ids.add(id)
  }
  return [...ids].sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }))
}

export async function loadInventoryFormOptions(): Promise<{
  customers: string[]
  manufacturers: string[]
  valveTypes: string[]
  bodyMaterials: string[]
  apiTrims: string[]
  sizes: string[]
  pressureClasses: string[]
  partTypes: string[]
  error: string | null
}> {
  const [lookups, customersRes] = await Promise.all([
    loadLookupOptionsMap(),
    supabase.from('customers').select('name').order('name').limit(2000),
  ])

  const customerNames = ((customersRes.data ?? []) as { name: string }[])
    .map((row) => row.name?.trim())
    .filter(Boolean) as string[]

  const pressureFromLookup = lookups.pressure_class ?? []
  const pressureClasses = pressureFromLookup.length
    ? pressureFromLookup
    : [...PRESSURE_CLASSES]

  const apiTrimFromLookup = lookups.api_trim ?? []
  const apiTrims = apiTrimFromLookup.length ? apiTrimFromLookup : [...API_TRIMS]

  const sizeFromLookup = lookups.valve_size ?? []
  const sizeSeen = new Set<string>()
  const sizes: string[] = []
  for (const size of VALVE_SIZES) {
    const match = sizeFromLookup.find((value) => value.toLowerCase() === size.toLowerCase())
    sizes.push(match ?? size)
    sizeSeen.add(size.toLowerCase())
  }
  for (const size of sizeFromLookup) {
    const key = size.toLowerCase()
    if (sizeSeen.has(key)) continue
    sizeSeen.add(key)
    sizes.push(size)
  }

  return {
    customers: customerNames,
    manufacturers: lookups.manufacturer ?? [],
    valveTypes: lookups.valve_type ?? [],
    bodyMaterials: lookups.body_material ?? [],
    apiTrims,
    sizes,
    pressureClasses,
    partTypes: lookups.inventory_part_type ?? [],
    error: customersRes.error?.message ?? null,
  }
}

async function ensureManufacturerId(name: string): Promise<string | null> {
  const trimmed = name.trim()
  if (!trimmed) return null

  const existing = await supabase.from('manufacturers').select('id').eq('name', trimmed).maybeSingle()
  if (existing.data?.id) return String(existing.data.id)

  const inserted = await supabase.from('manufacturers').insert({ name: trimmed }).select('id').single()
  if (inserted.data?.id) return String(inserted.data.id)

  const again = await supabase.from('manufacturers').select('id').eq('name', trimmed).maybeSingle()
  return again.data?.id ? String(again.data.id) : null
}

async function ensureValveTypeId(label: string): Promise<string | null> {
  const trimmed = label.trim()
  if (!trimmed) return null

  const existing = await supabase.from('valve_types').select('id').eq('id', trimmed).maybeSingle()
  if (existing.data?.id) return String(existing.data.id)

  const byLabel = await supabase.from('valve_types').select('id').eq('label', trimmed).limit(1).maybeSingle()
  if (byLabel.data?.id) return String(byLabel.data.id)

  const inserted = await supabase
    .from('valve_types')
    .insert({ id: trimmed, label: trimmed, sort_order: 0 })
    .select('id')
    .single()
  if (inserted.data?.id) return String(inserted.data.id)

  return null
}

function formToPayload(form: InventoryFormState, manufacturerId: string | null, valveTypeId: string | null) {
  const condition = normalizeInventoryCondition(form.condition)
  const isPart = Boolean(form.isValvePart)
  return {
    js_inventory_id: form.jsInventoryId.trim() || null,
    customer: form.customer.trim() || null,
    manufacturer_id: manufacturerId,
    manufacturer_name: form.manufacturerName.trim() || null,
    valve_type_id: valveTypeId,
    body_material: form.bodyMaterial.trim() || null,
    api_trim: isPart ? null : form.apiTrim.trim() || null,
    size: form.size.trim() || null,
    pressure: isPart ? null : form.pressure.trim() || null,
    operator: isPart ? null : form.operator.trim() || null,
    customer_id_no: form.customerIdNo.trim() || null,
    origin: resolveInventoryOrigin(form.origin, form.originOther) || null,
    condition,
    manufacturer_serial_no:
      condition === 'new' ? form.manufacturerSerialNo.trim() || null : null,
    repair_tag_number:
      condition === 'reconditioned' ? form.repairTagNumber.trim() || null : null,
    traveler_link: normalizeTravelerLink(form.travelerLink),
    notes: form.notes.trim() || null,
    hf_acid: Boolean(form.hfAcid),
    is_valve_part: isPart,
    part_type: isPart ? form.partType.trim() || null : null,
  }
}

function friendlyInventoryError(message: string | undefined): string {
  if (!message) return 'Could not save customer inventory item'
  if (message.includes('js_inventory_id') || message.includes('23505')) {
    return 'That JS inventory ID is already in use'
  }
  if (
    /condition|manufacturer_serial_no|repair_tag_number|document_url|document_name|document_storage_path|traveler_link/i.test(
      message,
    ) &&
    /column|schema|does not exist/i.test(message)
  ) {
    if (/traveler_link/i.test(message)) {
      return 'Run supabase/migration-inventory-traveler-link.sql in Supabase, then try again'
    }
    return 'Run supabase/migration-inventory-condition-document.sql in Supabase, then try again'
  }
  if (message.includes('permission') || message.includes('policy') || message.includes('RLS')) {
    return 'Run migration-inventory-rls.sql in Supabase, then try again'
  }
  return message
}

function extFromFile(file: File): string {
  const name = file.name
  if (!name.includes('.')) {
    if (file.type === 'image/png') return '.png'
    if (file.type === 'image/webp') return '.webp'
    return '.jpg'
  }
  const ext = name.slice(name.lastIndexOf('.'))
  return ext.length <= 12 ? ext : '.jpg'
}

export function validateInventoryPhoto(file: File): string | null {
  if (!file.type.startsWith('image/') && !/\.(jpe?g|png|gif|webp|bmp|heic)$/i.test(file.name)) {
    return 'Please choose an image file'
  }
  if (file.size > INVENTORY_MAX_IMAGE_BYTES) {
    return 'Image is too large (max 8 MB)'
  }
  return null
}

export function validateInventoryDocument(file: File): string | null {
  const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name)
  if (!isPdf) return 'Please choose a PDF file (MTR or traveler)'
  if (file.size > INVENTORY_MAX_DOCUMENT_BYTES) {
    return 'PDF is too large (max 20 MB)'
  }
  return null
}

export async function uploadInventoryPhoto(
  inventoryId: string,
  kind: 'valve' | 'tag',
  file: File,
): Promise<{ url: string | null; path: string | null; error: string | null }> {
  const validation = validateInventoryPhoto(file)
  if (validation) return { url: null, path: null, error: validation }

  const readable = await assertInventoryFileReadable(file)
  if (readable) return { url: null, path: null, error: readable }

  const path = `inventory/${inventoryId}/${kind}-${crypto.randomUUID()}${extFromFile(file)}`
  try {
    const { error } = await withTimeout(
      supabase.storage.from(VALVE_ATTACHMENTS_BUCKET).upload(path, file, {
        contentType: file.type || 'image/jpeg',
        upsert: false,
      }),
      INVENTORY_UPLOAD_TIMEOUT_MS,
      'Photo upload',
    )
    if (error) return { url: null, path: null, error: error.message || 'Photo upload failed' }
    return { url: attachmentPublicUrl(path), path, error: null }
  } catch (error) {
    return {
      url: null,
      path: null,
      error: error instanceof Error ? error.message : 'Photo upload failed',
    }
  }
}

export async function uploadInventoryDocument(
  inventoryId: string,
  file: File,
): Promise<{ url: string | null; path: string | null; name: string | null; error: string | null }> {
  const validation = validateInventoryDocument(file)
  if (validation) return { url: null, path: null, name: null, error: validation }

  const readable = await assertInventoryFileReadable(file)
  if (readable) return { url: null, path: null, name: null, error: readable }

  const path = `inventory/${inventoryId}/document-${crypto.randomUUID()}.pdf`
  try {
    const { error } = await withTimeout(
      supabase.storage.from(VALVE_ATTACHMENTS_BUCKET).upload(path, file, {
        contentType: file.type || 'application/pdf',
        upsert: false,
      }),
      INVENTORY_UPLOAD_TIMEOUT_MS,
      'PDF upload',
    )
    if (error) return { url: null, path: null, name: null, error: error.message || 'PDF upload failed' }
    return {
      url: attachmentPublicUrl(path),
      path,
      name: file.name.slice(0, 500),
      error: null,
    }
  } catch (error) {
    return {
      url: null,
      path: null,
      name: null,
      error: error instanceof Error ? error.message : 'PDF upload failed',
    }
  }
}

export function resolveInventoryPublicOrigin(): string {
  const fromEnv = String(import.meta.env.VITE_PUBLIC_APP_URL ?? '').trim().replace(/\/$/, '')
  if (fromEnv) return fromEnv
  if (typeof window === 'undefined') return PRODUCTION_APP_ORIGIN
  const { origin, hostname } = window.location
  if (hostname === 'localhost' || hostname === '127.0.0.1') return PRODUCTION_APP_ORIGIN
  return origin.replace(/\/$/, '')
}

export function buildInventoryItemUrl(inventoryId: string, origin = resolveInventoryPublicOrigin()): string {
  return `${origin.replace(/\/$/, '')}/admin/inventory?item=${encodeURIComponent(inventoryId)}`
}

export async function createInventoryQrDataUrl(inventoryId: string, size = 280): Promise<string> {
  return QRCode.toDataURL(buildInventoryItemUrl(inventoryId), {
    errorCorrectionLevel: 'M',
    margin: 1,
    width: size,
    color: { dark: '#0f172a', light: '#ffffff' },
  })
}

/** Prefer stored QR; otherwise generate from item id (list loads omit stored QR for speed). */
export async function ensureInventoryQrDataUrl(
  row: Pick<InventoryRecord, 'id' | 'qr_code_data_url'>,
  size = 280,
): Promise<string> {
  const existing = row.qr_code_data_url?.trim()
  if (existing) return existing
  return createInventoryQrDataUrl(row.id, size)
}

export async function withInventoryQrCodes(rows: InventoryRecord[]): Promise<InventoryRecord[]> {
  return Promise.all(
    rows.map(async (row) => ({
      ...row,
      qr_code_data_url: await ensureInventoryQrDataUrl(row),
    })),
  )
}

async function writeInventoryRow(
  mode: 'insert' | 'update',
  id: string,
  payload: Record<string, unknown>,
): Promise<{ data: InventoryRecord | null; error: string | null }> {
  const withExtras = {
    ...payload,
    valve_image_url: payload.valve_image_url ?? null,
    tag_image_url: payload.tag_image_url ?? null,
    qr_code_data_url: payload.qr_code_data_url ?? null,
  }

  const run = async (body: Record<string, unknown>) => {
    if (mode === 'insert') {
      return supabase.from('inventory').insert({ id, ...body }).select(INVENTORY_SELECT).single()
    }
    return supabase.from('inventory').update(body).eq('id', id).select(INVENTORY_SELECT).single()
  }

  const primary = await run(withExtras)
  if (!primary.error && primary.data) return { data: mapInventoryRow(primary.data as InventoryRow), error: null }

  let lastError = primary.error?.message

  if (
    lastError &&
    /condition|manufacturer_serial_no|repair_tag_number|document_url|document_name|document_storage_path|traveler_link/i.test(
      lastError,
    )
  ) {
    const withoutCondition: Record<string, unknown> = { ...withExtras }
    delete withoutCondition.condition
    delete withoutCondition.manufacturer_serial_no
    delete withoutCondition.repair_tag_number
    delete withoutCondition.document_url
    delete withoutCondition.document_name
    delete withoutCondition.document_storage_path
    delete withoutCondition.traveler_link
    const retry = await run(withoutCondition)
    if (!retry.error && retry.data) {
      return {
        data: mapInventoryRow(retry.data as InventoryRow),
        error: 'Saved, but run supabase/migration-inventory-condition-document.sql (and traveler-link migration) for document fields.',
      }
    }
    lastError = retry.error?.message || lastError
  }

  if (lastError && /traveler_link/i.test(lastError)) {
    const withoutLink: Record<string, unknown> = { ...withExtras }
    delete withoutLink.traveler_link
    const retry = await run(withoutLink)
    if (!retry.error && retry.data) {
      return {
        data: mapInventoryRow(retry.data as InventoryRow),
        error: 'Saved, but run supabase/migration-inventory-traveler-link.sql for traveler links.',
      }
    }
    lastError = retry.error?.message || lastError
  }

  if (lastError && /hf_acid/i.test(lastError)) {
    const withoutHf: Record<string, unknown> = { ...withExtras }
    delete withoutHf.hf_acid
    const retry = await run(withoutHf)
    if (!retry.error && retry.data) return { data: mapInventoryRow(retry.data as InventoryRow), error: null }
    lastError = retry.error?.message || lastError
  }

  if (lastError && /is_valve_part/i.test(lastError)) {
    const withoutPart: Record<string, unknown> = { ...withExtras }
    delete withoutPart.is_valve_part
    const retry = await run(withoutPart)
    if (!retry.error && retry.data) {
      return {
        data: mapInventoryRow(retry.data as InventoryRow),
        error: 'Saved, but run supabase/migration-inventory-valve-part.sql for valve-part flags.',
      }
    }
    lastError = retry.error?.message || lastError
  }

  if (lastError && /part_type/i.test(lastError)) {
    const withoutPartType: Record<string, unknown> = { ...withExtras }
    delete withoutPartType.part_type
    const retry = await run(withoutPartType)
    if (!retry.error && retry.data) {
      return {
        data: mapInventoryRow(retry.data as InventoryRow),
        error: 'Saved, but run supabase/migration-inventory-part-type.sql for part types.',
      }
    }
    lastError = retry.error?.message || lastError
  }

  if (lastError && /valve_image_url|tag_image_url|qr_code_data_url/i.test(lastError)) {
    const packedOnly: Record<string, unknown> = { ...payload }
    delete packedOnly.valve_image_url
    delete packedOnly.tag_image_url
    delete packedOnly.qr_code_data_url
    delete packedOnly.hf_acid
    delete packedOnly.is_valve_part
    delete packedOnly.part_type
    delete packedOnly.condition
    delete packedOnly.manufacturer_serial_no
    delete packedOnly.repair_tag_number
    delete packedOnly.document_url
    delete packedOnly.document_name
    delete packedOnly.document_storage_path
    delete packedOnly.traveler_link
    const fallback = await run(packedOnly)
    if (!fallback.error && fallback.data) return { data: mapInventoryRow(fallback.data as InventoryRow), error: null }
    lastError = fallback.error?.message || lastError
  }

  return { data: null, error: friendlyInventoryError(lastError) }
}

export async function createInventoryRecord(
  form: InventoryFormState,
  photos: { valve: File; tag: File | null },
  document: InventoryDocumentDraft = emptyDocumentDraft(),
  actor?: { userId: string | null; name: string | null },
): Promise<{ data: InventoryRecord | null; error: string | null }> {
  const changeReason = form.changeReason.trim()
  if (!changeReason) {
    return { data: null, error: 'Enter a reason for adding this item to inventory' }
  }
  if (!photos.valve) {
    return { data: null, error: form.isValvePart ? 'A picture of the part is required' : 'A picture of the valve is required' }
  }
  if (!form.isValvePart && !photos.tag) {
    return { data: null, error: 'A picture of the tag is required' }
  }

  const id = crypto.randomUUID()
  if (form.isValvePart && form.partType.trim()) {
    try {
      await addLookupValue('inventory_part_type', form.partType)
    } catch {
      // Non-fatal: part still saves even if lookup list insert fails
    }
  }
  const [manufacturerId, valveTypeId, valveUpload, tagUpload, allocated] = await Promise.all([
    ensureManufacturerId(form.manufacturerName),
    ensureValveTypeId(form.isValvePart ? INVENTORY_PART_VALVE_TYPE_LABEL : form.valveType),
    uploadInventoryPhoto(id, 'valve', photos.valve),
    photos.tag
      ? uploadInventoryPhoto(id, 'tag', photos.tag)
      : Promise.resolve({ url: null as string | null, path: null as string | null, error: null as string | null }),
    allocateNextJsInventoryId(),
  ])

  if (valveUpload.error || !valveUpload.url) {
    if (tagUpload.path) await supabase.storage.from(VALVE_ATTACHMENTS_BUCKET).remove([tagUpload.path])
    return { data: null, error: valveUpload.error || (form.isValvePart ? 'Part photo upload failed' : 'Valve photo upload failed') }
  }
  if (photos.tag && (tagUpload.error || !tagUpload.url)) {
    if (valveUpload.path) await supabase.storage.from(VALVE_ATTACHMENTS_BUCKET).remove([valveUpload.path])
    return { data: null, error: tagUpload.error || 'Tag photo upload failed' }
  }

  let documentUpload: { url: string | null; path: string | null; name: string | null; error: string | null } = {
    url: null,
    path: null,
    name: null,
    error: null,
  }
  if (document.file) {
    documentUpload = await uploadInventoryDocument(id, document.file)
    if (documentUpload.error || !documentUpload.url) {
      if (valveUpload.path) await supabase.storage.from(VALVE_ATTACHMENTS_BUCKET).remove([valveUpload.path])
      if (tagUpload.path) await supabase.storage.from(VALVE_ATTACHMENTS_BUCKET).remove([tagUpload.path])
      return { data: null, error: documentUpload.error || 'PDF upload failed' }
    }
  }

  let qrCodeDataUrl: string
  try {
    qrCodeDataUrl = await createInventoryQrDataUrl(id)
  } catch {
    if (valveUpload.path) await supabase.storage.from(VALVE_ATTACHMENTS_BUCKET).remove([valveUpload.path])
    if (tagUpload.path) await supabase.storage.from(VALVE_ATTACHMENTS_BUCKET).remove([tagUpload.path])
    if (documentUpload.path) await supabase.storage.from(VALVE_ATTACHMENTS_BUCKET).remove([documentUpload.path])
    return { data: null, error: 'Could not generate QR code' }
  }

  const cleanupUploads = async () => {
    if (valveUpload.path) await supabase.storage.from(VALVE_ATTACHMENTS_BUCKET).remove([valveUpload.path])
    if (tagUpload.path) await supabase.storage.from(VALVE_ATTACHMENTS_BUCKET).remove([tagUpload.path])
    if (documentUpload.path) await supabase.storage.from(VALVE_ATTACHMENTS_BUCKET).remove([documentUpload.path])
  }

  // Prefer the ID shown/edited in the form; fall back to a fresh allocation.
  const formId = form.jsInventoryId.trim()
  let jsInventoryId = formId || allocated.id
  if (!jsInventoryId) {
    await cleanupUploads()
    return { data: null, error: 'Could not assign a JS inventory ID' }
  }
  // Normalize casual variants (e.g. "JS Inventory 2001") to JS-INV-####.
  const formSequence = parseJsInventorySequence(jsInventoryId)
  if (formSequence != null) jsInventoryId = formatJsInventoryId(formSequence)

  const base = formToPayload({ ...form, jsInventoryId }, manufacturerId, valveTypeId)
  const mediaPayload = {
    image_url: packMedia({
      valveImageUrl: valveUpload.url,
      tagImageUrl: tagUpload.url,
      qrCodeDataUrl,
      hfAcid: form.hfAcid,
      isValvePart: form.isValvePart,
    }),
    valve_image_url: valveUpload.url,
    tag_image_url: tagUpload.url,
    qr_code_data_url: qrCodeDataUrl,
    document_url: documentUpload.url,
    document_name: documentUpload.name,
    document_storage_path: documentUpload.path,
  }

  // Retry a few times if another user grabbed the same sequence concurrently.
  let lastError: string | null = null
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const payload = {
      ...base,
      js_inventory_id: jsInventoryId,
      ...mediaPayload,
    }
    const result = await writeInventoryRow('insert', id, payload)
    if (result.data) {
      const log = await logInventoryEvent({
        inventoryId: result.data.id,
        eventType: 'added',
        reason: changeReason,
        record: result.data,
        createdByUserId: actor?.userId ?? null,
        createdByName: actor?.name ?? null,
      })
      return {
        data: result.data,
        error: [result.error, log.error].filter(Boolean).join(' ') || null,
      }
    }

    lastError = result.error
    const isDuplicate =
      Boolean(result.error?.includes('already in use')) ||
      Boolean(result.error?.includes('23505')) ||
      Boolean(result.error?.includes('js_inventory_id'))
    if (!isDuplicate) {
      await cleanupUploads()
      return result
    }

    const next = await allocateNextJsInventoryId()
    jsInventoryId = next.id
  }

  await cleanupUploads()
  return { data: null, error: lastError || 'Could not assign a unique JS inventory ID' }
}

export async function updateInventoryRecord(
  id: string,
  form: InventoryFormState,
  photos: {
    valve: InventoryPhotoDraft
    tag: InventoryPhotoDraft
    existing: InventoryRecord
  },
  document: InventoryDocumentDraft = emptyDocumentDraft(),
): Promise<{ data: InventoryRecord | null; error: string | null }> {
  const valveUrl = photos.valve.existingUrl
  const tagUrl = photos.tag.existingUrl
  if (!photos.valve.file && !valveUrl) {
    return {
      data: null,
      error: form.isValvePart ? 'A picture of the part is required' : 'A picture of the valve is required',
    }
  }
  if (!form.isValvePart && !photos.tag.file && !tagUrl) {
    return { data: null, error: 'A picture of the tag is required' }
  }

  if (form.isValvePart && form.partType.trim()) {
    try {
      await addLookupValue('inventory_part_type', form.partType)
    } catch {
      // Non-fatal
    }
  }

  const [manufacturerId, valveTypeId] = await Promise.all([
    ensureManufacturerId(form.manufacturerName),
    ensureValveTypeId(form.isValvePart ? INVENTORY_PART_VALVE_TYPE_LABEL : form.valveType),
  ])

  let nextValveUrl = valveUrl
  let nextTagUrl = tagUrl
  const uploadedPaths: string[] = []

  if (photos.valve.file) {
    const uploaded = await uploadInventoryPhoto(id, 'valve', photos.valve.file)
    if (uploaded.error || !uploaded.url) return { data: null, error: uploaded.error || 'Valve photo upload failed' }
    nextValveUrl = uploaded.url
    if (uploaded.path) uploadedPaths.push(uploaded.path)
  }
  if (photos.tag.file) {
    const uploaded = await uploadInventoryPhoto(id, 'tag', photos.tag.file)
    if (uploaded.error || !uploaded.url) {
      if (uploadedPaths.length) await supabase.storage.from(VALVE_ATTACHMENTS_BUCKET).remove(uploadedPaths)
      return { data: null, error: uploaded.error || 'Tag photo upload failed' }
    }
    nextTagUrl = uploaded.url
    if (uploaded.path) uploadedPaths.push(uploaded.path)
  }

  let nextDocumentUrl = document.existingUrl
  let nextDocumentName = document.existingName
  let nextDocumentPath = document.existingPath
  if (document.file) {
    const uploaded = await uploadInventoryDocument(id, document.file)
    if (uploaded.error || !uploaded.url) {
      if (uploadedPaths.length) await supabase.storage.from(VALVE_ATTACHMENTS_BUCKET).remove(uploadedPaths)
      return { data: null, error: uploaded.error || 'PDF upload failed' }
    }
    nextDocumentUrl = uploaded.url
    nextDocumentName = uploaded.name
    nextDocumentPath = uploaded.path
    if (uploaded.path) uploadedPaths.push(uploaded.path)
  } else if (!document.existingUrl) {
    nextDocumentUrl = null
    nextDocumentName = null
    nextDocumentPath = null
  }

  const qrCodeDataUrl =
    photos.existing.qr_code_data_url?.trim() || (await createInventoryQrDataUrl(id))

  const base = formToPayload(form, manufacturerId, valveTypeId)
  const payload = {
    ...base,
    image_url: packMedia({
      valveImageUrl: nextValveUrl,
      tagImageUrl: nextTagUrl,
      qrCodeDataUrl,
      hfAcid: form.hfAcid,
      isValvePart: form.isValvePart,
    }),
    valve_image_url: nextValveUrl,
    tag_image_url: nextTagUrl,
    qr_code_data_url: qrCodeDataUrl,
    document_url: nextDocumentUrl,
    document_name: nextDocumentName,
    document_storage_path: nextDocumentPath,
  }

  const result = await writeInventoryRow('update', id, payload)
  if (result.error && !result.data && uploadedPaths.length) {
    await supabase.storage.from(VALVE_ATTACHMENTS_BUCKET).remove(uploadedPaths)
  }
  return result
}

export async function deleteInventoryRecord(id: string): Promise<{ error: string | null }> {
  const { error } = await supabase.from('inventory').delete().eq('id', id)
  if (error) return { error: friendlyInventoryError(error.message) }
  // Best-effort cleanup of storage folder objects is skipped (paths are UUID-unique).
  return { error: null }
}

export function inventoryMatchesSearch(row: InventoryRecord, rawQuery: string): boolean {
  const q = rawQuery.trim().toLowerCase()
  if (!q) return true
  const haystack = [
    row.js_inventory_id,
    row.customer,
    row.manufacturer_name,
    row.valve_type_label,
    row.valve_type_id,
    row.body_material,
    row.api_trim,
    row.size,
    row.pressure,
    row.operator,
    row.customer_id_no,
    row.origin,
    inventoryConditionLabel(row.condition),
    row.manufacturer_serial_no,
    row.repair_tag_number,
    row.document_name,
    row.traveler_link,
    inventoryHasMtrPdf(row) ? 'mtr pdf traveler document' : '',
    inventoryHasTravelerLink(row) ? 'traveler mtr link' : '',
    row.notes,
    row.hf_acid ? 'hf acid' : '',
    row.is_valve_part ? 'valve part part' : 'valve',
    row.part_type,
  ]
    .map((value) => String(value ?? '').toLowerCase())
    .join(' ')
  return haystack.includes(q)
}
