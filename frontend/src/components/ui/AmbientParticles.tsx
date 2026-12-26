/* ------------------------------------------------------------------
 * AmbientParticles —— 轻量呼吸微粒子画布（零外部依赖）
 *
 * ============ 设计边界 ============
 *
 * 医疗产品不适合满屏炫酷粒子网或高对比闪烁。
 * 这里只在两个"有留白且需要生命力"的区域使用极低对比度漂浮微粒子：
 *   · hero ：首页英雄区右上角与中上部（18–22 颗，连线 ≤ 0.08 透明度）
 *   · auth ：登录/注册桌面端左侧品牌区（28–32 颗，连线 ≤ 0.10 透明度）
 *
 * ============ 性能与无障碍 ============
 *
 * 1. 自动读取 --brand-500 / --brand-300 / --accent，监听 <html> class
 *    切换浅/深色时实时刷新色板，不需要重建画布。
 * 2. prefers-reduced-motion: reduce 时仅绘制一帧静态柔和散点，不启 rAF。
 * 3. 标签页切至后台（visibilitychange）暂停动画循环，切回恢复。
 * 4. 所有 DOM/Canvas API 均有判空保护，jsdom 单测环境下静默降级、零报错。
 * ------------------------------------------------------------------ */

import { useEffect, useRef } from 'react';
import { cn } from '../../lib/utils';

export interface AmbientParticlesProps {
  variant?: 'hero' | 'auth';
  className?: string;
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  alpha: number;
  colorIdx: 0 | 1 | 2;
  phase: number;
}

function readRgbVar(name: string, fallback: string): string {
  try {
    const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    const parts = raw.split(/\s+/).filter(Boolean);
    if (parts.length === 3) return `${parts[0]}, ${parts[1]}, ${parts[2]}`;
  } catch {
    // 忽略异常，回退默认三元组
  }
  return fallback;
}

function readPalette(): [string, string, string] {
  return [
    readRgbVar('--brand-500', '26, 154, 142'),
    readRgbVar('--brand-300', '94, 234, 212'),
    readRgbVar('--accent', '176, 81, 46'),
  ];
}

function seedParticles(count: number, width: number, height: number, variant: 'hero' | 'auth'): Particle[] {
  const list: Particle[] = [];
  for (let i = 0; i < count; i++) {
    // hero 模式把约 70% 的粒子轻轻聚在右上与中上部，避开左下标题和按钮热区
    const biasTopRight = variant === 'hero' && i % 10 < 7;
    const x = biasTopRight
      ? width * (0.42 + Math.random() * 0.56)
      : Math.random() * width;
    const y = biasTopRight
      ? height * (0.04 + Math.random() * 0.56)
      : Math.random() * height;
    const speed = variant === 'hero' ? 0.14 : 0.18;
    const colorIdx: 0 | 1 | 2 = i % 5 === 0 ? 2 : i % 2 === 0 ? 0 : 1;

    list.push({
      x,
      y,
      vx: (Math.random() - 0.5) * speed,
      vy: (Math.random() - 0.5) * speed,
      r: variant === 'hero' ? 1.4 + Math.random() * 2.0 : 1.5 + Math.random() * 2.3,
      alpha: variant === 'hero' ? 0.14 + Math.random() * 0.24 : 0.18 + Math.random() * 0.26,
      colorIdx,
      phase: Math.random() * Math.PI * 2,
    });
  }
  return list;
}

