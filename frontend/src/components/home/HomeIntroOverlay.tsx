/* ------------------------------------------------------------------
 * HomeIntroOverlay —— 贴合「智诊通」圆角十字新芽图标的首页进场动效
 *
 * 视觉锚点全部取自 public/logo-mark.svg：
 *   · 三段渐变色：晴海蓝 #1a9aba → 翡翠青 #409c88 → 晨光暖黄 #e3d144
 *   · 几何形态：圆角医疗十字轮廓 + 中心新芽 + 左上水滴圆点
 *
 * 播放策略：
 *   · 首次打开 / 刷新页面自动播放（约 1.45s），单页内切回首页不重复打扰
 *   · URL 带 ?intro=1 可强制重播演示
 *   · 轻触任意处或按 Escape 可立即丝滑跳过
 *   · prefers-reduced-motion: reduce 时直接跳过不渲染
 * ------------------------------------------------------------------ */

import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import Logo from '../ui/Logo';

const HOLD_MS = 1050;
const EXIT_MS = 460;

/** 本次浏览器标签页生命周期内是否已播过 */
let playedInSession = false;

/** 仅用于单元测试复位会话标记 */
export function resetHomeIntroForTest(): void {
  playedInSession = false;
}

function shouldPlayIntro(): boolean {
  if (typeof window === 'undefined') return false;
  if (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  ) {
    return false;
  }
  try {
    const forced = new URLSearchParams(window.location.search).get('intro');
    if (forced === '1') return true;
  } catch {
    // 忽略异常，回退会话标记判断
  }
  return !playedInSession;
}

interface DewMote {
  mx: string;
  my: string;
  size: number;
  delay: number;
  color: string;
}

/** 8 颗从新芽中心温柔散开的晴海蓝/翡翠青/晨光暖黄微光露珠 */
const DEW_MOTES: readonly DewMote[] = [
  { mx: '-68px', my: '-42px', size: 7, delay: 110, color: '#1a9aba' },
  { mx: '-24px', my: '-78px', size: 5, delay: 150, color: '#1e98a6' },
  { mx: '34px', my: '-74px', size: 6, delay: 180, color: '#409c88' },
  { mx: '76px', my: '-34px', size: 7, delay: 130, color: '#9eb759' },
  { mx: '80px', my: '24px', size: 5, delay: 200, color: '#e3d144' },
  { mx: '38px', my: '68px', size: 6, delay: 170, color: '#76aa6a' },
  { mx: '-42px', my: '64px', size: 5, delay: 190, color: '#28999d' },
  { mx: '-78px', my: '18px', size: 6, delay: 140, color: '#1a9aba' },
];

type Phase = 'enter' | 'exiting' | 'done';

