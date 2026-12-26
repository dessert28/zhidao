# -*- coding: utf-8 -*-
"""
《智诊通》作品介绍文档 V1.1 通用排版库。

版式规范：
- A4 (21.0 × 29.7 cm)，四周边距 2.54 cm（版心宽 15.92 cm）
- 正文：宋体 / Times New Roman，12pt（小四），1.5 倍行距，两端对齐，首行缩进 0.74 cm
- Heading 1：黑体 16pt 加粗，段前 16pt（分页时 0pt），段后 10pt，左对齐，keep_with_next
- Heading 2：黑体 14pt 加粗，段前 11pt，段后 5pt，左对齐，keep_with_next
- 三线表：原生 Word 表格（严禁外层单格 cantSplit 嵌套），顶底 1.5pt、表头下 1.0pt，
  无竖线，表头跨页重复；allow_split=True 的长表可在行间自然分页不留大面积空白。
- 分节与页码：
  - Section 1（封面）：无页眉页脚页码
  - Section 2（目录）：小写罗马数字 i 起，居中页脚；Word 原生 TOC 域，紧凑排版保证单页
  - Section 3（摘要 + 正文第 1~6 章）：阿拉伯数字 1 起，居中页脚
"""

from __future__ import annotations

import os
import re
import struct
from typing import Sequence

from docx import Document
from docx.enum.section import WD_SECTION
from docx.enum.style import WD_STYLE_TYPE
from docx.enum.table import WD_ALIGN_VERTICAL, WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_TAB_ALIGNMENT, WD_TAB_LEADER
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor

try:
    from PIL import Image
except ImportError:  # pragma: no cover
    Image = None

# ---------------------------------------------------------------- 常量
SONG = "宋体"
HEI = "黑体"
LATIN = "Times New Roman"
MONO = "Consolas"

PAGE_W_CM = 21.0
PAGE_H_CM = 29.7
MARGIN_CM = 2.54
MARGIN_V_CM = 2.00
CONTENT_W_CM = 15.92  # 21.0 - 2 * 2.54
CM_TO_TWIP = 566.9291339  # 1 cm ≈ 566.93 dxa
CONTENT_W_TWIP = int(round(CONTENT_W_CM * CM_TO_TWIP))  # 9026 dxa

BLACK = (0, 0, 0)
DARK_TEXT = (26, 26, 26)
MUTED_GRAY = (85, 85, 85)

STYLE_BODY = "正文"
STYLE_CAPTION = "图表题"
STYLE_TABLE_TEXT = "表格文字"

PROTECT_TOKENS = {
    "AI WEB ": "\ue001",
    "AI Web ": "\ue002",
}


# ---------------------------------------------------------------- 底层工具
def _clean(text: str | None) -> str:
    """规范化多余连续空格与首尾空白，同时保护 AI Web / AI WEB 等专有空格。"""
    if not text:
        return ""
    out = text
    for k, v in PROTECT_TOKENS.items():
        out = out.replace(k, v)
    # 仅收敛意外的连续空白（不粗暴删掉编号/日期/专有词间的单空格）
    out = re.sub(r"[ \t\u00a0]{2,}", " ", out)
    # 避免中文标点前多余空格
    out = re.sub(r"[ \t]+(?=[，。、；：！？）》」】])", "", out)
    out = re.sub(r"(?<=[（《「【])[ \t]+", "", out)
    for k, v in PROTECT_TOKENS.items():
        out = out.replace(v, k)
    return out


def _image_pixel_size(img_path: str) -> tuple[int, int]:
    """读取图片真实像素宽高。"""
    if Image is not None:
        with Image.open(img_path) as im:
            return im.size
    with open(img_path, "rb") as f:
        head = f.read(26)
    return struct.unpack(">II", head[16:24])


def _set_run_font(
    run,
    ea: str = SONG,
    latin: str = LATIN,
    size: float = 12,
    bold: bool = False,
    italic: bool = False,
    color: tuple[int, int, int] = BLACK,
) -> None:
    run.font.name = latin
    run.font.size = Pt(size)
    run.bold = bold
    run.italic = italic
    run.font.color.rgb = RGBColor(*color)
    rPr = run._element.get_or_add_rPr()
    rFonts = rPr.find(qn("w:rFonts"))
    if rFonts is None:
        rFonts = OxmlElement("w:rFonts")
        rPr.append(rFonts)
    rFonts.set(qn("w:ascii"), latin)
    rFonts.set(qn("w:hAnsi"), latin)
    rFonts.set(qn("w:eastAsia"), ea)
    rFonts.set(qn("w:cs"), latin)


def _set_style_font(style, ea: str, latin: str, size: float, bold: bool = False, color=BLACK) -> None:
    style.font.name = latin
    style.font.size = Pt(size)
    style.font.bold = bold
    style.font.color.rgb = RGBColor(*color)
    rPr = style.element.get_or_add_rPr()
    rFonts = rPr.find(qn("w:rFonts"))
    if rFonts is None:
        rFonts = OxmlElement("w:rFonts")
        rPr.append(rFonts)
    rFonts.set(qn("w:ascii"), latin)
    rFonts.set(qn("w:hAnsi"), latin)
    rFonts.set(qn("w:eastAsia"), ea)
    rFonts.set(qn("w:cs"), latin)


