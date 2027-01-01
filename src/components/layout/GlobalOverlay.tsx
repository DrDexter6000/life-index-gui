import { memo } from 'react';
import { useLocation } from 'react-router';
import { motion } from 'motion/react';
import { useUIStore } from '@/stores/ui';

/**
 * GlobalOverlay - 全局黑色遮罩动画层（纯 opacity scrim）
 *
 * 参与 appPhase 过渡动画：
 *   hero:    opacity 0.98（几乎全黑，遮住星轨织卷背景）
 *   entry:   opacity 0（完全透明，背景完全可见）
 *   content: 除 The Core 待机 Hero Screen 外，所有界面 opacity 0.90
 *
 * z-index: 1，位于 StarLoomBackground(0) 之上、StarDustLayer(2) 与内容(10) 之下
 */
export const GlobalOverlay = memo(function GlobalOverlay() {
  const { appPhase, homeActivated } = useUIStore();
  const location = useLocation();
  const isHeroScreen =
    appPhase === 'content' && location.pathname === '/' && !homeActivated;
  const isReadingCalm =
    appPhase === 'content' && location.pathname.startsWith('/journal/');

  const targetOpacity =
    appPhase === 'hero' ? 0.98
    : appPhase === 'entry' ? 0
    : isHeroScreen ? 0
    : isReadingCalm ? 0.94
    : 0.90;

  const duration = appPhase === 'entry' ? 2 : 1.5;

  return (
    <motion.div
      data-testid="global-overlay"
      data-target-opacity={targetOpacity}
      className="li-fixed-viewport-stage pointer-events-none"
      style={{
        zIndex: 1,
        backgroundColor: 'black',
      }}
      initial={false}
      animate={{ opacity: targetOpacity }}
      transition={{
        duration,
        ease: [0.42, 0, 0.25, 1],
      }}
    />
  );
});
