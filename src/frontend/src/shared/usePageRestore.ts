import { useEffect, useRef } from 'react'

/**
 * Resets transient UI state when the browser restores a page from bfcache
 * or returns to a document after navigating away (e.g. incomplete OAuth or Stripe redirect).
 */
export function usePageRestore(onRestore: () => void) {
  const callbackRef = useRef(onRestore)
  callbackRef.current = onRestore

  useEffect(() => {
    let leftPage = false
    const handlePageHide = () => {
      leftPage = true
    }
    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted || leftPage) {
        leftPage = false
        callbackRef.current()
      }
    }
    const handleVisible = () => {
      if (leftPage && document.visibilityState === 'visible') {
        leftPage = false
        callbackRef.current()
      }
    }
    window.addEventListener('pagehide', handlePageHide)
    window.addEventListener('pageshow', handlePageShow)
    document.addEventListener('visibilitychange', handleVisible)
    return () => {
      window.removeEventListener('pagehide', handlePageHide)
      window.removeEventListener('pageshow', handlePageShow)
      document.removeEventListener('visibilitychange', handleVisible)
    }
  }, [])
}
