import { useEffect } from 'react';
import { useLocation } from 'wouter';

/** Keep tab/history names aligned with the visible route, including async pages. */
export function useDocumentTitle(siteName: string) {
  const [location] = useLocation();

  useEffect(() => {
    const main = document.getElementById('main');
    const update = () => {
      // Dialogs are portalled outside main and must not rename the current page.
      const heading = main?.querySelector('h1')?.textContent?.replace(/\s+/g, ' ').trim();
      const title = location !== '/' && heading && heading !== siteName
        ? `${heading} — ${siteName}`
        : siteName;
      if (document.title !== title) document.title = title;
    };
    update();
    if (!main) return;

    const observer = new MutationObserver(update);
    observer.observe(main, { childList: true, characterData: true, subtree: true });
    return () => observer.disconnect();
  }, [location, siteName]);
}