def _set_outline_level(style_or_p, level: int) -> None:
    """设置 OOXML 大纲级别（0=Heading 1, 1=Heading 2），确保 Word TOC 正确抓取。"""
    el = style_or_p.element if hasattr(style_or_p, "element") else style_or_p._p
    pPr = el.find(qn("w:pPr"))
    if pPr is None:
        pPr = OxmlElement("w:pPr")
        el.append(pPr)
    old = pPr.find(qn("w:outlineLvl"))
    if old is not None:
        pPr.remove(old)
    ol = OxmlElement("w:outlineLvl")
    ol.set(qn("w:val"), str(level))
    pPr.append(ol)


def _set_cell_shading(cell, hex_fill: str) -> None:
    tcPr = cell._tc.get_or_add_tcPr()
    old = tcPr.find(qn("w:shd"))
    if old is not None:
        tcPr.remove(old)
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto")
    shd.set(qn("w:fill"), hex_fill)
    tcPr.append(shd)


def _set_cell_borders(cell, **edges) -> None:
    """edges: top/bottom/left/right = (sz_eighth_pt, hex_color)"""
    tcPr = cell._tc.get_or_add_tcPr()
    old = tcPr.find(qn("w:tcBorders"))
    if old is not None:
        tcPr.remove(old)
    borders = OxmlElement("w:tcBorders")
    for edge in ("top", "left", "bottom", "right"):
        if edge in edges:
            sz, color = edges[edge]
            el = OxmlElement(f"w:{edge}")
            el.set(qn("w:val"), "single" if sz else "none")
            el.set(qn("w:sz"), str(sz))
            el.set(qn("w:space"), "0")
            el.set(qn("w:color"), color if sz else "auto")
            borders.append(el)
    tcPr.append(borders)


def _set_cell_width_twips(cell, width_twips: int) -> None:
    tcPr = cell._tc.get_or_add_tcPr()
    old = tcPr.find(qn("w:tcW"))
    if old is not None:
        tcPr.remove(old)
    tcW = OxmlElement("w:tcW")
    tcW.set(qn("w:w"), str(width_twips))
    tcW.set(qn("w:type"), "dxa")
    tcPr.append(tcW)


def _set_table_grid(table, col_widths_twips: Sequence[int]) -> None:
    tbl = table._tbl
    old = tbl.find(qn("w:tblGrid"))
    if old is not None:
        tbl.remove(old)
    grid = OxmlElement("w:tblGrid")
    for w in col_widths_twips:
        gc = OxmlElement("w:gridCol")
        gc.set(qn("w:w"), str(w))
        grid.append(gc)
    tblPr = tbl.tblPr
    tblPr.addnext(grid)


def _configure_table_props(
    table,
    total_width_twips: int,
    borders: dict[str, tuple[int, str]],
    margins: tuple[int, int, int, int] = (55, 120, 55, 120),
    align=WD_TABLE_ALIGNMENT.CENTER,
) -> None:
    """设置固定宽度、无外缩进、边框与单元格内边距 (top, left, bottom, right) dxa。"""
    tblPr = table._tbl.tblPr
    for tag in ("w:tblW", "w:tblInd", "w:tblBorders", "w:tblCellMar", "w:tblLayout", "w:tblLook"):
        old = tblPr.find(qn(tag))
        if old is not None:
            tblPr.remove(old)

    tblW = OxmlElement("w:tblW")
    tblW.set(qn("w:w"), str(total_width_twips))
    tblW.set(qn("w:type"), "dxa")
    tblPr.append(tblW)

    tblInd = OxmlElement("w:tblInd")
    tblInd.set(qn("w:w"), "0")
    tblInd.set(qn("w:type"), "dxa")
    tblPr.append(tblInd)

    tblBorders = OxmlElement("w:tblBorders")
    for edge in ("top", "left", "bottom", "right", "insideH", "insideV"):
        sz, color = borders.get(edge, (0, "auto"))
        el = OxmlElement(f"w:{edge}")
        el.set(qn("w:val"), "single" if sz else "none")
        el.set(qn("w:sz"), str(sz))
        el.set(qn("w:space"), "0")
        el.set(qn("w:color"), color if sz else "auto")
        tblBorders.append(el)
    tblPr.append(tblBorders)

    top, left, bottom, right = margins
    tblCellMar = OxmlElement("w:tblCellMar")
    for edge, val in (("top", top), ("left", left), ("bottom", bottom), ("right", right)):
        el = OxmlElement(f"w:{edge}")
        el.set(qn("w:w"), str(val))
        el.set(qn("w:type"), "dxa")
        tblCellMar.append(el)
    tblPr.append(tblCellMar)

    layout = OxmlElement("w:tblLayout")
    layout.set(qn("w:type"), "fixed")
    tblPr.append(layout)

    tblLook = OxmlElement("w:tblLook")
    tblLook.set(qn("w:val"), "0000")
    tblLook.set(qn("w:firstRow"), "0")
    tblLook.set(qn("w:lastRow"), "0")
    tblLook.set(qn("w:firstColumn"), "0")
    tblLook.set(qn("w:lastColumn"), "0")
    tblLook.set(qn("w:noHBand"), "0")
    tblLook.set(qn("w:noVBand"), "0")
    tblPr.append(tblLook)

    table.autofit = False
    table.alignment = align


def _set_row_cant_split(row) -> None:
    trPr = row._tr.get_or_add_trPr()
    if trPr.find(qn("w:cantSplit")) is None:
        cs = OxmlElement("w:cantSplit")
        trPr.append(cs)


