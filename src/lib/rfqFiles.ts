import { saveRefusal } from './rfqSave'
import { supabase } from './supabase'

export type SalesFileKind = 'job' | 'valve' | 'part'
export type SalesFileType = 'tag' | 'photo' | 'drawing' | 'document'

export type SalesFileRow = {
  id: string
  form_id: number
  line_kind: SalesFileKind
  line_id: string
  file_type: SalesFileType
  name: string
  note: string
  storage_path: string
  mime_type: string
  size_bytes: number
  uploaded_by_user_id: string | null
  uploaded_by_name: string
  uploaded_at: string
}

const ALLOWED = new Set(['jpg', 'jpeg', 'png', 'heic', 'heif', 'webp', 'pdf', 'doc', 'docx', 'xls', 'xlsx', 'csv', 'dwg', 'dxf', 'step', 'stp'])
const PHOTO = new Set(['jpg', 'jpeg', 'png', 'heic', 'heif', 'webp'])
const CAD = new Set(['dwg', 'dxf', 'step', 'stp'])
export const MAX_FILE_BYTES = 25 * 1024 * 1024

export function fileExtension(name: string): string {
  const match = /\.([a-z0-9]+)$/i.exec(name.trim())
  return match ? match[1].toLowerCase() : ''
}

export function fileRefusal(file: File): string | null {
  const ext = fileExtension(file.name)
  if (!ALLOWED.has(ext)) return `${file.name} is not an allowed type.`
  if (file.size > MAX_FILE_BYTES) return `${file.name} is over 25 MB.`
  return null
}

export function defaultFileType(file: File): SalesFileType {
  const ext = fileExtension(file.name)
  if (CAD.has(ext)) return 'drawing'
  if (PHOTO.has(ext) || file.type.startsWith('image/')) return 'photo'
  return 'document'
}

async function prepareBody(file: File): Promise<{ body: Blob; name: string; mime: string }> {
  const ext = fileExtension(file.name)
  const photo = PHOTO.has(ext) || file.type.startsWith('image/')
  if (!photo || ext === 'heic' || ext === 'heif') {
    try {
      if (!photo) throw new Error('skip')
      return await shrinkPhoto(file)
    } catch {
      return { body: file, name: file.name, mime: file.type || 'application/octet-stream' }
    }
  }
  try {
    return await shrinkPhoto(file)
  } catch {
    return { body: file, name: file.name, mime: file.type || 'application/octet-stream' }
  }
}

async function shrinkPhoto(file: File): Promise<{ body: Blob; name: string; mime: string }> {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' } as ImageBitmapOptions)
  const scale = Math.min(1, 2400 / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(bitmap.width * scale))
  canvas.height = Math.max(1, Math.round(bitmap.height * scale))
  const context = canvas.getContext('2d')
  if (!context) throw new Error('canvas')
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85))
  if (!blob) throw new Error('jpeg')
  const base = file.name.replace(/\.[^.]+$/, '') || 'photo'
  return { body: blob, name: `${base}.jpg`, mime: 'image/jpeg' }
}

export async function uploadSalesFile(input: {
  formId: number
  file: File
  lineKind: SalesFileKind
  lineId: string
  fileType: SalesFileType
  actorName: string
  actorUserId: string | null
  onProgress: (pct: number) => void
}): Promise<{ row: SalesFileRow | null; error: string | null }> {
  const refusal = fileRefusal(input.file)
  if (refusal) return { row: null, error: refusal }
  const id = crypto.randomUUID()
  const prepared = await prepareBody(input.file)
  const ext = fileExtension(prepared.name) || 'bin'
  const storagePath = input.lineKind === 'job' && input.formId
    ? `rfq/${input.formId}/${id}.${ext}`
    : `rfq/${input.formId}/${id}.${ext}`
  const uploadError = await uploadWithProgress(storagePath, prepared.body, prepared.mime, input.onProgress)
  if (uploadError) return { row: null, error: uploadError }
  const row: SalesFileRow = {
    id,
    form_id: input.formId,
    line_kind: input.lineKind,
    line_id: input.lineId,
    file_type: input.fileType,
    name: prepared.name,
    note: '',
    storage_path: storagePath,
    mime_type: prepared.mime,
    size_bytes: prepared.body.size,
    uploaded_by_user_id: input.actorUserId,
    uploaded_by_name: input.actorName,
    uploaded_at: new Date().toISOString(),
  }
  const { data, error } = await supabase.from('sales_form_files').upsert(row).select('id').maybeSingle()
  const saved = saveRefusal(data, error)
  if (saved) return { row: null, error: saved }
  return { row, error: null }
}