export function HomeIntroOverlay() {
  const [phase, setPhase] = useState<Phase>(() => {
    if (shouldPlayIntro()) {
      playedInSession = true;
      return 'enter';
    }
    return 'done';
  });

  const holdTimerRef = useRef<number | null>(null);
  const doneTimerRef = useRef<number | null>(null);

  const clearTimers = useCallback(() => {
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    if (doneTimerRef.current !== null) {
      window.clearTimeout(doneTimerRef.current);
      doneTimerRef.current = null;
    }
  }, []);

  const dismiss = useCallback(() => {
    setPhase((cur) => {
      if (cur !== 'enter') return cur;
      clearTimers();
      doneTimerRef.current = window.setTimeout(() => {
        setPhase('done');
        doneTimerRef.current = null;
      }, EXIT_MS);
      return 'exiting';
    });
  }, [clearTimers]);

  useEffect(() => {
    if (phase !== 'enter') return;

    holdTimerRef.current = window.setTimeout(() => {
      setPhase('exiting');
      holdTimerRef.current = null;
      doneTimerRef.current = window.setTimeout(() => {
        setPhase('done');
        doneTimerRef.current = null;
      }, EXIT_MS);
    }, HOLD_MS);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') dismiss();
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      window.removeEventListener('keydown', onKeyDown);
      clearTimers();
    };
    // 仅在初始 enter 挂载时编排定时器；exiting 阶段保留 doneTimer 直到 unmount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    return () => clearTimers();
  }, [clearTimers]);

  if (phase === 'done') return null;

  const exiting = phase === 'exiting';

  return (
    <div
      role="presentation"
      data-phase={phase}
      onClick={dismiss}
      className={
        'home-intro-overlay no-print fixed inset-0 z-50 flex cursor-pointer select-none flex-col items-center justify-center bg-gray-50/92 backdrop-blur-2xl transition-[opacity,transform] duration-[460ms] ease-apple ' +
        (exiting ? 'pointer-events-none scale-[1.035] opacity-0' : 'scale-100 opacity-100')
      }
    >
      {/* 三瓣图标同色系极光绽放 */}
      <div
        aria-hidden="true"
        className="intro-aurora pointer-events-none absolute h-[380px] w-[460px] max-w-[92vw] rounded-full"
      />

      {/* 中央图标舞台 */}
      <div className="relative flex h-36 w-36 items-center justify-center">
        {/* 两圈同心生命脉动光环 */}
        <span
          aria-hidden="true"
          className="intro-halo pointer-events-none absolute h-24 w-24 rounded-[28px] border border-[#1a9aba]/45"
        />
        <span
          aria-hidden="true"
          style={{ animationDelay: '240ms' }}
          className="intro-halo pointer-events-none absolute h-24 w-24 rounded-[28px] border border-[#62a473]/45"
        />

        {/* 8 颗图标三色微光露珠 */}
        {DEW_MOTES.map((m, idx) => {
          const style: CSSProperties = {
            width: `${m.size}px`,
            height: `${m.size}px`,
            backgroundColor: m.color,
            boxShadow: `0 0 10px ${m.color}`,
            animationDelay: `${m.delay}ms`,
            ['--mx' as string]: m.mx,
            ['--my' as string]: m.my,
          };
          return (
            <span
              key={idx}
              aria-hidden="true"
              style={style}
              className="intro-mote pointer-events-none absolute left-1/2 top-1/2 rounded-full"
            />
          );
        })}

        {/* 一笔流光描边：外围圆角十字轮廓 + 左上水滴光点 */}
        <svg
          viewBox="0 0 144 144"
          className="pointer-events-none absolute inset-0 h-36 w-36"
          aria-hidden="true"
        >
          <defs>
            <linearGradient id="intro-cross-grad" x1="12%" y1="15%" x2="90%" y2="85%">
              <stop offset="0%" stopColor="#1a9aba" />
              <stop offset="52%" stopColor="#4c9f80" />
              <stop offset="100%" stopColor="#e3d144" />
            </linearGradient>
          </defs>
          <rect
            x="16"
            y="16"
            width="112"
            height="112"
            rx="34"
            fill="none"
            stroke="url(#intro-cross-grad)"
            strokeWidth="2.2"
            strokeLinecap="round"
            className="intro-stroke-path"
            opacity="0.82"
          />
          <circle
            cx="50"
            cy="39"
            r="3"
            fill="#1a9aba"
            className="animate-fade-in"
            style={{ animationDelay: '340ms' }}
          />
        </svg>

        {/* iOS Squircle 毛玻璃徽章 + 真实 Logo + 斜向液态玻璃扫光 */}
        <div className="intro-medallion intro-sheen apple-glass relative flex h-[92px] w-[92px] items-center justify-center overflow-hidden rounded-[26px] border border-white/75 shadow-apple-lg dark:border-white/15">
          <Logo size={62} className="relative z-10" />
        </div>
      </div>

      {/* Apple Keynote 风格字标 */}
      <div className="relative mt-5 flex flex-col items-center text-center">
        <div className="intro-wordmark bg-gradient-to-r from-[#1a9aba] via-[#349a91] to-[#aabb55] bg-clip-text text-2xl font-bold tracking-[0.1em] text-transparent">
          智诊通
        </div>
        <p
          className="mt-1.5 animate-fade-up text-xs font-medium tracking-[0.14em] text-gray-500"
          style={{ animationDelay: '340ms' }}
        >
          跨院健康档案 · AI 导诊助手
        </p>
      </div>

      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          dismiss();
        }}
        className="mt-8 animate-fade-in rounded-full px-3 py-1 text-2xs tracking-wide text-gray-400 transition-colors hover:text-gray-600"
        style={{ animationDelay: '420ms' }}
      >
        轻触任意处进入
      </button>
    </div>
  );
}

export default HomeIntroOverlay;
