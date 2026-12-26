# -*- coding: utf-8 -*-
"""
《智诊通》作品介绍文档 V1.1 构建入口脚本。

步骤：
1. 确保备份文件存在：output/backup-intro-doc/智诊通-作品介绍文档-20261225-备份.docx
2. 调用 intro_doc_lib + intro_chapters_part1 + intro_chapters_part2 生成 docx
3. 通过 Microsoft Word COM 自动更新目录与所有域、重排页码、收敛目录样式确保单页、
   保存 docx 并导出 PDF（FileFormat=17）
4. 复制 PDF 至项目根目录：智诊通_作品介绍文档_V1.1.pdf（绝不触碰用户带批注原 PDF）
"""

from __future__ import annotations

import os
import shutil
import sys
import time

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
DOCS_DIR = os.path.dirname(SCRIPT_DIR)
ROOT_DIR = os.path.dirname(DOCS_DIR)

if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

BACKUP_DOCX = os.path.join(
    ROOT_DIR, "output", "backup-intro-doc", "智诊通-作品介绍文档-20261225-备份.docx"
)
OUT_DOCX = os.path.join(DOCS_DIR, "智诊通-作品介绍文档.docx")
OUT_PDF = os.path.join(DOCS_DIR, "智诊通-作品介绍文档.pdf")
ROOT_PDF_V11 = os.path.join(ROOT_DIR, "智诊通_作品介绍文档_V1.1.pdf")
IMG_DIR = os.path.join(DOCS_DIR, "assets", "intro-doc")

# Word COM 常量
WD_EXPORT_PDF = 17
WD_ALIGN_LEFT = 0
WD_LINE_SPACE_MULTIPLE = 5
WD_TAB_ALIGN_RIGHT = 2
WD_TAB_LEADER_DOTS = 1
WD_STATISTIC_PAGES = 2
CM_TO_PT = 28.3464567
CONTENT_W_PT = 15.92 * CM_TO_PT


def ensure_backup() -> None:
    os.makedirs(os.path.dirname(BACKUP_DOCX), exist_ok=True)
    if not os.path.isfile(BACKUP_DOCX):
        if not os.path.isfile(OUT_DOCX):
            raise FileNotFoundError(f"找不到原始 docx，无法创建备份：{OUT_DOCX}")
        shutil.copy2(OUT_DOCX, BACKUP_DOCX)
        print(f"[backup] 已创建备份：{BACKUP_DOCX}")
    else:
        print(f"[backup] 备份已存在：{BACKUP_DOCX}")


def _compact_toc_in_word(word_doc) -> int:
    """Word 更新目录后复核并压紧 TOC 条目样式，确保整个目录稳稳落在一页内。"""
    if word_doc.TablesOfContents.Count < 1:
        return 0
    toc = word_doc.TablesOfContents(1)
    toc_range = toc.Range
    count = 0

    for i in range(1, toc_range.Paragraphs.Count + 1):
        p = toc_range.Paragraphs(i)
        text = p.Range.Text.strip()
        if not text:
            continue
        count += 1
        try:
            style_name = str(p.Style.NameLocal).lower()
        except Exception:
            style_name = ""
        is_lvl1 = ("1" in style_name) and ("toc" in style_name or "目录" in style_name)
        is_lvl2 = ("2" in style_name) and ("toc" in style_name or "目录" in style_name)

        pf = p.Format
        pf.SpaceBefore = 2.0 if is_lvl1 else 1.2
        pf.SpaceAfter = 1.2
        pf.LineSpacingRule = WD_LINE_SPACE_MULTIPLE
        pf.LineSpacing = 1.15 * 12.0  # Word COM 多倍行距：12pt × 倍数
        pf.FirstLineIndent = 0.0
        pf.LeftIndent = 0.0 if is_lvl1 else (0.74 * CM_TO_PT)
        pf.RightIndent = 0.0
        pf.Alignment = WD_ALIGN_LEFT
        try:
            pf.TabStops.ClearAll()
            pf.TabStops.Add(Position=CONTENT_W_PT, Alignment=WD_TAB_ALIGN_RIGHT, Leader=WD_TAB_LEADER_DOTS)
        except Exception:
            pass

        try:
            f = p.Range.Font
            f.Size = 10.5
            f.NameFarEast = "宋体"
            f.NameAscii = "Times New Roman"
            f.NameOther = "Times New Roman"
            f.Bold = -1 if is_lvl1 else 0
            f.ColorIndex = 1  # wdBlack
            f.Underline = 0
        except Exception:
            pass
    return count


