import { describe, expect, it, afterEach, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import PublicLinkExchange from './PublicLinkExchange';

const mocks = vi.hoisted(() => ({
  publicLinkAPI: {
    exchange: vi.fn(),
  },
}));

vi.mock('@/lib/api-client', () => ({
  publicLinkAPI: mocks.publicLinkAPI,
}));

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="current-location">{location.pathname}{location.search}</div>;
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/" element={<LocationProbe />} />
        <Route path="/link" element={(
          <>
            <PublicLinkExchange />
            <LocationProbe />
          </>
        )}
        />
      </Routes>
    </MemoryRouter>,
  );
}

describe('PublicLinkExchange', () => {
  afterEach(() => {
    mocks.publicLinkAPI.exchange.mockReset();
  });

  it('exchanges the code and replaces the route with a clean redirect target', async () => {
    mocks.publicLinkAPI.exchange.mockResolvedValue({ redirectTo: '/' });

    renderAt('/link?code=abc123');

    await waitFor(() => {
      expect(mocks.publicLinkAPI.exchange).toHaveBeenCalledWith({ code: 'abc123' });
    });
    await waitFor(() => {
      expect(screen.getByTestId('current-location')).toHaveTextContent('/');
    });
  });

  it('takes the code out of the URL, explains a refused one, and accepts another by hand', async () => {
    mocks.publicLinkAPI.exchange.mockRejectedValueOnce(
      Object.assign(new Error('Code is missing, wrong, expired, or already used.'), { code: 'PUBLIC_LINK_CODE_INVALID' }),
    );

    renderAt('/link?code=expired');

    await waitFor(() => {
      expect(mocks.publicLinkAPI.exchange).toHaveBeenCalledWith({ code: 'expired' });
    });
    expect(await screen.findByRole('alert')).toHaveTextContent('这个码不对、已过期，或已经用过');
    expect(screen.getByTestId('current-location')).toHaveTextContent(/^\/link$/);

    mocks.publicLinkAPI.exchange.mockResolvedValue({ redirectTo: '/' });
    fireEvent.change(screen.getByRole('textbox'), { target: { value: ' fresh-code ' } });
    fireEvent.click(screen.getByRole('button', { name: '连接' }));
    await waitFor(() => expect(screen.getByTestId('current-location')).toHaveTextContent(/^\/$/));
    expect(mocks.publicLinkAPI.exchange).toHaveBeenLastCalledWith({ code: 'fresh-code' });
  });

  it('does not blame the code when the computer cannot be reached', async () => {
    mocks.publicLinkAPI.exchange.mockRejectedValue(new TypeError('Failed to fetch'));
    renderAt('/link?code=abc123');
    expect(await screen.findByRole('alert')).toHaveTextContent('网络连接失败');
  });

  it('does not exchange when the URL has no code', async () => {
    renderAt('/link');

    expect(await screen.findByText(/请输入一次性码/)).toBeInTheDocument();
    expect(mocks.publicLinkAPI.exchange).not.toHaveBeenCalled();
    expect(screen.getByTestId('current-location')).toHaveTextContent('/link');
  });

  it('explains clearly when a user opens /link on the desktop backend', async () => {
    mocks.publicLinkAPI.exchange.mockRejectedValue(
      Object.assign(new Error('Public link auth is not configured'), {
        code: 'PUBLIC_LINK_AUTH_NOT_CONFIGURED',
      }),
    );

    renderAt('/link');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'any-code' } });
    fireEvent.click(screen.getByRole('button', { name: '连接' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('这里是电脑端，无需配对；请用手机打开配对链接。');
  });
});
