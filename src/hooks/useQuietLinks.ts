import { useEffect } from 'react';

/**
 * Browsers print a link's address in the corner of the window while the mouse rests
 * on it, and pages cannot turn that off. So an in-app link gives up its address while
 * hovered and gets it back the moment a button or key goes down: opening in a new tab,
 * the context menu, dragging and the keyboard all keep working.
 *
 * Links to other sites keep showing where they lead.
 */
export function useQuietLinks() {
  useEffect(() => {
    let restore: (() => void) | null = null;
    let quiet: HTMLAnchorElement | null = null;

    const giveBack = () => {
      restore?.();
      restore = null;
      quiet = null;
    };

    const onPointerOver = (event: PointerEvent) => {
      const link = event.target instanceof Element ? event.target.closest('a') : null;
      if (link && link === quiet) return;
      giveBack();
      const href = link?.getAttribute('href');
      if (!link || !href || event.pointerType !== 'mouse') return;
      if (link.origin !== window.location.origin || link === document.activeElement) return;

      // Without an address it would no longer count as a link, for the cursor or for assistive tools.
      const hadRole = link.hasAttribute('role');
      if (!hadRole) link.setAttribute('role', 'link');
      link.removeAttribute('href');
      quiet = link;
      restore = () => {
        if (!hadRole) link.removeAttribute('role');
        if (!link.hasAttribute('href')) link.setAttribute('href', href);
      };
    };

    document.addEventListener('pointerover', onPointerOver, true);
    document.addEventListener('pointerdown', giveBack, true);
    document.addEventListener('keydown', giveBack, true);
    return () => {
      giveBack();
      document.removeEventListener('pointerover', onPointerOver, true);
      document.removeEventListener('pointerdown', giveBack, true);
      document.removeEventListener('keydown', giveBack, true);
    };
  }, []);
}