def _set_row_header(row) -> None:
    trPr = row._tr.get_or_add_trPr()
    if trPr.find(qn("w:tblHeader")) is None:
        th = OxmlElement("w:tblHeader")
        trPr.append(th)


def _add_spacer(doc: Document, height_pt: float = 4) -> None:
    """在表格/代码块/提示框后插入极小高度空段落以维持均衡呼吸感。"""
    p = doc.add_paragraph()
    pf = p.paragraph_format
    pf.space_before = Pt(0)
    pf.space_after = Pt(0)
    pf.line_spacing = Pt(height_pt)
    pf.first_line_indent = Cm(0)
    r = p.add_run("")
    _set_run_font(r, size=1)


def _shrink_section_break_para(doc: Document) -> None:
    """将 add_section 产生的分节空段落压缩到 1pt，杜绝意外空白页。"""
    if not doc.paragraphs:
        return
    p = doc.paragraphs[-1]
    if p.text.strip():
        return
    pf = p.paragraph_format
    pf.space_before = Pt(0)
    pf.space_after = Pt(0)
    pf.line_spacing = Pt(1)
    pf.first_line_indent = Cm(0)
    r = p.add_run("")
    _set_run_font(r, size=1)


def _configure_section_a4(section) -> None:
    section.page_width = Cm(PAGE_W_CM)
    section.page_height = Cm(PAGE_H_CM)
    section.top_margin = Cm(MARGIN_V_CM)
    section.bottom_margin = Cm(MARGIN_V_CM)
    section.left_margin = Cm(MARGIN_CM)
    section.right_margin = Cm(MARGIN_CM)
    section.header_distance = Cm(1.0)
    section.footer_distance = Cm(1.0)
    section.different_first_page_header_footer = False


def _clear_header_footer(section) -> None:
    section.header.is_linked_to_previous = False
    hp = section.header.paragraphs[0]
    hp.text = ""
    hp.paragraph_format.space_before = Pt(0)
    hp.paragraph_format.space_after = Pt(0)

    section.footer.is_linked_to_previous = False
    fp = section.footer.paragraphs[0]
    fp.text = ""
    fp.paragraph_format.space_before = Pt(0)
    fp.paragraph_format.space_after = Pt(0)


def _set_page_number_footer(section, fmt: str = "decimal", start: int = 1) -> None:
    section.header.is_linked_to_previous = False
    hp = section.header.paragraphs[0]
    hp.text = ""
    hp.paragraph_format.space_before = Pt(0)
    hp.paragraph_format.space_after = Pt(0)

    section.footer.is_linked_to_previous = False
    fp = section.footer.paragraphs[0]
    fp.text = ""
    fp.alignment = WD_ALIGN_PARAGRAPH.CENTER
    fp.paragraph_format.space_before = Pt(0)
    fp.paragraph_format.space_after = Pt(0)
    fp.paragraph_format.first_line_indent = Cm(0)

    # 使用标准三段域：begin / instrText / separate / placeholder / end
    r_begin = fp.add_run()
    _set_run_font(r_begin, ea=SONG, latin=LATIN, size=10.5)
    fld_begin = OxmlElement("w:fldChar")
    fld_begin.set(qn("w:fldCharType"), "begin")
    r_begin._r.append(fld_begin)

    r_instr = fp.add_run()
    _set_run_font(r_instr, ea=SONG, latin=LATIN, size=10.5)
    instr = OxmlElement("w:instrText")
    instr.set(qn("xml:space"), "preserve")
    instr.text = " PAGE "
    r_instr._r.append(instr)

    r_sep = fp.add_run()
    _set_run_font(r_sep, ea=SONG, latin=LATIN, size=10.5)
    fld_sep = OxmlElement("w:fldChar")
    fld_sep.set(qn("w:fldCharType"), "separate")
    r_sep._r.append(fld_sep)

    r_val = fp.add_run("i" if fmt == "lowerRoman" else str(start))
    _set_run_font(r_val, ea=SONG, latin=LATIN, size=10.5)

    r_end = fp.add_run()
    _set_run_font(r_end, ea=SONG, latin=LATIN, size=10.5)
    fld_end = OxmlElement("w:fldChar")
    fld_end.set(qn("w:fldCharType"), "end")
    r_end._r.append(fld_end)

    sectPr = section._sectPr
    old = sectPr.find(qn("w:pgNumType"))
    if old is not None:
        sectPr.remove(old)
    pg_num_type = OxmlElement("w:pgNumType")
    pg_num_type.set(qn("w:fmt"), fmt)
    pg_num_type.set(qn("w:start"), str(start))
    sectPr.append(pg_num_type)


def _enable_update_fields(doc: Document) -> None:
    settings = doc.settings.element
    old = settings.find(qn("w:updateFields"))
    if old is not None:
        settings.remove(old)
    el = OxmlElement("w:updateFields")
    el.set(qn("w:val"), "true")
    settings.append(el)


def _add_paragraph_top_border(p, sz: int = 8, color: str = "000000", space: int = 4) -> None:
    pPr = p._p.get_or_add_pPr()
    old = pPr.find(qn("w:pBdr"))
    if old is not None:
        pPr.remove(old)
    pBdr = OxmlElement("w:pBdr")
    top = OxmlElement("w:top")
    top.set(qn("w:val"), "single")
    top.set(qn("w:sz"), str(sz))
    top.set(qn("w:space"), str(space))
    top.set(qn("w:color"), color)
    pBdr.append(top)
    pPr.append(pBdr)


