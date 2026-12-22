import type { AnchorHTMLAttributes, ImgHTMLAttributes, ReactNode } from 'react'
import { useFileUrl } from '../lib/storageLinks'
import { VALVE_ATTACHMENTS_BUCKET } from '../lib/valveAttachments'

type SignedFileImgProps = Omit<ImgHTMLAttributes<HTMLImageElement>, 'src'> & {
  pathOrUrl: string | null | undefined
  bucket?: string
}

export function SignedFileImg({
  pathOrUrl,
  bucket = VALVE_ATTACHMENTS_BUCKET,
  alt = '',
  ...imgProps
}: SignedFileImgProps) {
  const url = useFileUrl(bucket, pathOrUrl)
  return <img src={url || undefined} alt={alt} {...imgProps} />
}

type SignedFileAnchorProps = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'> & {
  pathOrUrl: string | null | undefined
  bucket?: string
  children: ReactNode
}

export function SignedFileAnchor({
  pathOrUrl,
  bucket = VALVE_ATTACHMENTS_BUCKET,
  children,
  ...anchorProps
}: SignedFileAnchorProps) {
  const url = useFileUrl(bucket, pathOrUrl)
  return (
    <a href={url || undefined} {...anchorProps}>
      {children}
    </a>
  )
}