function uploadWithProgress(path: string, body: Blob, mime: string, onProgress: (pct: number) => void): Promise<string | null> {
  const url = import.meta.env.VITE_SUPABASE_URL as string | undefined
  const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined
  if (!url || !key) return Promise.resolve('Supabase is not configured.')
  return supabase.auth.getSession().then(({ data }) => new Promise((resolve) => {
    const token = data.session?.access_token
    if (!token) {
      resolve('Sign in again before uploading.')
      return
    }
    const request = new XMLHttpRequest()
    request.open('POST', `${url}/storage/v1/object/sales-documents/${path}`)
    request.setRequestHeader('authorization', `Bearer ${token}`)
    request.setRequestHeader('apikey', key)
    request.setRequestHeader('content-type', mime || 'application/octet-stream')
    request.setRequestHeader('x-upsert', 'true')
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100))
    }
    request.onload = () => resolve(request.status >= 200 && request.status < 300 ? null : request.responseText || 'Upload failed')
    request.onerror = () => resolve('Upload failed')
    request.send(body)
  }))
}

export async function loadSalesFiles(formId: number): Promise<{ rows: SalesFileRow[]; error: string | null }> {
  const { data, error } = await supabase
    .from('sales_form_files')
    .select('*')
    .eq('form_id', formId)
    .order('uploaded_at')
  if (error) return { rows: [], error: error.message }
  return { rows: (data ?? []) as SalesFileRow[], error: null }
}

export async function loadFileCounts(formIds: number[]): Promise<Record<number, number>> {
  if (!formIds.length) return {}
  const { data, error } = await supabase.from('sales_form_files').select('form_id').in('form_id', formIds)
  if (error || !data) return {}
  const counts: Record<number, number> = {}
  for (const row of data as Array<{ form_id: number }>) counts[row.form_id] = (counts[row.form_id] ?? 0) + 1
  return counts
}

export async function updateSalesFile(row: Pick<SalesFileRow, 'id' | 'name' | 'note' | 'file_type' | 'line_kind' | 'line_id'>): Promise<string | null> {
  const { data, error } = await supabase.from('sales_form_files').update(row).eq('id', row.id).select('id').maybeSingle()
  return saveRefusal(data, error)
}

export async function deleteSalesFile(row: SalesFileRow): Promise<string | null> {
  const { data, error } = await supabase.from('sales_form_files').delete().eq('id', row.id).select('id').maybeSingle()
  const refusal = saveRefusal(data, error)
  if (refusal) return refusal
  await supabase.storage.from('sales-documents').remove([row.storage_path])
  return null
}

export async function moveFilesToJob(lineId: string): Promise<string | null> {
  const { error } = await supabase.from('sales_form_files').update({ line_kind: 'job', line_id: '' }).eq('line_id', lineId)
  return error?.message ?? null
}

export async function signedFileUrl(path: string): Promise<string | null> {
  const { data, error } = await supabase.storage.from('sales-documents').createSignedUrl(path, 60)
  if (error || !data) return null
  return data.signedUrl
}

export async function uploadCustomerCertificate(formId: number, file: File): Promise<{ path: string; error: string | null }> {
  const refusal = fileRefusal(file)
  if (refusal) return { path: '', error: refusal }
  const id = crypto.randomUUID()
  const ext = fileExtension(file.name) || 'bin'
  const path = `customer/${formId}/${id}.${ext}`
  const error = await uploadWithProgress(path, file, file.type || 'application/octet-stream', () => undefined)
  if (error) return { path: '', error }
  return { path, error: null }
}

export async function listLegacyCertificates(): Promise<string[]> {
  const { data, error } = await supabase.storage.from('valve-attachments').list('sales-forms', { limit: 100 })
  if (error || !data) return []
  return data.map((row) => `sales-forms/${row.name}`)
}