export function AmbientParticles({ variant = 'hero', className }: AmbientParticlesProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    const canvas = canvasRef.current;
    if (!canvas) return;

    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = canvas.getContext('2d');
    } catch {
      return;
    }
    if (!ctx) return;

    const particleCount = variant === 'hero' ? 20 : 30;
    const maxLinkDist = variant === 'hero' ? 78 : 100;
    const maxLinkAlpha = variant === 'hero' ? 0.08 : 0.1;

    let palette = readPalette();
    let width = 0;
    let height = 0;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    let particles: Particle[] = [];
    let rafId = 0;
    let running = false;
    let disposed = false;

    const mql =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;
    let reducedMotion = mql?.matches ?? false;

    const drawFrame = (timeMs: number) => {
      if (!ctx || width <= 0 || height <= 0) return;
      ctx.clearRect(0, 0, width, height);

      // 微连线：只连极短距离，避免形成抢眼的科技网格
      ctx.lineWidth = 0.75;
      for (let i = 0; i < particles.length; i++) {
        const a = particles[i]!;
        for (let j = i + 1; j < particles.length; j++) {
          const b = particles[j]!;
          const dx = a.x - b.x;
          const dy = a.y - b.y;
          const dist = Math.hypot(dx, dy);
          if (dist < maxLinkDist) {
            const lineAlpha = (1 - dist / maxLinkDist) * maxLinkAlpha;
            ctx.strokeStyle = `rgba(${palette[0]}, ${lineAlpha.toFixed(4)})`;
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.stroke();
          }
        }
      }

      // 粒子本体 + 极淡呼吸光晕
      const t = timeMs * 0.0012;
      for (const p of particles) {
        const breathe = reducedMotion ? 1 : 0.78 + 0.22 * Math.sin(t + p.phase);
        const rgb = palette[p.colorIdx];
        const a = p.alpha * breathe;

        ctx.fillStyle = `rgba(${rgb}, ${(a * 0.35).toFixed(4)})`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r * 2.1, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = `rgba(${rgb}, ${a.toFixed(4)})`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fill();
      }
    };

    const step = (timeMs: number) => {
      if (disposed || !running) return;
      for (const p of particles) {
        p.x += p.vx;
        p.y += p.vy;

        // 柔和边界回绕，避免粒子在边缘反复反弹产生闪烁感
        if (p.x < -12) p.x = width + 12;
        else if (p.x > width + 12) p.x = -12;
        if (p.y < -12) p.y = height + 12;
        else if (p.y > height + 12) p.y = -12;
      }
      drawFrame(timeMs);
      rafId = window.requestAnimationFrame(step);
    };

    const stopLoop = () => {
      running = false;
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };

    const startLoop = () => {
      if (disposed || running || reducedMotion || document.hidden) return;
      running = true;
      rafId = window.requestAnimationFrame(step);
    };

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const nextW = Math.max(0, Math.floor(rect.width));
      const nextH = Math.max(0, Math.floor(rect.height));
      if (nextW === 0 || nextH === 0) return;

      dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = nextW;
      height = nextH;
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);

      if (particles.length === 0) {
        particles = seedParticles(particleCount, width, height, variant);
      } else {
        for (const p of particles) {
          p.x = Math.min(Math.max(p.x, 0), width);
          p.y = Math.min(Math.max(p.y, 0), height);
        }
      }
      drawFrame(0);
    };

    resize();
    startLoop();

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(resize);
      ro.observe(canvas);
    }

    const onVisibility = () => {
      if (document.hidden) stopLoop();
      else startLoop();
    };
    document.addEventListener('visibilitychange', onVisibility);

    const onMotionChange = (e: MediaQueryListEvent) => {
      reducedMotion = e.matches;
      if (reducedMotion) {
        stopLoop();
        drawFrame(0);
      } else {
        startLoop();
      }
    };
    mql?.addEventListener?.('change', onMotionChange);

    // 浅/深色切换会改 <html> 上的 dark 类，即时重新读取 CSS 变量色板
    const mo =
      typeof MutationObserver !== 'undefined'
        ? new MutationObserver(() => {
            palette = readPalette();
            drawFrame(0);
          })
        : null;
    mo?.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });

    return () => {
      disposed = true;
      stopLoop();
      ro?.disconnect();
      mo?.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      mql?.removeEventListener?.('change', onMotionChange);
    };
  }, [variant]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className={cn('ambient-particles pointer-events-none absolute inset-0 h-full w-full no-print', className)}
    />
  );
}

export default AmbientParticles;
