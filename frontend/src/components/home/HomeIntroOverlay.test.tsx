import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HomeIntroOverlay, resetHomeIntroForTest } from './HomeIntroOverlay';

beforeEach(() => {
  resetHomeIntroForTest();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('HomeIntroOverlay', () => {
  it('首次进入展示真实 Logo 与品牌文案，按时进入退场并自动卸载', () => {
    vi.useFakeTimers();
    const { container } = render(<HomeIntroOverlay />);

    const overlay = container.querySelector('.home-intro-overlay');
    expect(overlay).not.toBeNull();
    expect(overlay?.getAttribute('data-phase')).toBe('enter');
    expect(screen.getByAltText('智诊通').getAttribute('src')).toBe('/logo-mark.svg');
    expect(screen.getByText('智诊通')).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(1060);
    });
    expect(overlay?.getAttribute('data-phase')).toBe('exiting');
    expect(overlay?.className).toContain('pointer-events-none');

    act(() => {
      vi.advanceTimersByTime(470);
    });
    expect(container.querySelector('.home-intro-overlay')).toBeNull();
  });

  it('同会话内二次挂载不再重复播放', () => {
    vi.useFakeTimers();
    const first = render(<HomeIntroOverlay />);
    expect(first.container.querySelector('.home-intro-overlay')).not.toBeNull();
    first.unmount();

    const second = render(<HomeIntroOverlay />);
    expect(second.container.querySelector('.home-intro-overlay')).toBeNull();
  });

  it('点击幕布立即触发退场并在 460ms 后卸载', () => {
    vi.useFakeTimers();
    const { container } = render(<HomeIntroOverlay />);

    const overlay = container.querySelector('.home-intro-overlay')!;
    fireEvent.click(overlay);
    expect(overlay.getAttribute('data-phase')).toBe('exiting');

    act(() => {
      vi.advanceTimersByTime(470);
    });
    expect(container.querySelector('.home-intro-overlay')).toBeNull();
  });

  it('prefers-reduced-motion: reduce 时跳过渲染', () => {
    const origMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('prefers-reduced-motion'),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    try {
      const { container } = render(<HomeIntroOverlay />);
      expect(container.querySelector('.home-intro-overlay')).toBeNull();
    } finally {
      window.matchMedia = origMatchMedia;
    }
  });
});
