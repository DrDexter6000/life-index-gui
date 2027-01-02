import { useCallback, useLayoutEffect, useRef } from 'react';
import { useLocation } from 'react-router';

/**
 * Guard for async work started on a route. Call the returned starter when the
 * work begins; its predicate returns `false` as soon as the component unmounts
 * or the active pathname changes, so a late result cannot navigate or scroll a
 * new route while `Layout` keeps the exiting page mounted during its fade-out.
 */
export function useRouteTaskGuard() {
  const { pathname } = useLocation();
  const pathnameRef = useRef(pathname);
  const mountedRef = useRef(false);

  useLayoutEffect(() => {
    pathnameRef.current = pathname;
  }, [pathname]);
  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  return useCallback(() => {
    const startedAt = pathnameRef.current;
    return () => mountedRef.current && pathnameRef.current === startedAt;
  }, []);
}
