import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AmbientParticles } from './AmbientParticles';
import { ParticleBurst } from './ParticleBurst';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('AmbientParticles', () => {
  it('在 jsdom 下安全挂载并带有 aria-hidden 与 no-print 标记', () => {
    const { container } = render(<AmbientParticles variant="hero" />);
    const canvas = container.querySelector('canvas');
    expect(canvas).not.toBeNull();
    expect(canvas?.getAttribute('aria-hidden')).toBe('true');
    expect(canvas?.className).toContain('no-print');
    expect(canvas?.className).toContain('ambient-particles');
  });

  it('auth 模式同样安全挂载', () => {
    const { container } = render(<AmbientParticles variant="auth" />);
    expect(container.querySelector('canvas')).not.toBeNull();
  });
});

describe('ParticleBurst', () => {
  it('burstKey 为 0 时不渲染粒子 DOM', () => {
    const { container } = render(<ParticleBurst burstKey={0} />);
    expect(container.querySelector('.particle-burst')).toBeNull();
  });

  it('burstKey > 0 时渲染对应数量粒子，750ms 后自动清理', () => {
    vi.useFakeTimers();
    const { container, rerender } = render(<ParticleBurst burstKey={0} intensity="soft" />);
    expect(container.querySelectorAll('.particle-burst-dot')).toHaveLength(0);

    rerender(<ParticleBurst burstKey={1} intensity="soft" />);
    expect(container.querySelectorAll('.particle-burst-dot')).toHaveLength(8);

    act(() => {
      vi.advanceTimersByTime(760);
    });
    expect(container.querySelector('.particle-burst')).toBeNull();
  });

  it('celebrate 模式渲染 16 颗粒子', () => {
    vi.useFakeTimers();
    const { container } = render(<ParticleBurst burstKey={1} intensity="celebrate" />);
    expect(container.querySelectorAll('.particle-burst-dot')).toHaveLength(16);
  });
});