def _add_paragraph_bottom_border(p, sz: int = 8, color: str = "000000", space: int = 4) -> None:
    pPr = p._p.get_or_add_pPr()
    old = pPr.find(qn("w:pBdr"))
    if old is not None:
        pPr.remove(old)
    pBdr = OxmlElement("w:pBdr")
    bottom = OxmlElement("w:bottom")
    bottom.set(qn("w:val"), "single")
    bottom.set(qn("w:sz"), str(sz))
    bottom.set(qn("w:space"), str(space))
    bottom.set(qn("w:color"), color)
    pBdr.append(bottom)
    pPr.append(pBdr)


def _init_styles(doc: Document) -> None:
    st = doc.styles

    # Normal 基准样式
    normal = st["Normal"]
    _set_style_font(normal, ea=SONG, latin=LATIN, size=12, bold=False, color=BLACK)
    normal.paragraph_format.space_before = Pt(0)
    normal.paragraph_format.space_after = Pt(0)
    normal.paragraph_format.line_spacing = 1.22
    normal.paragraph_format.first_line_indent = Cm(0)
    normal.paragraph_format.widow_control = True

    # 正文
    if STYLE_BODY in st:
        body_style = st[STYLE_BODY]
    else:
        body_style = st.add_style(STYLE_BODY, WD_STYLE_TYPE.PARAGRAPH)
    body_style.base_style = normal
    _set_style_font(body_style, ea=SONG, latin=LATIN, size=12, bold=False, color=BLACK)
    body_style.paragraph_format.line_spacing = 1.22
    body_style.paragraph_format.space_before = Pt(0)
    body_style.paragraph_format.space_after = Pt(0)
    body_style.paragraph_format.first_line_indent = Cm(0.74)
    body_style.paragraph_format.alignment = WD_ALIGN_PARAGRAPH.JUSTIFY
    body_style.paragraph_format.widow_control = True

    # Heading 1
    h1 = st["Heading 1"]
    _set_style_font(h1, ea=HEI, latin=LATIN, size=16, bold=True, color=BLACK)
    h1.paragraph_format.space_before = Pt(14)
    h1.paragraph_format.space_after = Pt(8)
    h1.paragraph_format.line_spacing = 1.35
    h1.paragraph_format.first_line_indent = Cm(0)
    h1.paragraph_format.alignment = WD_ALIGN_PARAGRAPH.LEFT
    h1.paragraph_format.keep_with_next = True
    h1.paragraph_format.keep_together = True
    _set_outline_level(h1, 0)

    # Heading 2
    h2 = st["Heading 2"]
    _set_style_font(h2, ea=HEI, latin=LATIN, size=14, bold=True, color=BLACK)
    h2.paragraph_format.space_before = Pt(9)
    h2.paragraph_format.space_after = Pt(4)
    h2.paragraph_format.line_spacing = 1.35
    h2.paragraph_format.first_line_indent = Cm(0)
    h2.paragraph_format.alignment = WD_ALIGN_PARAGRAPH.LEFT
    h2.paragraph_format.keep_with_next = True
    h2.paragraph_format.keep_together = True
    _set_outline_level(h2, 1)

    # 图表题
    if STYLE_CAPTION in st:
        cap_style = st[STYLE_CAPTION]
    else:
        cap_style = st.add_style(STYLE_CAPTION, WD_STYLE_TYPE.PARAGRAPH)
    cap_style.base_style = normal
    _set_style_font(cap_style, ea=SONG, latin=LATIN, size=10.5, bold=True, color=BLACK)
    cap_style.paragraph_format.line_spacing = 1.25
    cap_style.paragraph_format.first_line_indent = Cm(0)
    cap_style.paragraph_format.alignment = WD_ALIGN_PARAGRAPH.CENTER

    # 表格文字
    if STYLE_TABLE_TEXT in st:
        tbl_style = st[STYLE_TABLE_TEXT]
    else:
        tbl_style = st.add_style(STYLE_TABLE_TEXT, WD_STYLE_TYPE.PARAGRAPH)
    tbl_style.base_style = normal
    _set_style_font(tbl_style, ea=SONG, latin=LATIN, size=10.5, bold=False, color=BLACK)
    tbl_style.paragraph_format.line_spacing = 1.2
    tbl_style.paragraph_format.space_before = Pt(0)
    tbl_style.paragraph_format.space_after = Pt(0)
    tbl_style.paragraph_format.first_line_indent = Cm(0)

    # TOC 1 / TOC 2 —— 紧凑排版 + 圆点引导符 + 15.92cm 右对齐制表位，保证单页目录
    for name, style_id, indent_cm, is_bold in (
        ("toc 1", "TOC1", 0.0, True),
        ("toc 2", "TOC2", 0.74, False),
    ):
        try:
            toc_s = st[name]
        except KeyError:
            toc_s = st.add_style(name, WD_STYLE_TYPE.PARAGRAPH)
        toc_s.element.set(qn("w:styleId"), style_id)
        toc_s.base_style = normal
        _set_style_font(toc_s, ea=SONG, latin=LATIN, size=10.5, bold=is_bold, color=BLACK)
        pf = toc_s.paragraph_format
        pf.left_indent = Cm(indent_cm)
        pf.right_indent = Cm(0)
        pf.first_line_indent = Cm(0)
        pf.space_before = Pt(2.0 if is_bold else 1.5)
        pf.space_after = Pt(1.5)
        pf.line_spacing = 1.15
        pf.alignment = WD_ALIGN_PARAGRAPH.LEFT
        pf.tab_stops.clear_all()
        pf.tab_stops.add_tab_stop(
            Cm(CONTENT_W_CM), WD_TAB_ALIGNMENT.RIGHT, WD_TAB_LEADER.DOTS
        )

    # 超链接样式：保持目录超链接为黑色、无下划线，美观庄重
    try:
        hl = st["Hyperlink"]
    except KeyError:
        hl = st.add_style("Hyperlink", WD_STYLE_TYPE.CHARACTER)
    hl.font.color.rgb = RGBColor(*BLACK)
    hl.font.underline = False


