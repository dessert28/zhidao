/* ------------------------------------------------------------------
 * 悬浮的「问一句」
 *
 * ============ 它为什么必须常驻 ============
 *
 * 这一页讲的是"今天吃什么药、还要准备什么"，都是**答案**。
 * 但患者看到答案之后最常冒出来的是一句话的问题 ——
 * 「这个药能和降压药一起吃吗」「头晕该挂什么科」。
 * 如果入口是顶部导航里的「问诊」，他得先退出当前这屏、丢掉上下文。
 *
 * 所以它是一个常驻在拇指热区的入口，点了就带着这屏的上下文去问。
 *
 * ============ 为什么是 <Link> 而不是输入框 ============
 *
 * 真输入框意味着首页要背上对话组件（端侧脱敏模型、流式渲染、
 * 消息持久化）。那是问诊页的职责。这里的定位是"把你送到能问的地方"，
 * 一句话都不假装能答 —— 假输入框点进去什么都发不出去，比没有更糟。
 *
 * 内部不再嵌 <button>：一个可点区域里套按钮，屏幕阅读器会读成两个控件。
 * ------------------------------------------------------------------ */

import { Link } from 'react-router-dom';
import { MicIcon, PlusIcon, SendIcon } from '../ui/icons';

export function AskBar() {
  return (
    /*
      底部固定条。
      外面这层渐变不是为了好看：没有它，滚动时内容会在条的边缘
      被"一刀切断"，看着像页面坏了。渐变让文字自然淡出到背景。
      两侧留 16px 与内容区对齐。
    */
    <div className="pointer-events-none fixed inset-x-0 bottom-0 z-10 bg-gradient-to-t from-gray-50 via-gray-50/95 to-transparent px-4 pb-4 pt-8">
      <Link
        to="/chat"
        aria-label="去 AI 导诊：把今天的情况告诉 AI 导诊助手"
        className="group pointer-events-auto mx-auto flex max-w-[640px] animate-fade-up items-center gap-2.5 rounded-full border border-brand-200/80 bg-gradient-to-r from-surface via-surface to-brand-50/85 py-2 pl-2.5 pr-2 shadow-lift ring-1 ring-brand-100/60 transition-[transform,border-color,box-shadow] duration-200 hover:-translate-y-0.5 hover:border-brand-300 hover:shadow-[0_14px_36px_-14px_rgb(16_40_40/0.38)]"
      >
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-brand-50 text-brand-700 transition-colors group-hover:bg-brand-100">
          <MicIcon size={18} />
        </span>
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-gray-500 transition-colors group-hover:text-gray-700">
          问一句：我该注意什么…
        </span>
        <span
          aria-hidden="true"
          className="hidden items-center gap-1 rounded-md bg-brand-50 px-1.5 py-0.5 text-2xs font-bold tracking-wide text-brand-700 sm:inline-flex"
        >
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-brand-500" />
          AI
        </span>
        <span
          aria-hidden="true"
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-gray-200 text-gray-500 transition-colors group-hover:border-brand-200 group-hover:text-brand-700"
        >
          <PlusIcon size={13} />
        </span>
        <span
          aria-hidden="true"
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-brand-500 to-brand-700 text-white transition-transform duration-200 group-hover:scale-105"
        >
          <SendIcon size={16} />
        </span>
      </Link>
    </div>
  );
}

export default AskBar;
