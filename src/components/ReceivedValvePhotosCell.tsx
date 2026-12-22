import type { ReceivedValveImage } from '../lib/receivedValveImages'
import { SignedFileAnchor, SignedFileImg } from './SignedFile'

type ReceivedValvePhotosCellProps = {
  images: ReceivedValveImage[]
}

export function ReceivedValvePhotosCell({ images }: ReceivedValvePhotosCellProps) {
  if (!images.length) return <>—</>

  return (
    <div className="received-valves-photo-cell">
      {images.map((image, index) => (
        <SignedFileAnchor
          key={image.storage_path || `${image.url}-${index}`}
          pathOrUrl={image.storage_path || image.url}
          target="_blank"
          rel="noreferrer"
          className="received-valves-image-link"
          title={image.file_name}
        >
          <SignedFileImg
            pathOrUrl={image.storage_path || image.url}
            alt={image.file_name || `Photo ${index + 1}`}
          />
        </SignedFileAnchor>
      ))}
      {images.length > 1 ? <span className="received-valves-photo-count">{images.length}</span> : null}
    </div>
  )
}
