/* ------------------------------------------------------------------
 * ParticleBurst —— 纯 CSS 轻粒子绽放反馈
 *
 * 用于服药打卡（「已服用」）和全天服药满档（如 3/3）两个正向节点。
 * 零外部依赖，750ms 后自动卸载 DOM；prefers-reduced-motion 下隐藏。
 * ------------------------------------------------------------------ */

import { useEffect, useState, type CSSProperties } from 'react';
import { cn } from '../../lib/utils';

export interface ParticleBurstProps {
  /** 每次递增且 > 0 时触发一轮粒子绽放 */
  burstKey: number;
  /** soft: 8 颗小微点（单次打卡）；celebrate: 16 颗微点与星点（全天完成） */
  intensity?: 'soft' | 'celebrate';
  className?: string;
}

interface BurstSpec {
  bx: string;
  by: string;
  size: number;
  rot: string;
  delay: number;
  colorClass: string;
  star?: boolean;
}

const SOFT_SPECS: readonly BurstSpec[] = [
  { bx: '-24px', by: '-18px', size: 5, rot: '-25deg', delay: 0, colorClass: 'bg-brand-500' },
  { bx: '0px', by: '-28px', size: 6, rot: '10deg', delay: 20, colorClass: 'bg-brand-400' },
  { bx: '24px', by: '-16px', size: 5, rot: '30deg', delay: 15, colorClass: 'bg-accent' },
  { bx: '28px', by: '4px', size: 4, rot: '45deg', delay: 35, colorClass: 'bg-brand-300' },
  { bx: '16px', by: '20px', size: 4, rot: '15deg', delay: 30, colorClass: 'bg-green-500' },
  { bx: '-16px', by: '18px', size: 4, rot: '-35deg', delay: 25, colorClass: 'bg-brand-400' },
  { bx: '-28px', by: '2px', size: 5, rot: '-18deg', delay: 10, colorClass: 'bg-accent' },
  { bx: '10px', by: '-24px', size: 4, rot: '50deg', delay: 40, colorClass: 'bg-green-500' },
];

const CELEBRATE_SPECS: readonly BurstSpec[] = Array.from({ length: 16 }, (_, i) => {
  const angle = (Math.PI * 2 * i) / 16 - Math.PI / 2;
  const radius = i % 2 === 0 ? 44 : 32;
  const colors = ['bg-brand-500', 'bg-brand-300', 'bg-accent', 'bg-green-500'];
  return {
    bx: `${Math.round(Math.cos(angle) * radius)}px`,
    by: `${Math.round(Math.sin(angle) * radius)}px`,
    size: i % 3 === 0 ? 7 : 5,
    rot: `${i * 28 - 90}deg`,
    delay: (i % 4) * 28,
    colorClass: colors[i % colors.length]!,
    star: i % 4 === 0,
  };
});

export function ParticleBurst({ burstKey, intensity = 'soft', className }: ParticleBurstProps) {
  const [activeKey, setActiveKey] = useState(0);

  useEffect(() => {
    if (burstKey <= 0) return;
    setActiveKey(burstKey);
    const timer = window.setTimeout(() => {
      setActiveKey((cur) => (cur === burstKey ? 0 : cur));
    }, 750);
    return () => window.clearTimeout(timer);
  }, [burstKey]);

  if (activeKey === 0) return null;

  const specs = intensity === 'celebrate' ? CELEBRATE_SPECS : SOFT_SPECS;

  return (
    <span
      key={activeKey}
      aria-hidden="true"
      className={cn(
        'particle-burst pointer-events-none absolute left-1/2 top-1/2 z-20 h-0 w-0 motion-reduce:hidden no-print',
        className,
      )}
    >
      {specs.map((p, i) => {
        const style: CSSProperties = {
          width: `${p.size}px`,
          height: `${p.size}px`,
          animationDelay: `${p.delay}ms`,
          ['--bx' as string]: p.bx,
          ['--by' as string]: p.by,
          ['--rot' as string]: p.rot,
        };
        return (
          <span
            key={i}
            style={style}
            className={cn(
              'particle-burst-dot absolute left-0 top-0',
              p.star ? 'rounded-[2px]' : 'rounded-full',
              p.colorClass,
            )}
          />
        );
      })}
    </span>
  );
}

export default ParticleBurst;
