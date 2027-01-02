import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useSearchParams, useNavigate } from 'react-router';
import { publicLinkAPI } from '@/lib/api-client';
import { getErrorMessage } from '@/lib/error-messages';
import { useTranslation } from '@/hooks/useTranslation';

export default function PublicLinkExchange() {
  const { t, lang } = useTranslation();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const code = searchParams.get('code');
  const [failure, setFailure] = useState<{ code?: string } | null>(null);
  const [exchanging, setExchanging] = useState(false);
  const [typedCode, setTypedCode] = useState('');

  const exchange = useCallback(async (value: string) => {
    setExchanging(true);
    setFailure(null);
    try {
      const { redirectTo } = await publicLinkAPI.exchange({ code: value });
      navigate(redirectTo || '/', { replace: true });
    } catch (error) {
      setFailure(error as { code?: string });
      setExchanging(false);
    }
  }, [navigate]);

  useEffect(() => {
    if (!code) return;
    // Out of the address bar and the history before it is used: it works only once.
    navigate('/link', { replace: true });
    void exchange(code);
  }, [code, exchange, navigate]);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const value = typedCode.trim();
    if (value) void exchange(value);
  };

  return (
    <div className="flex justify-center px-4 py-20">
      <div className="w-full max-w-sm text-center">
        {exchanging || code ? (
          <p className="text-sm text-[var(--color-secondary)]" role="status">
            {t('publicLinkExchangeLoading')}
          </p>
        ) : (
          <form onSubmit={handleSubmit}>
            {failure && (
              <p className="mb-4 text-sm text-[var(--color-coral)]" role="alert">
                {failure.code === 'PUBLIC_LINK_CODE_INVALID'
                  ? t('publicLinkExchangeFailed')
                  : failure.code === 'PUBLIC_LINK_AUTH_NOT_CONFIGURED'
                    ? t('publicLinkExchangeDesktopOnly')
                    : getErrorMessage(failure.code ? failure : { code: 'NETWORK_ERROR' }, lang)}
              </p>
            )}
            <label htmlFor="public-link-code" className="mb-3 block text-sm leading-relaxed text-[var(--color-secondary)]">
              {t('publicLinkExchangeNoCode')}
            </label>
            <input
              id="public-link-code"
              value={typedCode}
              onChange={(event) => setTypedCode(event.target.value)}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              className="li-ether-input w-full rounded-xl px-4 py-3 text-center text-sm text-[var(--color-primary)]"
            />
            <button
              type="submit"
              disabled={!typedCode.trim()}
              className="li-action-btn mt-4 inline-flex cursor-pointer items-center justify-center rounded-full border border-[var(--color-gold)]/30 bg-[var(--color-gold-10)] px-6 py-2.5 text-xs font-medium tracking-wider text-[var(--color-gold)] hover:border-[var(--color-gold)]/50 hover:text-[var(--color-primary)] disabled:cursor-not-allowed disabled:opacity-50 font-control"
            >
              {t('publicLinkExchangeSubmit')}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
