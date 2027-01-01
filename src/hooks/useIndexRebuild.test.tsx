import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { indexDiagnosticsAPI } from '@/lib/api-client';
import { useIndexRebuild } from './useJournals';

it('still shows a running rebuild, and its result, after leaving the page and coming back', async () => {
  let finish!: (value: Awaited<ReturnType<typeof indexDiagnosticsAPI.rebuild>>) => void;
  vi.spyOn(indexDiagnosticsAPI, 'rebuild').mockImplementation(
    () => new Promise((resolve) => { finish = resolve; }),
  );
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );

  const first = renderHook(() => useIndexRebuild(), { wrapper });
  act(() => first.result.current.mutate(true));
  await waitFor(() => expect(first.result.current.isPending).toBe(true));
  first.unmount();

  const second = renderHook(() => useIndexRebuild(), { wrapper });
  expect(second.result.current.isPending).toBe(true);
  await act(async () => finish({ success: true } as Awaited<ReturnType<typeof indexDiagnosticsAPI.rebuild>>));
  await waitFor(() => expect(second.result.current.data?.success).toBe(true));
  expect(second.result.current.isPending).toBe(false);
});
