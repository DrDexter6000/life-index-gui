import { useCallback, useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { useTranslation } from '@/hooks/useTranslation';
import {
  getAppScrollMetrics,
  getAppScrollTop,
  scrollAppTo,
  subscribeAppScroll,
} from '@/lib/scroll-container';

/**
 * ScrollProgress — thin gold line at viewport top
 */
export function ScrollProgress() {
  const [progress, setProgress] = useState(0);

  useEffect(() => {
    const onScroll = () => {
      const { scrollTop, scrollHeight, clientHeight } = getAppScrollMetrics();
      const docHeight = scrollHeight - clientHeight;
      const ratio = docHeight > 0 ? scrollTop / docHeight : 0;
      setProgress(Math.min(1, Math.max(0, ratio)));
    };
    return subscribeAppScroll(onScroll);
  }, []);

  return (
    <div
      className="pointer-events-none fixed left-0 right-0 top-0 z-[200] h-0.5"
      style={{ opacity: progress > 0 ? 1 : 0, transition: 'opacity 0.15s' }}
    >
      <div
        className="h-full origin-left"
        style={{
          background: 'linear-gradient(90deg, var(--color-gold-40), var(--color-gold))',
          transform: `scaleX(${progress})`,
          transition: 'transform 0.15s linear',
        }}
      />
    </div>
  );
}

/**
 * ScrollToTop — floating button that appears after scrolling
 */
export function ScrollToTop({ aboveDock = false }: { aboveDock?: boolean }) {
  const [visible, setVisible] = useState(false);
  const { t } = useTranslation();

  useEffect(() => {
    const onScroll = () => setVisible(getAppScrollTop() > 400);
    return subscribeAppScroll(onScroll);
  }, []);

  const scrollToTop = useCallback(() => {
    scrollAppTo(0, 'smooth');
  }, []);

  return (
    <AnimatePresence>
      {visible && (
        <motion.button
          type="button"
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 20 }}
          transition={{ duration: 0.3, ease: [0.23, 1, 0.32, 1] }}
          onClick={scrollToTop}
          aria-label={t('backToTop')}
          className={`fixed bottom-24 right-6 z-[90] flex h-11 w-11 cursor-pointer items-center justify-center rounded-full border border-white/10 bg-[var(--color-ether-surface)] text-[var(--color-gold)] transition-colors duration-300 hover:border-[var(--color-gold)]/45 ${aboveDock ? 'max-sm:bottom-32' : ''}`}
        >
          <span className="material-symbols-outlined text-lg text-[var(--color-gold)]">arrow_upward</span>
        </motion.button>
      )}
    </AnimatePresence>
  );
}
