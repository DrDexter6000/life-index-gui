import { Link } from 'react-router';
import { useTranslation } from '@/hooks/useTranslation';

export default function NotFound() {
  const { t } = useTranslation();

  return (
    <div className="py-16 text-center" data-testid="not-found">
      <p className="mb-4 text-sm text-[var(--color-primary)]">{t('pageNotFound')}</p>
      <Link
        to="/"
        className="text-sm text-[var(--color-gold)] underline-offset-4 hover:underline"
      >
        {t('backToHome')}
      </Link>
    </div>
  );
}
