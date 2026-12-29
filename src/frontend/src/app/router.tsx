import { useEffect, useState, type AnchorHTMLAttributes, type MouseEvent } from 'react'

export interface RouteState {
  pathname: string
  search: string
  hash: string
  href: string
}

const ROUTE_EVENT = 'papa:route-change'

function readRoute(): RouteState {
  const { pathname, search, hash } = window.location
  return { pathname, search, hash, href: pathname + search + hash }
}

/**
 * Full-SPA navigation helper. Intercepts all internal navigation so live voice
 * calls, NDJSON streams, drafts, and Undo toasts persist across screens.
 */
export function navigate(
  to: string,
  options?: { replace?: boolean; preserveScroll?: boolean; state?: unknown },
): void {
  if (typeof window === 'undefined') return
  const target = new URL(to, window.location.origin)
  if (target.origin !== window.location.origin) {
    window.location.assign(target.href)
    return
  }
  const nextHref = target.pathname + target.search + target.hash
  const currentHref = window.location.pathname + window.location.search + window.location.hash
  if (nextHref === currentHref) {
    if (options?.replace) {
      window.history.replaceState(options?.state ?? null, '', nextHref)
    }
    window.dispatchEvent(new CustomEvent(ROUTE_EVENT, { detail: readRoute() }))
    return
  }
  if (options?.replace) {
    window.history.replaceState(options?.state ?? null, '', nextHref)
  } else {
    window.history.pushState(options?.state ?? null, '', nextHref)
  }
  window.dispatchEvent(new CustomEvent(ROUTE_EVENT, { detail: readRoute() }))
  if (!options?.preserveScroll && !target.hash) {
    window.scrollTo({ top: 0, behavior: 'auto' })
  }
}

export function isInternalHref(href: string | null | undefined): boolean {
  if (!href) return false
  if (href.startsWith('#') || href.startsWith('mailto:') || href.startsWith('tel:')) return false
  if (
    href.endsWith('.html') ||
    href.startsWith('/privacy.html') ||
    href.startsWith('/terms.html')
  ) {
    return false
  }
  try {
    const parsed = new URL(href, window.location.origin)
    return parsed.origin === window.location.origin && !parsed.pathname.startsWith('/api/')
  } catch {
    return false
  }
}

export function useRoute(): RouteState {
  const [route, setRoute] = useState<RouteState>(readRoute)

  useEffect(() => {
    const sync = () => setRoute(readRoute())
    window.addEventListener('popstate', sync)
    window.addEventListener('hashchange', sync)
    window.addEventListener(ROUTE_EVENT, sync)
    return () => {
      window.removeEventListener('popstate', sync)
      window.removeEventListener('hashchange', sync)
      window.removeEventListener(ROUTE_EVENT, sync)
    }
  }, [])

  return route
}

/**
 * Global click interceptor mounted once in App root so plain internal `<a href="/...">`
 * links across legacy feature modules also participate in full-SPA routing.
 */
export function useGlobalSpaLinkInterceptor(): void {
  useEffect(() => {
    const onClick = (event: globalThis.MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0) return
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
      const target = event.target
      if (!(target instanceof Element)) return
      const anchor = target.closest('a')
      if (!anchor) return
      if (anchor.hasAttribute('download')) return
      const relTarget = anchor.getAttribute('target')
      if (relTarget && relTarget !== '_self') return
      const rawHref = anchor.getAttribute('href')
      if (!rawHref || !isInternalHref(rawHref)) return
      event.preventDefault()
      navigate(rawHref)
    }
    document.addEventListener('click', onClick)
    return () => document.removeEventListener('click', onClick)
  }, [])
}

export interface AppLinkProps extends AnchorHTMLAttributes<HTMLAnchorElement> {
  to: string
  replace?: boolean
  preserveScroll?: boolean
}

export function AppLink({ to, replace, preserveScroll, onClick, children, ...rest }: AppLinkProps) {
  function handleClick(event: MouseEvent<HTMLAnchorElement>) {
    onClick?.(event)
    if (event.defaultPrevented || event.button !== 0) return
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    if (rest.target && rest.target !== '_self') return
    if (!isInternalHref(to)) return
    event.preventDefault()
    navigate(to, { replace, preserveScroll })
  }
  return (
    <a href={to} onClick={handleClick} {...rest}>
      {children}
    </a>
  )
}
