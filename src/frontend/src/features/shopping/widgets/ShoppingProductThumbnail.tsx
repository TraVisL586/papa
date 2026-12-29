import { useState } from 'react'

export function ShoppingProductThumbnail({ src }: { src?: string }) {
  const [failedSrc, setFailedSrc] = useState<string>()
  if (!src || failedSrc === src) return null

  return (
    <img
      className="genui-shopping-thumbnail"
      src={src}
      alt=""
      width={52}
      height={52}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailedSrc(src)}
    />
  )
}
