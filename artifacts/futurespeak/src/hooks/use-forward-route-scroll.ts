import { useEffect } from 'react';

/**
 * Browser history restores POP positions, but a client-side PUSH otherwise
 * inherits the old page's scroll. Reset only a new, unanchored path; leave
 * same-page filters, native Back/Forward and the existing hash navigator alone.
 */
export function useForwardRouteScroll() {
  useEffect(() => {
    let previousPath = window.location.pathname;
    const navigate = (event: Event) => {
      const changedPath = window.location.pathname !== previousPath;
      previousPath = window.location.pathname;
      if (event.type === 'popstate' || !changedPath || window.location.hash) return;
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    };
    window.addEventListener('pushState', navigate);
    window.addEventListener('replaceState', navigate);
    window.addEventListener('popstate', navigate);
    return () => {
      window.removeEventListener('pushState', navigate);
      window.removeEventListener('replaceState', navigate);
      window.removeEventListener('popstate', navigate);
    };
  }, []);
}