# ---------------------------------------------------------------- 对外 API
def create_document() -> Document:
    """创建并初始化符合排版规范的 A4 Word 文档对象。"""
    doc = Document()
    doc.settings.odd_and_even_pages_header_footer = False
    _enable_update_fields(doc)
    _init_styles(doc)

    sec1 = doc.sections[0]
    _configure_section_a4(sec1)
    _clear_header_footer(sec1)
    return doc


def add_cover(
    doc: Document,
    competition: str,
    track: str,
    title: str,
    subtitle: str,
    slogans: list[str],
    date_str: str,
) -> None:
    """绘制居中学术/产品风格封面（Section 1），末尾插入分节符进入目录页（Section 2）。"""
    # 顶部赛事与赛道标识
    p_comp = doc.add_paragraph()
    p_comp.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p_comp.paragraph_format.space_before = Pt(42)
    p_comp.paragraph_format.space_after = Pt(8)
    p_comp.paragraph_format.line_spacing = 1.3
    p_comp.paragraph_format.first_line_indent = Cm(0)
    r = p_comp.add_run(_clean(competition))
    _set_run_font(r, ea=HEI, latin=LATIN, size=14, bold=True, color=BLACK)

    p_track = doc.add_paragraph()
    p_track.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p_track.paragraph_format.space_before = Pt(0)
    p_track.paragraph_format.space_after = Pt(18)
    p_track.paragraph_format.line_spacing = 1.3
    p_track.paragraph_format.first_line_indent = Cm(0)
    _add_paragraph_bottom_border(p_track, sz=12, color="222222", space=12)
    r = p_track.add_run(_clean(track))
    _set_run_font(r, ea=HEI, latin=LATIN, size=13, bold=False, color=MUTED_GRAY)

    # 主标题
    p_title = doc.add_paragraph()
    p_title.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p_title.paragraph_format.space_before = Pt(88)
    p_title.paragraph_format.space_after = Pt(18)
    p_title.paragraph_format.line_spacing = 1.2
    p_title.paragraph_format.first_line_indent = Cm(0)
    r = p_title.add_run(_clean(title))
    _set_run_font(r, ea=HEI, latin=LATIN, size=42, bold=True, color=BLACK)

    # 副标题
    p_sub = doc.add_paragraph()
    p_sub.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p_sub.paragraph_format.space_before = Pt(0)
    p_sub.paragraph_format.space_after = Pt(28)
    p_sub.paragraph_format.line_spacing = 1.4
    p_sub.paragraph_format.first_line_indent = Cm(0)
    r = p_sub.add_run(_clean(subtitle))
    _set_run_font(r, ea=HEI, latin=LATIN, size=18, bold=False, color=DARK_TEXT)

    # 居中的短细分隔线
    p_div = doc.add_paragraph()
    p_div.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p_div.paragraph_format.space_before = Pt(0)
    p_div.paragraph_format.space_after = Pt(64)
    p_div.paragraph_format.line_spacing = Pt(6)
    p_div.paragraph_format.left_indent = Cm(4.8)
    p_div.paragraph_format.right_indent = Cm(4.8)
    p_div.paragraph_format.first_line_indent = Cm(0)
    _add_paragraph_bottom_border(p_div, sz=8, color="555555", space=1)

    # 核心口号
    for idx, line in enumerate(slogans):
        ps = doc.add_paragraph()
        ps.alignment = WD_ALIGN_PARAGRAPH.CENTER
        ps.paragraph_format.space_before = Pt(0)
        ps.paragraph_format.space_after = Pt(10 if idx < len(slogans) - 1 else 0)
        ps.paragraph_format.line_spacing = 1.6
        ps.paragraph_format.first_line_indent = Cm(0)
        rs = ps.add_run(_clean(line))
        _set_run_font(rs, ea=SONG, latin=LATIN, size=12, bold=False, color=DARK_TEXT)

    # 底部日期
    p_date = doc.add_paragraph()
    p_date.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p_date.paragraph_format.space_before = Pt(160)
    p_date.paragraph_format.space_after = Pt(0)
    p_date.paragraph_format.line_spacing = 1.4
    p_date.paragraph_format.first_line_indent = Cm(0)
    _add_paragraph_top_border(p_date, sz=6, color="999999", space=10)
    rd = p_date.add_run(_clean(date_str))
    _set_run_font(rd, ea=SONG, latin=LATIN, size=13, bold=False, color=DARK_TEXT)

    # 分节进入 Section 2（目录页，小写罗马数字 i 起）
    sec2 = doc.add_section(WD_SECTION.NEW_PAGE)
    _shrink_section_break_para(doc)
    _configure_section_a4(sec2)
    _set_page_number_footer(sec2, fmt="lowerRoman", start=1)


