import { describe, expect, it, vi } from 'vitest';
import { diagnoseMediaLoadFailure } from './media-diagnostics';

describe('diagnoseMediaLoadFailure', () => {
  it('classifies 5xx responses from the app origin as backend failures', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: false, status: 500, headers: new Headers() });

    await expect(diagnoseMediaLoadFailure('/api/attachments/photo.jpg', fetchImpl)).resolves.toEqual({
      layer: 'backend',
      status: 500,
      url: '/api/attachments/photo.jpg',
    });
    expect(fetchImpl).toHaveBeenCalledWith('/api/attachments/photo.jpg', {
      method: 'HEAD',
      cache: 'no-store',
    });
  });

  it('classifies common tunnel/origin status codes as tunnel failures', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: false, status: 502, headers: new Headers({ 'content-type': 'text/html' }) });

    await expect(diagnoseMediaLoadFailure('/api/attachments/photo.jpg', fetchImpl)).resolves.toMatchObject({
      layer: 'tunnel',
      status: 502,
    });
  });

  it('does not blame the tunnel for an answer from our own backend', async () => {
    const answer = (status: number) => vi.fn().mockResolvedValue({
      ok: false, status, headers: new Headers({ 'content-type': 'application/json' }),
    });

    await expect(diagnoseMediaLoadFailure('/x.jpg', answer(504))).resolves.toMatchObject({ layer: 'busy' });
    await expect(diagnoseMediaLoadFailure('/x.jpg', answer(502))).resolves.toMatchObject({ layer: 'backend' });
  });

  it('classifies a successful probe after image onError as browser decode or render failure', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true, status: 200, headers: new Headers() });

    await expect(diagnoseMediaLoadFailure('/api/attachments/photo.jpg', fetchImpl)).resolves.toMatchObject({
      layer: 'browser',
      status: 200,
    });
  });

  it.each(['preview', 'thumbnail'])('does not blame the browser for a %s the probe never rendered', async (variant) => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true, status: 200, headers: new Headers() });
    const url = `/api/v1/media/file/attachments/photo.heic?variant=${variant}&max_px=1400`;

    await expect(diagnoseMediaLoadFailure(url, fetchImpl)).resolves.toEqual({ layer: 'unknown', status: 200, url });
    await expect(
      diagnoseMediaLoadFailure('/api/v1/media/file/attachments/photo.heic', fetchImpl),
    ).resolves.toMatchObject({ layer: 'browser' });
  });

  it('classifies rejected probes as network or tunnel interruption', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new TypeError('terminated'));

    await expect(diagnoseMediaLoadFailure('/api/attachments/photo.jpg', fetchImpl)).resolves.toMatchObject({
      layer: 'network',
      status: null,
    });
  });
});
