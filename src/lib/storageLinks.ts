import { useEffect, useState } from 'react'
import { supabase } from './supabase'

const SIGNED_URL_TTL_SEC = 3600
const REFRESH_BEFORE_MS = 5 * 60 * 1000

type CachedLink = {
  url: string
  refreshAt: number
}

const signedUrlCache = new Map<string, CachedLink>()

type LinkRequest = { path: string; resolve: (url: string | null) => void }

const SIGN_BATCH_SIZE = 100
const linkRequests = new Map<string, LinkRequest[]>()
const pendingLinks = new Map<string, Promise<string | null>>()

async function signWaitingLinks(bucket: string) {
  const waiting = linkRequests.get(bucket) ?? []
  linkRequests.delete(bucket)
  for (let i = 0; i < waiting.length; i += SIGN_BATCH_SIZE) {
    const batch = waiting.slice(i, i + SIGN_BATCH_SIZE)
    const signed = new Map<string, string>()
    try {
      const { data } = await supabase.storage
        .from(bucket)
        .createSignedUrls(batch.map((item) => item.path), SIGNED_URL_TTL_SEC)
      for (const item of data ?? []) {
        if (item.path && item.signedUrl && !item.error) signed.set(item.path, item.signedUrl)
      }
    } catch {
      // Each caller falls back to its stored link.
    }
    for (const item of batch) item.resolve(signed.get(item.path) ?? null)
  }
}

/** Collect the links a page asks for at the same moment and sign them in one request. */
function signLink(bucket: string, path: string): Promise<string | null> {
  const key = cacheKey(bucket, path)
  const pending = pendingLinks.get(key)
  if (pending) return pending
  const link = new Promise<string | null>((resolve) => {
    const waiting = linkRequests.get(bucket)
    if (waiting) {
      waiting.push({ path, resolve })
      return
    }
    linkRequests.set(bucket, [{ path, resolve }])
    setTimeout(() => void signWaitingLinks(bucket), 0)
  }).finally(() => pendingLinks.delete(key))
  pendingLinks.set(key, link)
  return link
}

function cacheKey(bucket: string, path: string) {
  return `${bucket}\n${path}`
}