def add_toc_page(doc: Document) -> None:
    """插入目录标题（非 Heading 1）与 Word 原生 TOC 域，末尾分节进入 Section 3（阿拉伯数字 1 起）。"""
    p_head = doc.add_paragraph()
    p_head.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p_head.paragraph_format.space_before = Pt(0)
    p_head.paragraph_format.space_after = Pt(14)
    p_head.paragraph_format.line_spacing = 1.35
    p_head.paragraph_format.first_line_indent = Cm(0)
    p_head.paragraph_format.keep_with_next = True
    rh = p_head.add_run("目  录")
    _set_run_font(rh, ea=HEI, latin=LATIN, size=16, bold=True, color=BLACK)

    toc_p = doc.add_paragraph()
    toc_p.paragraph_format.space_before = Pt(0)
    toc_p.paragraph_format.space_after = Pt(0)
    toc_p.paragraph_format.line_spacing = 1.15
    toc_p.paragraph_format.first_line_indent = Cm(0)

    r_begin = toc_p.add_run()
    _set_run_font(r_begin, ea=SONG, latin=LATIN, size=10.5)
    fld_begin = OxmlElement("w:fldChar")
    fld_begin.set(qn("w:fldCharType"), "begin")
    r_begin._r.append(fld_begin)

    r_instr = toc_p.add_run()
    _set_run_font(r_instr, ea=SONG, latin=LATIN, size=10.5)
    instr = OxmlElement("w:instrText")
    instr.set(qn("xml:space"), "preserve")
    instr.text = ' TOC \\o "1-2" \\h \\z \\u '
    r_instr._r.append(instr)

    r_sep = toc_p.add_run()
    _set_run_font(r_sep, ea=SONG, latin=LATIN, size=10.5)
    fld_sep = OxmlElement("w:fldChar")
    fld_sep.set(qn("w:fldCharType"), "separate")
    r_sep._r.append(fld_sep)

    r_ph = toc_p.add_run("请在 Word 中更新目录域（构建脚本将自动刷新）")
    _set_run_font(r_ph, ea=SONG, latin=LATIN, size=10.5, color=MUTED_GRAY)

    r_end = toc_p.add_run()
    _set_run_font(r_end, ea=SONG, latin=LATIN, size=10.5)
    fld_end = OxmlElement("w:fldChar")
    fld_end.set(qn("w:fldCharType"), "end")
    r_end._r.append(fld_end)

    # 分节进入 Section 3（摘要 + 正文，阿拉伯数字 1 起）
    sec3 = doc.add_section(WD_SECTION.NEW_PAGE)
    _shrink_section_break_para(doc)
    _configure_section_a4(sec3)
    _set_page_number_footer(sec3, fmt="decimal", start=1)


def add_abstract(doc: Document, paragraphs: list[str], keywords: list[str]) -> None:
    """插入摘要（Heading 1 文本严格为“摘要”，居中对齐）+ 正文段落 + 关键词行。"""
    p = doc.add_paragraph(style="Heading 1")
    pf = p.paragraph_format
    pf.space_before = Pt(0)
    pf.space_after = Pt(12)
    pf.line_spacing = 1.35
    pf.first_line_indent = Cm(0)
    pf.keep_with_next = True
    pf.keep_together = True
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    _set_outline_level(p, 0)
    r = p.add_run("摘要")
    _set_run_font(r, ea=HEI, latin=LATIN, size=16, bold=True, color=BLACK)

    for text in paragraphs:
        add_body(doc, text)

    kw_text = "；".join(_clean(k) for k in keywords if k and k.strip())
    add_body(doc, kw_text, bold_prefix="关键词：", space_before=8, space_after=0)


def add_h1(doc: Document, text: str, page_break: bool = False):
    """添加一级标题（黑体 16pt 加粗，左对齐）。"""
    p = doc.add_paragraph(style="Heading 1")
    pf = p.paragraph_format
    pf.page_break_before = bool(page_break)
    pf.space_before = Pt(0 if page_break else 14)
    pf.space_after = Pt(8)
    pf.line_spacing = 1.35
    pf.first_line_indent = Cm(0)
    pf.keep_with_next = True
    pf.keep_together = True
    p.alignment = WD_ALIGN_PARAGRAPH.LEFT
    _set_outline_level(p, 0)
    r = p.add_run(_clean(text))
    _set_run_font(r, ea=HEI, latin=LATIN, size=16, bold=True, color=BLACK)
    return p


def add_h2(doc: Document, text: str):
    """添加二级标题（黑体 14pt 加粗，左对齐）。"""
    p = doc.add_paragraph(style="Heading 2")
    pf = p.paragraph_format
    pf.space_before = Pt(9)
    pf.space_after = Pt(4)
    pf.line_spacing = 1.35
    pf.first_line_indent = Cm(0)
    pf.keep_with_next = True
    pf.keep_together = True
    p.alignment = WD_ALIGN_PARAGRAPH.LEFT
    _set_outline_level(p, 1)
    r = p.add_run(_clean(text))
    _set_run_font(r, ea=HEI, latin=LATIN, size=14, bold=True, color=BLACK)
    return p