def _check_toc_pages(word_doc) -> int:
    """返回目录页本身跨越的总页数（Section 2）。"""
    if word_doc.Sections.Count < 2:
        return 0
    sec2 = word_doc.Sections(2)
    start_pg = sec2.Range.Characters.First.Information(3)  # wdActiveEndPageNumber
    end_pg = sec2.Range.Characters.Last.Information(3)
    return int(end_pg - start_pg + 1)


def update_and_export_with_word(docx_path: str, pdf_path: str) -> tuple[int, int, int]:
    """用 Word COM 更新目录与所有域、重排分页、保存 docx 并导出 PDF。"""
    import win32com.client

    abs_docx = os.path.abspath(docx_path)
    abs_pdf = os.path.abspath(pdf_path)

    word = None
    word_doc = None
    try:
        word = win32com.client.DispatchEx("Word.Application")
        word.Visible = False
        word.DisplayAlerts = 0  # wdAlertsNone

        word_doc = word.Documents.Open(abs_docx)
        time.sleep(0.3)

        # 第一次更新域与目录
        word_doc.Fields.Update()
        if word_doc.TablesOfContents.Count >= 1:
            word_doc.TablesOfContents(1).Update()
        toc_entries = _compact_toc_in_word(word_doc)

        # 重排后再刷新页码与目录页码，确保目录页码与最终正文严格一致
        word_doc.Repaginate()
        if word_doc.TablesOfContents.Count >= 1:
            word_doc.TablesOfContents(1).UpdatePageNumbers()
        word_doc.Fields.Update()
        toc_entries = _compact_toc_in_word(word_doc)

        # 若极端情况下目录超过 1 页，进一步收紧间距
        word_doc.Repaginate()
        toc_span = _check_toc_pages(word_doc)
        if toc_span > 1 and word_doc.TablesOfContents.Count >= 1:
            toc_range = word_doc.TablesOfContents(1).Range
            for i in range(1, toc_range.Paragraphs.Count + 1):
                p = toc_range.Paragraphs(i)
                p.Format.SpaceBefore = 0.5
                p.Format.SpaceAfter = 0.5
                p.Format.LineSpacing = 1.05 * 12.0
                try:
                    p.Range.Font.Size = 10.0
                except Exception:
                    pass
            word_doc.Repaginate()
            word_doc.TablesOfContents(1).UpdatePageNumbers()
            word_doc.Repaginate()
            toc_span = _check_toc_pages(word_doc)

        total_pages = int(word_doc.ComputeStatistics(WD_STATISTIC_PAGES))
        word_doc.Save()
        word_doc.SaveAs2(abs_pdf, FileFormat=WD_EXPORT_PDF)
        return toc_entries, toc_span, total_pages
    finally:
        if word_doc is not None:
            try:
                word_doc.Close(SaveChanges=False)
            except Exception:
                pass
        if word is not None:
            try:
                word.Quit()
            except Exception:
                pass


def main() -> int:
    ensure_backup()

    from intro_doc_lib import create_document
    from intro_chapters_part1 import render_part1
    from intro_chapters_part2 import render_part2

    print("[build] 正在生成 docx ...")
    doc = create_document()
    render_part1(doc)
    render_part2(doc, IMG_DIR)
    doc.save(OUT_DOCX)
    print(f"[build] 已保存初稿：{OUT_DOCX} ({os.path.getsize(OUT_DOCX):,} bytes)")

    print("[word] 正在调用 Microsoft Word 更新目录、域并导出 PDF ...")
    toc_entries, toc_span, total_pages = update_and_export_with_word(OUT_DOCX, OUT_PDF)

    shutil.copy2(OUT_PDF, ROOT_PDF_V11)

    print("\n=== 构建完成摘要 ===")
    for p in (OUT_DOCX, OUT_PDF, ROOT_PDF_V11, BACKUP_DOCX):
        sz = os.path.getsize(p) if os.path.isfile(p) else -1
        print(f"  {p}  ({sz:,} bytes)")
    print(f"  目录条目数：{toc_entries}")
    print(f"  目录占页数：{toc_span}")
    print(f"  文档总页数：{total_pages}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
