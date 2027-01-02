import { useCallback, useEffect, useRef, type RefObject } from 'react';
import { useBeforeUnload, useBlocker, type BlockerFunction } from 'react-router';
import { useTranslation } from '@/hooks/useTranslation';

/**
 * Ask before unsaved edits are lost, whether by leaving the page in the app or
 * by closing the tab. `bypassRef` lets the editor's own exit through.
 */
export function useUnsavedChangesGuard(isDirty: boolean, bypassRef: RefObject<boolean>) {
  const { t } = useTranslation();
  const promptedBlockRef = useRef<string | null>(null);

  const shouldBlockNavigation = useCallback<BlockerFunction>(
    // Closing a photo steps back within this same entry.
    ({ currentLocation, nextLocation }) => (
      isDirty && !bypassRef.current && nextLocation.key !== currentLocation.key
    ),
    [bypassRef, isDirty],
  );
  const blocker = useBlocker(shouldBlockNavigation);

  useBeforeUnload(useCallback((event) => {
    if (!isDirty) return;
    event.preventDefault();
    event.returnValue = t('unsavedChangesPrompt');
  }, [isDirty, t]));

  useEffect(() => {
    if (blocker.state !== 'blocked') {
      promptedBlockRef.current = null;
      return;
    }

    const transitionKey = `${blocker.location.key}:${blocker.location.pathname}${blocker.location.search}`;
    if (promptedBlockRef.current === transitionKey) return;
    promptedBlockRef.current = transitionKey;

    if (window.confirm(t('unsavedChangesPrompt'))) {
      blocker.proceed();
    } else {
      blocker.reset();
    }
  }, [blocker, t]);
}