def add_body(
    doc: Document,
    text: str,
    bold_prefix: str | None = None,
    space_before: float = 0,
    space_after: float = 0,
):
    """添加正文段落（宋体/Times New Roman 12pt，1.5 倍行距，两端对齐，首行缩进 0.74cm）。"""
    p = doc.add_paragraph(style=STYLE_BODY)
    pf = p.paragraph_format
    pf.space_before = Pt(space_before)
    pf.space_after = Pt(space_after)
    pf.line_spacing = 1.22
    pf.first_line_indent = Cm(0.74)
    pf.widow_control = True
    p.alignment = WD_ALIGN_PARAGRAPH.JUSTIFY
    if bold_prefix:
        rp = p.add_run(_clean(bold_prefix))
        _set_run_font(rp, ea=SONG, latin=LATIN, size=12, bold=True, color=BLACK)
    if text:
        rt = p.add_run(_clean(text))
        _set_run_font(rt, ea=SONG, latin=LATIN, size=12, bold=False, color=BLACK)
    return p


def add_table(
    doc: Document,
    caption_text: str,
    headers: list[str],
    rows: list[list[str]],
    col_ratios: list[float],
    allow_split: bool = False,
) -> None:
    """
    插入原生 Word 学术三线表（无外层单格 cantSplit 嵌套）。
    - allow_split=False（短表）：整表尽量保持同页。
    - allow_split=True（长表）：允许按行自然分页并自动重复表头，消除大面积空白。
    """
    if not headers:
        raise ValueError("headers 不能为空")
    if len(col_ratios) != len(headers):
        raise ValueError("col_ratios 长度必须与 headers 一致")

    # 表题（居中、加粗、与表头同行）
    cap_p = doc.add_paragraph(style=STYLE_CAPTION)
    cpf = cap_p.paragraph_format
    cpf.space_before = Pt(8)
    cpf.space_after = Pt(3)
    cpf.line_spacing = 1.25
    cpf.first_line_indent = Cm(0)
    cpf.keep_with_next = True
    cpf.keep_together = True
    cap_p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    rc = cap_p.add_run(_clean(caption_text))
    _set_run_font(rc, ea=SONG, latin=LATIN, size=10.5, bold=True, color=BLACK)

    # 精确分配列宽（总和严格等于 CONTENT_W_TWIP = 9026 dxa）
    total_ratio = sum(col_ratios)
    col_widths_twips = [int(round(CONTENT_W_TWIP * r / total_ratio)) for r in col_ratios]
    col_widths_twips[-1] += CONTENT_W_TWIP - sum(col_widths_twips)

    table = doc.add_table(rows=1 + len(rows), cols=len(headers))
    _configure_table_props(
        table,
        total_width_twips=CONTENT_W_TWIP,
        borders={
            "top": (12, "000000"),     # 1.5pt
            "bottom": (12, "000000"),  # 1.5pt
            "left": (0, "auto"),
            "right": (0, "auto"),
            "insideH": (0, "auto"),
            "insideV": (0, "auto"),
        },
        margins=(36, 110, 36, 110),
        align=WD_TABLE_ALIGNMENT.CENTER,
    )
    _set_table_grid(table, col_widths_twips)

    # 表头行
    hdr_row = table.rows[0]
    _set_row_header(hdr_row)
    _set_row_cant_split(hdr_row)
    for idx, (text, w_twip) in enumerate(zip(headers, col_widths_twips)):
        cell = hdr_row.cells[idx]
        _set_cell_width_twips(cell, w_twip)
        cell.vertical_alignment = WD_ALIGN_VERTICAL.CENTER
        _set_cell_shading(cell, "F5F5F5")
        _set_cell_borders(cell, top=(12, "000000"), bottom=(8, "000000"), left=(0, "auto"), right=(0, "auto"))
        p = cell.paragraphs[0]
        p.style = doc.styles[STYLE_TABLE_TEXT]
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        p.paragraph_format.space_before = Pt(0)
        p.paragraph_format.space_after = Pt(0)
        p.paragraph_format.line_spacing = 1.12
        p.paragraph_format.first_line_indent = Cm(0)
        p.paragraph_format.keep_with_next = True
        r = p.add_run(_clean(str(text)))
        _set_run_font(r, ea=SONG, latin=LATIN, size=10.5, bold=True, color=BLACK)

    # 数据行
    last_row_idx = len(rows) - 1
    for r_idx, row_data in enumerate(rows):
        row = table.rows[r_idx + 1]
        _set_row_cant_split(row)
        is_last = r_idx == last_row_idx
        keep_row_with_next = (not allow_split) and (not is_last)
        for c_idx, (text, w_twip) in enumerate(zip(row_data, col_widths_twips)):
            cell = row.cells[c_idx]
            _set_cell_width_twips(cell, w_twip)
            cell.vertical_alignment = WD_ALIGN_VERTICAL.CENTER
            edge_borders: dict[str, tuple[int, str]] = {"left": (0, "auto"), "right": (0, "auto")}
            if is_last:
                edge_borders["bottom"] = (12, "000000")
            _set_cell_borders(cell, **edge_borders)

            p = cell.paragraphs[0]
            p.style = doc.styles[STYLE_TABLE_TEXT]
            p.alignment = WD_ALIGN_PARAGRAPH.LEFT
            p.paragraph_format.space_before = Pt(0)
            p.paragraph_format.space_after = Pt(0)
            p.paragraph_format.line_spacing = 1.12
            p.paragraph_format.first_line_indent = Cm(0)
            p.paragraph_format.keep_with_next = keep_row_with_next
            r = p.add_run(_clean(str(text)))
            _set_run_font(r, ea=SONG, latin=LATIN, size=10.5, bold=False, color=BLACK)

    _add_spacer(doc, height_pt=8)


