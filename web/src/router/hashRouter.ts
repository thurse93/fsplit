import { useCallback, useEffect, useState } from 'preact/hooks';
import { formatGroupFragment, parseGroupFragment } from '../crypto';

export type AppRoute =
  | { readonly view: 'home' }
  | { readonly view: 'group'; readonly secret: string }
  | { readonly view: 'link_error'; readonly reason: 'invalid' }
  | {
      readonly view: 'link_error';
      readonly reason: 'unsupported_version';
      readonly version: number;
    };

const ROUTE_CHANGE_EVENT = 'fsplit:routechange';

/**
 * Pure parser converting a URL hash fragment into a typed application route.
 */
export function parseHashRoute(hash: string): AppRoute {
  const parsed = parseGroupFragment(hash);
  switch (parsed.status) {
    case 'empty':
      return { view: 'home' };
    case 'valid':
      return { view: 'group', secret: parsed.secret };
    case 'unsupported_version':
      return { view: 'link_error', reason: 'unsupported_version', version: parsed.version };
    case 'invalid':
      return { view: 'link_error', reason: 'invalid' };
  }
}

function readCurrentRoute(): AppRoute {
  return parseHashRoute(window.location.hash);
}

/**
 * Navigates back to the overview while removing any hash fragment cleanly without a trailing '#'.
 */
export function navigateToHome(): void {
  if (window.location.hash !== '') {
    window.history.pushState(null, '', window.location.pathname + window.location.search);
    window.dispatchEvent(new Event(ROUTE_CHANGE_EVENT));
  }
}

/**
 * Navigates to a group view by setting its canonical v1 URL fragment.
 */
export function navigateToGroup(secret: string): void {
  const nextHash = formatGroupFragment(secret);
  if (window.location.hash !== nextHash) {
    window.location.hash = nextHash;
  }
}

export interface UseHashRouteResult {
  readonly route: AppRoute;
  readonly goHome: () => void;
  readonly goToGroup: (secret: string) => void;
}

export function useHashRoute(): UseHashRouteResult {
  const [route, setRoute] = useState<AppRoute>(() => readCurrentRoute());

  useEffect(() => {
    const syncRoute = () => {
      setRoute(readCurrentRoute());
    };

    window.addEventListener('hashchange', syncRoute);
    window.addEventListener('popstate', syncRoute);
    window.addEventListener(ROUTE_CHANGE_EVENT, syncRoute);

    return () => {
      window.removeEventListener('hashchange', syncRoute);
      window.removeEventListener('popstate', syncRoute);
      window.removeEventListener(ROUTE_CHANGE_EVENT, syncRoute);
    };
  }, []);

  const goHome = useCallback(() => {
    navigateToHome();
  }, []);

  const goToGroup = useCallback((secret: string) => {
    navigateToGroup(secret);
  }, []);

  return { route, goHome, goToGroup };
}
