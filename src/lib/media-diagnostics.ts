export type MediaFailureLayer = 'backend' | 'busy' | 'tunnel' | 'browser' | 'network' | 'http' | 'unknown';

export interface MediaLoadDiagnostic {
  layer: MediaFailureLayer;
  status: number | null;
  url: string;
}

type MediaProbeFetch = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Pick<Response, 'ok' | 'status' | 'headers'>>;

const TUNNEL_ORIGIN_STATUS = new Set([502, 503, 504, 522, 523, 524]);

export async function diagnoseMediaLoadFailure(
  url: string,
  fetchImpl: MediaProbeFetch | undefined = globalThis.fetch,
): Promise<MediaLoadDiagnostic> {
  if (!fetchImpl) {
    return { layer: 'unknown', status: null, url };
  }

  try {
    const response = await fetchImpl(url, { method: 'HEAD', cache: 'no-store' });
    if (response.ok) {
      // HEAD only confirms the file is readable; it never renders the derivative. So for
      // a preview or thumbnail, either rendering or the browser may have failed.
      if (/[?&]variant=(?:preview|thumbnail)\b/.test(url)) {
        return { layer: 'unknown', status: response.status, url };
      }
      return { layer: 'browser', status: response.status, url };
    }
    // Our own backend answers failures in JSON; a tunnel sends its own page instead.
    const fromBackend = response.headers.get('content-type')?.includes('json') ?? false;
    if (fromBackend && response.status === 504) {
      return { layer: 'busy', status: response.status, url };
    }
    if (!fromBackend && TUNNEL_ORIGIN_STATUS.has(response.status)) {
      return { layer: 'tunnel', status: response.status, url };
    }
    if (response.status >= 500) {
      return { layer: 'backend', status: response.status, url };
    }
    return { layer: 'http', status: response.status, url };
  } catch {
    return { layer: 'network', status: null, url };
  }
}
