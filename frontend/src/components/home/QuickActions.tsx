/* ------------------------------------------------------------------
 * 首页六个快捷入口
 *
 * ============ 为什么是六个，且第一个是实心的 ============
 *
 * 导航收到五项之后，"健康管家/病历/摘要"这些资料型入口需要另一个
 * 落脚点 —— 就是这里。六个是两列的整数倍，也刚好覆盖全站所有高频动作。
 *
 * 只有第一项用实心色标：它代表"今天最该做的那件事"。
 * 六个都上色等于六个都在喊，而首页已经有一个主行动（英雄区右下角），
 * 所以这里只做"轻量提示"，真正的重点留给那颗按钮。
 *
 * ============ 图标为什么手写 ============
 *
 * 见 components/ui/icons.tsx 的注释：全站不到 20 个图形，
 * 为它们引一个图标库等于给首屏多加一个请求。
 * ------------------------------------------------------------------ */

import type { ComponentType } from 'react';
import { Link } from 'react-router-dom';
import {
  CalendarCheckIcon,
  ChatIcon,
  ChevronRightIcon,
  HeartIcon,
  PinIcon,
  ReportIcon,
  SheetIcon,
  type IconProps,
} from '../ui/icons';

interface QuickItem {
  to: string;
  label: string;
  Icon: ComponentType<IconProps>;
  /** 实心色标：全组只有一个 */
  primary?: boolean;
}

/*
 * 按「AI / 去医院 / 长期管理」分组，AI 导诊用暖赭点睛，其余为线框入口。
 * 一个屏幕只保留英雄区底部那颗实心主按钮，这里不再抢焦点。
 */
const GROUPS: Array<{ title: string; items: QuickItem[] }> = [
  {
    title: 'AI',
    items: [
      { to: '/chat', label: 'AI 导诊', Icon: ChatIcon, primary: true },
      { to: '/records', label: '上传病历', Icon: ReportIcon },
    ],
  },
  {
    title: '去医院',
    items: [
      { to: '/booking', label: '预约挂号', Icon: CalendarCheckIcon },
      { to: '/visit', label: '到院导航', Icon: PinIcon },
    ],
  },
  {
    title: '长期管理',
    items: [
      { to: '/health', label: '健康管家', Icon: HeartIcon },
      { to: '/summary', label: '给医生的一页纸', Icon: SheetIcon },
    ],
  },
];

export function QuickActions() {
  return (
    <div className="relative mt-4 space-y-2.5">
      {GROUPS.map((group) => (
        <div key={group.title}>
          <div className="mb-1 text-2xs font-medium tracking-wide text-gray-500">{group.title}</div>
          <div className="grid grid-cols-2 gap-2">
            {group.items.map(({ to, label, Icon, primary }) => (
              <Link
                key={to}
                to={to}
                className={
                  'group flex items-center gap-2 rounded-xl border px-3 py-2.5 text-sm font-medium transition-[transform,border-color,box-shadow,color] duration-200 ease-spring hover:-translate-y-0.5 hover:shadow-apple active:scale-[0.98] ' +
                  (primary
                    ? 'border-accent/40 bg-accent-soft/90 text-accent-strong hover:border-accent'
                    : 'border-gray-200/80 bg-surface/90 text-gray-800 hover:border-brand-300 hover:text-brand-700')
                }
              >
                <span
                  className={
                    'flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-transform duration-200 group-hover:scale-105 ' +
                    (primary
                      ? 'bg-accent text-white'
                      : 'bg-brand-50 text-brand-700 group-hover:bg-brand-100')
                  }
                >
                  <Icon size={16} />
                </span>
                <span className="min-w-0 leading-snug">{label}</span>
                <ChevronRightIcon
                  size={12}
                  className="ml-auto hidden shrink-0 text-brand-500 opacity-0 transition-all duration-150 group-hover:translate-x-0.5 group-hover:opacity-100 sm:block"
                />
              </Link>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

export default QuickActions;
