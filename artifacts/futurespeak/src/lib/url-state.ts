import { useMemo } from 'react';
import { useSearch } from 'wouter';

/** Read several query-string keys, kept in sync with any navigation: browser back/forward,
 *  in-app Wouter push/replace, and parent-driven navigation inside the preview frame. */
export function useUrlState(keys: string[]) {
  // useSearch re-renders on popstate, pushState and replaceState (Wouter patches history).
  const search = useSearch();
  const keyList = keys.join('\u0000');
  const state = useMemo(() => {
    const sp = new URLSearchParams(search);
    return Object.fromEntries(keyList.split('\u0000').map((k) => [k, sp.get(k) ?? ''])) as Record<string, string>;
  }, [search, keyList]);
  /** push=true adds a history entry (record selection); false replaces (filters, pages, closing). */
  const update = (patch: Record<string, string | number | null>, push = false) => {
    const sp = new URLSearchParams(window.location.search);
    for (const [k, v] of Object.entries(patch)) {
      if (v === null || v === '' || (v === 1 && k.endsWith('page'))) sp.delete(k); else sp.set(k, String(v));
    }
    const qs = sp.toString();
    // Keep the real document pathname (including any base or preview-frame prefix).
    const next = `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash}`;
    if (next !== `${window.location.pathname}${window.location.search}${window.location.hash}`) {
      window.history[push ? 'pushState' : 'replaceState'](window.history.state, '', next);
    }
  };
  return [state, update] as const;
}