def add_code_block(doc: Document, lines: list[str]) -> None:
    """插入等宽灰底细框代码块（cantSplit）。"""
    table = doc.add_table(rows=1, cols=1)
    _configure_table_props(
        table,
        total_width_twips=CONTENT_W_TWIP,
        borders={
            "top": (4, "CCCCCC"),
            "bottom": (4, "CCCCCC"),
            "left": (4, "CCCCCC"),
            "right": (4, "CCCCCC"),
            "insideH": (0, "auto"),
            "insideV": (0, "auto"),
        },
        margins=(90, 160, 90, 160),
        align=WD_TABLE_ALIGNMENT.CENTER,
    )
    _set_table_grid(table, [CONTENT_W_TWIP])
    row = table.rows[0]
    _set_row_cant_split(row)
    cell = row.cells[0]
    _set_cell_width_twips(cell, CONTENT_W_TWIP)
    _set_cell_shading(cell, "F5F6F7")
    _set_cell_borders(
        cell,
        top=(4, "CCCCCC"),
        bottom=(4, "CCCCCC"),
        left=(4, "CCCCCC"),
        right=(4, "CCCCCC"),
    )

    content_lines = lines if lines else [""]
    for i, line in enumerate(content_lines):
        p = cell.paragraphs[0] if i == 0 else cell.add_paragraph()
        p.style = doc.styles[STYLE_TABLE_TEXT]
        p.alignment = WD_ALIGN_PARAGRAPH.LEFT
        p.paragraph_format.space_before = Pt(0)
        p.paragraph_format.space_after = Pt(0)
        p.paragraph_format.line_spacing = 1.12
        p.paragraph_format.first_line_indent = Cm(0)
        # 代码行不做空白压缩，保持缩进原样
        r = p.add_run(line if line != "" else " ")
        _set_run_font(r, ea=SONG, latin=MONO, size=9.5, bold=False, color=DARK_TEXT)

    _add_spacer(doc, height_pt=8)


def add_note_box(doc: Document, label: str, text: str) -> None:
    """插入浅灰底左侧深灰强调条提示框（cantSplit）。"""
    table = doc.add_table(rows=1, cols=1)
    _configure_table_props(
        table,
        total_width_twips=CONTENT_W_TWIP,
        borders={
            "top": (4, "CCCCCC"),
            "bottom": (4, "CCCCCC"),
            "left": (18, "333333"),
            "right": (4, "CCCCCC"),
            "insideH": (0, "auto"),
            "insideV": (0, "auto"),
        },
        margins=(85, 160, 85, 160),
        align=WD_TABLE_ALIGNMENT.CENTER,
    )
    _set_table_grid(table, [CONTENT_W_TWIP])
    row = table.rows[0]
    _set_row_cant_split(row)
    cell = row.cells[0]
    _set_cell_width_twips(cell, CONTENT_W_TWIP)
    _set_cell_shading(cell, "F7F7F7")
    _set_cell_borders(
        cell,
        top=(4, "CCCCCC"),
        bottom=(4, "CCCCCC"),
        left=(18, "333333"),
        right=(4, "CCCCCC"),
    )

    p = cell.paragraphs[0]
    p.style = doc.styles[STYLE_TABLE_TEXT]
    p.alignment = WD_ALIGN_PARAGRAPH.JUSTIFY
    p.paragraph_format.space_before = Pt(0)
    p.paragraph_format.space_after = Pt(0)
    p.paragraph_format.line_spacing = 1.35
    p.paragraph_format.first_line_indent = Cm(0)
    if label:
        rl = p.add_run(_clean(label))
        _set_run_font(rl, ea=SONG, latin=LATIN, size=10.5, bold=True, color=BLACK)
    rt = p.add_run(_clean(text))
    _set_run_font(rt, ea=SONG, latin=LATIN, size=10.5, bold=False, color=DARK_TEXT)

    _add_spacer(doc, height_pt=8)


def add_figure(
    doc: Document,
    img_path: str,
    caption_text: str,
    max_width_cm: float = 14.8,
    max_height_cm: float = 11.2,
) -> None:
    """等比缩放插图至 max_width_cm × max_height_cm 内并居中排布，与下方图题同行。"""
    if not os.path.isfile(img_path):
        raise FileNotFoundError(f"找不到图片文件：{img_path}")
    px_w, px_h = _image_pixel_size(img_path)
    if px_w <= 0 or px_h <= 0:
        raise ValueError(f"无效图片尺寸：{img_path} ({px_w}x{px_h})")

    scale = min(max_width_cm / px_w, max_height_cm / px_h)
    width_cm = px_w * scale

    p_img = doc.add_paragraph()
    p_img.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p_img.paragraph_format.space_before = Pt(8)
    p_img.paragraph_format.space_after = Pt(2)
    p_img.paragraph_format.line_spacing = 1.0
    p_img.paragraph_format.first_line_indent = Cm(0)
    p_img.paragraph_format.keep_with_next = True
    p_img.paragraph_format.keep_together = True
    p_img.add_run().add_picture(img_path, width=Cm(width_cm))

    p_cap = doc.add_paragraph(style=STYLE_CAPTION)
    p_cap.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p_cap.paragraph_format.space_before = Pt(4)
    p_cap.paragraph_format.space_after = Pt(8)
    p_cap.paragraph_format.line_spacing = 1.25
    p_cap.paragraph_format.first_line_indent = Cm(0)
    rc = p_cap.add_run(_clean(caption_text))
    _set_run_font(rc, ea=SONG, latin=LATIN, size=10.5, bold=True, color=BLACK)