/** Pull the object path out of a stored path or an old public URL. */
export function storagePathFrom(bucket: string, pathOrUrl: string): string | null {
  const value = pathOrUrl.trim()
  if (!value) return null
  if (value.startsWith('blob:') || value.startsWith('data:')) return null

  const publicMarker = `/storage/v1/object/public/${bucket}/`
  const publicAt = value.indexOf(publicMarker)
  if (publicAt >= 0) {
    const raw = value.slice(publicAt + publicMarker.length).split('?')[0] ?? ''
    try {
      return decodeURIComponent(raw)
    } catch {
      return raw
    }
  }

  const signedMarker = `/storage/v1/object/sign/${bucket}/`
  if (value.includes(signedMarker)) return null

  if (/^https?:\/\//i.test(value)) return null
  return value.replace(/^\/+/, '')
}

/**
 * Signed link for a private (or still-public) storage object.
 * Cached in memory until 5 minutes before the one-hour link expires.
 */
export async function getFileUrl(bucket: string, pathOrUrl: string | null | undefined): Promise<string> {
  const value = String(pathOrUrl ?? '').trim()
  if (!value) return ''
  if (value.startsWith('blob:') || value.startsWith('data:')) return value

  const path = storagePathFrom(bucket, value)
  if (!path) return value

  const key = cacheKey(bucket, path)
  const cached = signedUrlCache.get(key)
  if (cached && cached.refreshAt > Date.now()) return cached.url

  const signedUrl = await signLink(bucket, path)
  if (!signedUrl) {
    // Public buckets still serve the stored link if signing is unavailable.
    return value
  }

  signedUrlCache.set(key, {
    url: signedUrl,
    refreshAt: Date.now() + SIGNED_URL_TTL_SEC * 1000 - REFRESH_BEFORE_MS,
  })
  return signedUrl
}

const LONG_SIGNED_URL_TTL_SEC = 60 * 60 * 24 * 365

function storagePathForLongLink(bucket: string, pathOrUrl: string): string | null {
  const fromPublicOrPath = storagePathFrom(bucket, pathOrUrl)
  if (fromPublicOrPath) return fromPublicOrPath

  const signedMarker = `/storage/v1/object/sign/${bucket}/`
  const signedAt = pathOrUrl.indexOf(signedMarker)
  if (signedAt < 0) return null
  const raw = pathOrUrl.slice(signedAt + signedMarker.length).split('?')[0] ?? ''
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

/**
 * One-year signed link for RFQ email. Not cached.
 * Screen and print links stay on the one-hour getFileUrl.
 */
export async function getLongFileUrl(bucket: string, pathOrUrl: string | null | undefined): Promise<string> {
  const value = String(pathOrUrl ?? '').trim()
  if (!value) return ''
  if (value.startsWith('blob:') || value.startsWith('data:')) return value

  const path = storagePathForLongLink(bucket, value)
  if (!path) return value

  const { data, error } = await supabase.storage.from(bucket).createSignedUrl(path, LONG_SIGNED_URL_TTL_SEC)
  if (error || !data?.signedUrl) return value
  return data.signedUrl
}

function looksLikeStoredFile(value: string) {
  return (
    value.includes('/storage/v1/object/public/valve-attachments/') ||
    value.includes('/storage/v1/object/public/inventory-images/') ||
    value.includes('/storage/v1/object/sign/valve-attachments/') ||
    value.includes('/storage/v1/object/sign/inventory-images/')
  )
}

function bucketForStoredFile(value: string) {
  if (value.includes('inventory-images')) return 'inventory-images'
  return 'valve-attachments'
}

/** Replace stored public file URLs inside saved JSON with signed links. Does not write back. */
export async function resolveStoredFileUrls<T>(value: T): Promise<T> {
  return (await resolveNode(value)) as T
}

async function resolveNode(value: unknown): Promise<unknown> {
  if (typeof value === 'string') {
    if (!looksLikeStoredFile(value)) return value
    return getFileUrl(bucketForStoredFile(value), value)
  }
  if (Array.isArray(value)) {
    return Promise.all(value.map((item) => resolveNode(item)))
  }
  if (!value || typeof value !== 'object') return value

  const source = value as Record<string, unknown>
  const next: Record<string, unknown> = {}
  const storagePath =
    typeof source.storagePath === 'string'
      ? source.storagePath
      : typeof source.storage_path === 'string'
        ? source.storage_path
        : ''

  for (const [key, child] of Object.entries(source)) {
    if ((key === 'url' || key === 'file_url') && typeof child === 'string') {
      const ref = storagePath.trim() || child
      next[key] = await getFileUrl(bucketForStoredFile(child || ref), ref)
      continue
    }
    next[key] = await resolveNode(child)
  }
  return next
}

export async function preloadImageUrls(urls: string[]) {
  const unique = [...new Set(urls.map((url) => url.trim()).filter(Boolean))]
  await Promise.all(
    unique.map(
      (url) =>
        new Promise<void>((resolve) => {
          const image = new Image()
          image.onload = () => resolve()
          image.onerror = () => resolve()
          image.src = url
        }),
    ),
  )
}

export function collectResolvedImageUrls(value: unknown, found: string[] = []): string[] {
  if (typeof value === 'string') {
    if (looksLikeStoredFile(value) || value.includes('/storage/v1/object/sign/')) found.push(value)
    return found
  }
  if (Array.isArray(value)) {
    for (const item of value) collectResolvedImageUrls(item, found)
    return found
  }
  if (value && typeof value === 'object') {
    for (const child of Object.values(value as Record<string, unknown>)) {
      collectResolvedImageUrls(child, found)
    }
  }
  return found
}

/** Wait until on-screen images have a source and have finished loading. */
export async function waitForPageImages(root: ParentNode = document, timeoutMs = 8000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const images = [...root.querySelectorAll('img')]
    const pending = images.filter((image) => !image.getAttribute('src') || !image.complete)
    if (pending.length === 0) {
      await Promise.all(
        images.map((image) =>
          image.decode ? image.decode().catch(() => undefined) : Promise.resolve(),
        ),
      )
      return
    }
    await new Promise((resolve) => window.setTimeout(resolve, 40))
  }
}

/** Signed URL for an `<img>` or link. Empty until the link is ready. */
export function useFileUrl(bucket: string, pathOrUrl: string | null | undefined): string {
  const [url, setUrl] = useState('')

  useEffect(() => {
    let alive = true
    const value = String(pathOrUrl ?? '').trim()
    if (!value) {
      setUrl('')
      return
    }
    if (value.startsWith('blob:') || value.startsWith('data:')) {
      setUrl(value)
      return
    }
    setUrl('')
    void getFileUrl(bucket, value).then((next) => {
      if (alive) setUrl(next)
    })
    return () => {
      alive = false
    }
  }, [bucket, pathOrUrl])

  return url
}
