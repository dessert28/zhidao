#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
《智诊通》技术文档正文生成器。

运行：python build/tech-doc.py
输出：docs/智诊通-技术文档.docx
"""

import sys
import os

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from docx import Document
from docx.shared import Pt, Cm, RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.section import WD_SECTION
from docx.oxml.ns import qn
from docx.oxml import OxmlElement

from importlib import import_module
lib = import_module("tech-doc-lib")

(
    BRAND, DARK, GRAY, MUTED, CN_FONT, MONO_FONT,
    set_run_font, add_par, add_heading, add_bullet, add_code_block,
    add_table, add_callout, page_break, add_spacer,
    add_page_number_footer, shade, set_cell_margins,
    add_figure, add_figure_pair,
) = (
    lib.BRAND, lib.DARK, lib.GRAY, lib.MUTED, lib.CN_FONT, lib.MONO_FONT,
    lib.set_run_font, lib.add_par, lib.add_heading, lib.add_bullet, lib.add_code_block,
    lib.add_table, lib.add_callout, lib.page_break, lib.add_spacer,
    lib.add_page_number_footer, lib.shade, lib.set_cell_margins,
    lib.add_figure, lib.add_figure_pair,
)

def add_point_table(doc, rows, widths=None, size=7.9):
    """创新点对照表：无表头。

    这三行本身自带「常见做法 / 本项目做法 / 技术价值」标签，再加一行
    「内容」表头等于重复一次信息，还多占一行版面。
    """
    tbl = add_table(doc, ["", ""], rows, widths=widths or [2.6, 12.8], size=size)
    tbl._tbl.remove(tbl.rows[0]._tr)
    # 整张 3 行创新点卡禁止跨页拆分，避免标题/第 1 行孤立在页底
    for row in tbl.rows[:-1]:
        for cell in row.cells:
            for p in cell.paragraphs:
                p.paragraph_format.keep_with_next = True
    return tbl

HERE = os.path.dirname(os.path.abspath(__file__))
# 输出到 docs/（本脚本所在目录的上一级），与最终交付物放在一起
OUT = os.path.join(os.path.dirname(HERE), "智诊通-技术文档.docx")
SCREENS_DIR = os.path.join(os.path.dirname(HERE), "assets", "screens-20261224")


# ============================================================
# 文档初始化
# ============================================================

doc = Document()

# 页面：A4，上下 2.2cm，左右 2.4cm
for section in doc.sections:
    section.page_height = Cm(29.7)
    section.page_width = Cm(21.0)
    section.top_margin = Cm(1.20)
    section.bottom_margin = Cm(1.20)
    section.header_distance = Cm(0.80)
    section.footer_distance = Cm(0.65)
    section.left_margin = Cm(1.8)
    section.right_margin = Cm(1.8)

# 默认样式
style = doc.styles["Normal"]
style.font.name = CN_FONT
style.font.size = Pt(10.2)
style.element.rPr.rFonts.set(qn("w:eastAsia"), CN_FONT)


# ============================================================
# 封面
# ============================================================

add_spacer(doc, 60)

p = doc.add_paragraph()
p.alignment = WD_ALIGN_PARAGRAPH.CENTER
run = p.add_run("智 诊 通")
set_run_font(run, CN_FONT, 34, True, BRAND)

p = doc.add_paragraph()
p.alignment = WD_ALIGN_PARAGRAPH.CENTER
p.paragraph_format.space_before = Pt(6)
run = p.add_run("患者端跨院健康档案 AI 助手 · 技术文档")
set_run_font(run, CN_FONT, 15, False, DARK)

add_spacer(doc, 10)

p = doc.add_paragraph()
p.alignment = WD_ALIGN_PARAGRAPH.CENTER
run = p.add_run("把散落在各家医院的病历，收回到你自己手里。")
set_run_font(run, CN_FONT, 11, False, GRAY)

p = doc.add_paragraph()
p.alignment = WD_ALIGN_PARAGRAPH.CENTER
run = p.add_run("去之前 — 在院内 — 回家后 · 跨院健康档案与 AI 导诊")
set_run_font(run, CN_FONT, 11, False, GRAY)

add_spacer(doc, 46)

# 信息表
tbl = doc.add_table(rows=5, cols=2)
tbl.alignment = 1
info = [
    ("参赛赛道", "AI WEB 网页开发挑战赛（赛道 ID 10037）"),
    ("作品类型", "Web 应用 · 团队赛 · 官方医院系统之外的患者侧档案层"),
    ("技术栈", "React 18 + TypeScript strict + Vite 6 / Tailwind + SW 离线 / "
              "Node BFF (Hono) + MCP stdio 服务端与客户端 / Spring Boot 3.2 + MyBatis-Plus / H2"),
    ("验证规模", "1210 用例（前端 71 文件 1060 通过 / 5 跳过，共 1065；后端 18 类 145）· TS/ESLint 0 错误 0 警告"),
    ("文档版本", "v2.5（国赛版 · 2026-12-25 交付版）"),
]
for i, (k, v) in enumerate(info):
    c0, c1 = tbl.rows[i].cells
    c0.text = ""
    c1.text = ""
    for cell, txt, bold, color, size in ((c0, k, True, GRAY, 9.5), (c1, v, False, DARK, 9.5)):
        p = cell.paragraphs[0]
        p.paragraph_format.space_before = Pt(2)
        p.paragraph_format.space_after = Pt(2)
        run = p.add_run(txt)
        set_run_font(run, CN_FONT, size, bold, color)
    c0.width = Cm(3.2)
    c1.width = Cm(12.2)

page_break(doc)


# ============================================================
# 目录（手动编排，避免 Word 域需要更新）
# ============================================================

add_heading(doc, "目　录", 1)
add_spacer(doc, 4)

# 章节顺序与摘要。页码不手写 —— 由 toc-pages.json 提供，该文件由
# sync-toc.py 读取生成后的 PDF 实际页码回写，避免正文增删后目录与真实页错位。
SOC = [
    ("一", "项目概述", "项目定位、问题定义、与同类产品的差异"),
    ("二", "需求分析", "用户画像、场景拆解、功能边界与合规约束"),
    ("三", "系统架构设计", "四层架构、数据流、Agent 编排、MCP 客户端/服务端、信息架构与设计体系"),
    ("四", "AI 技术方案", "五智能体、45 条 RAG、护栏、报告循证解读与端侧脱敏/离线兜底"),
    ("五", "核心功能实现", "分诊、跨院时间轴、健康管家、HIS 队列同步、报告解读、家庭与随访"),
    ("六", "测试与部署", "测试体系、实测记录、部署与运行"),
    ("七", "总结与展望", "已完成能力、后续演进"),
    ("附录 A", "AI 技术说明", "选型理由、集成方式、优化策略"),
    ("附录 B", "创新点说明", "技术创新点与应用创新点"),
]

_page_file = os.path.join(HERE, "toc-pages.json")
if os.path.exists(_page_file):
    import json as _json
    with open(_page_file, encoding="utf-8") as f:
        _pages = _json.load(f)
else:
    _pages = {}

toc = [(num, title, desc, str(_pages.get(num, "—"))) for num, title, desc in SOC]
from docx.enum.text import WD_TAB_ALIGNMENT, WD_TAB_LEADER

for num, title, desc, page in toc:
    p = doc.add_paragraph()
    p.paragraph_format.space_before = Pt(5)
    p.paragraph_format.space_after = Pt(1)
    # 右对齐 tab + 点线引导，页码落在右边距处
    p.paragraph_format.tab_stops.add_tab_stop(
        Cm(15.9), WD_TAB_ALIGNMENT.RIGHT, WD_TAB_LEADER.DOTS
    )
    run = p.add_run(f"{num}　{title}")
    set_run_font(run, CN_FONT, 11, True, DARK)
    run2 = p.add_run(f"\t{page}")
    set_run_font(run2, CN_FONT, 10.5, False, GRAY)

    p2 = doc.add_paragraph()
    p2.paragraph_format.left_indent = Cm(0.9)
    p2.paragraph_format.space_before = Pt(0)
    p2.paragraph_format.space_after = Pt(3)
    run = p2.add_run(desc)
    set_run_font(run, CN_FONT, 9, False, MUTED)

page_break(doc)


# ============================================================
# 一、项目概述
# ============================================================

add_heading(doc, "一、项目概述", 1)

add_heading(doc, "1.1 我们要解决的问题", 2)

add_par(
    doc,
    "挂号难只是表象。真正消耗患者的是**信息的断裂**：一家医院的系统只认自家的数据，"
    "患者换一家医院，既往的化验、检查、用药就全部归零。于是同一个血糖值被反复检测，"
    "同一份检查被重复开具，同一个用药冲突无人发现。",
    indent=0.74,
)

add_callout(
    doc,
    "核心命题",
    "让医疗数据跟着患者走，而不是跟着医院走。"
    "我们不接入任何医院的数据库，数据由患者自愿上传、由患者决定哪些资料进入跨院视图；"
    "**文本病历原文默认留在本机**浏览器 IndexedDB，拍照与语音识别是例外，操作前会明确告知并先脱敏；"
    "进入服务端的是脱敏文本，端到端加密列入后续演进。"
    "因此**不依赖任何一家医院的系统改造或数据接口授权**，患者自愿上传即可形成个人跨院副本。我们做的是官方系统之外的患者侧档案层，与医院互补而不替代。",
)

add_heading(doc, "1.2 产品定位", 2)

add_par(
    doc,
    "智诊通是一个面向患者端的**跨院健康档案 AI 助手**，定位于官方医院系统之外的**患者侧档案层**——"
    "与医院系统互补而不替代：医院负责诊疗与院内流程，系统帮患者把散落在各家医院的病历、用药与复查理清，"
    "把一次完整的就医过程拆成三段，并对每一段给出可执行的动作：",
    indent=0.74,
)

add_table(
    doc,
    ["阶段", "患者的真实困扰", "智诊通提供的能力"],
    [
        ["**去之前**", "我该挂哪个科？要准备什么？",
         "AI 预问诊采集症状 → 推荐科室并给出理由 → 生成就诊准备清单（是否空腹、带哪些旧资料）"],
        ["**在院内**", "少跑腿、少排队、别找错地方",
         "号源查询与预约、分步院内路线、排队时长估算、下一步该去哪的实时提示"],
        ["**回家后**", "别忘了复查、看懂报告、药怎么吃",
         "自动抽取复查时间点并提醒、指标趋势与逐项解读、用药剂量与服用时间、定期检查提醒"],
        ["**每天**", "今天到底要做什么",
         "首页直接回答「今天」：下一次预约、要吃的药、到期的复查；服药可逐档打勾"],
    ],
    widths=[2.0, 4.8, 8.6],
)

add_par(
    doc,
    "加「每天」这一行是本次改版的关键判断。前三段都是以「一次就诊」为单位的事件，"
    "而慢性病患者一年就诊几次、吃药却每天两三次 —— **使用频率差了两个数量级**。"
    "把高频需求放在低频入口后面，等于让患者每天先做一次导航才能吃到药。"
    "因此首页不再以「问诊输入框」为主体，而是以「今天」为主体（见 5.8）。",
    indent=0.74,
    space_before=6,
)

add_heading(doc, "1.3 与同类产品的差异", 2)

add_par(
    doc,
    "目前市面上较成熟的就医 AI 助手（如浙江「安诊儿」、广州「穗小伊」）均为"
    "**省域或市域统一平台**。它们的能力建立在区域健康数据互通之上，"
    "形态是「一个城市的患者用同一套系统」。这类产品解决的是"
    "「在体系内就医更顺畅」，而跨体系的数据归集需要机构侧推动，单人无法完成。",
    indent=0.74,
)

add_table(
    doc,
    ["差异化能力", "区域级平台为何难以提供", "本项目的做法"],
    [
        ["**跨院统一时间轴**", "跨院涉及数据确权与机构协作，需逐家谈判",
         "数据由患者自愿上传，我们不接入医院数据库，也不依赖院方改造"],
        ["**跨院重复检查提示**", "机构看不见别家的数据，无从比对",
         "上传后在端侧按规则表归一（别名映射 → `模态:部位` 标准 key），跨院比对同一项目与间隔；只提示不判断"],
        ["**跨院用药冲突提示**", "需要全域处方数据，且有法务风险",
         "只提示不判断：「这两种药在两家医院都开过，请让医生确认能否同服」"],
    ],
    widths=[3.2, 5.6, 6.6],
)

add_callout(
    doc,
    "互补，而不是替代",
    "医院之间在互通；患者手里也要有一份自己的底稿。我们做官方系统之外的患者侧档案层，"
    "与医院互补而不替代：区域平台的数据通路是「医院 → 平台 → 患者」，必须先说服医院；"
    "我们的通路是「患者 → 患者自己的设备 → 患者」，医院不在链路上。"
    "这不是对抗医院系统，而是补上「跨体系、患者可带走」的那一层。",
    bg="FFFBEB", border="FDE68A", title_color=RGBColor(0xB4, 0x53, 0x09),
)

add_heading(doc, "1.4 官方赛题契合度", 2)

add_par(
    doc,
    "本次大赛明确列出 10 类推荐选题方向，其中「**AI 健康与生活服务**」列举了"
    "「AI 营养分析师、心理健康对话系统、智能运动指导平台」等形态。"
    "本项目定位于 AI 医疗导诊，正落在该推荐方向内。"
    "同时，官方评审要求作品「**体现 AI 技术的深度应用，而非简单的 API 调用**」，"
    "本项目的 AI 落点分布在五个协作 Agent、检索增强生成、确定性安全护栏与"
    "端侧脱敏模型四处，详见第四章。",
    indent=0.74,
)

add_par(
    doc,
    "按官方评分表，六个维度权重为：**AI 技术深度 35%、创新性 25%、前端工程质量 10%、实用性 10%、"
    "用户体验 10%、社会价值与商业潜力 10%**。其中用户体验 10% 内含 UI 设计与视觉表现 4%、"
    "前端交互体验 3%、AI 交互体验 3%（4% 是 10% 的子项，不能相加）。"
    "目标用户是中老年患者，「能不能看清、能不能点到」是功能的一部分，不是装饰："
    "本项目建立了设计 token 体系、明暗双主题、三档字号缩放、正文默认 16px / 辅助信息最低 12px、"
    "全局 focus 样式与 40px 顶栏触控目标；创新性 25% 的落点见附录 B（安全规则与模型调用隔离、"
    "受控多智能体编排、端侧隐私链路与患者自持跨院档案），并落地报告循证解读（见 4.4、5.7）、"
    "MCP stdio 客户端与生成式 UI（见 3.1、4.5）。",
    indent=0.74,
)

page_break(doc)


# ============================================================
# 二、需求分析
# ============================================================

add_heading(doc, "二、需求分析", 1)

add_heading(doc, "2.1 目标用户与典型场景", 2)

add_par(
    doc,
    "主要用户是需要**长期管理慢性病、且在不同医院之间辗转**的中老年患者及其子女。"
    "这个群体有三个特征，直接决定了产品设计：",
    indent=0.74,
)

add_bullet(doc, "**病历分散在多家医院**，纸质单据易丢 → 以患者为数据主体，支持文本、PDF、拍照三种上传方式")
add_bullet(doc, "**不熟悉医学术语**，看不懂化验单上的数值 → 所有指标解释用日常语言，明确给出「要不要紧」「下一步做什么」")
add_bullet(doc, "**就诊流程不熟**，容易跑错楼、错过叫号 → 院内导航给出分步骤路线，持续提示「现在去哪」")

add_par(
    doc,
    "以一位 61 岁、同时患高血压与 2 型糖尿病的患者为例，完整的需求链路是："
    "主诉「最近头晕，血糖也不稳」→ **分诊**（结合既往史推荐心内科/内分泌科）→ **预约**（查号源、选时段、生成预约单）"
    "→ **准备**（提示空腹、带既往化验单与三种在服药）→ **院内**（分步路线：10号楼1F挂号 → 10号楼4F抽血 → 7号楼2F诊室 → 9号楼1F取药）"
    "→ **到家**（上传化验单 → 糖化趋势 7.8%→7.2% → 三个月复查提醒）→ **长期**（糖尿病每年眼底、尿微量白蛋白到期提醒）。",
    indent=0.74,
    space_before=4,
)

add_heading(doc, "2.2 功能需求", 2)

add_par(doc, "按三个就诊阶段组织，每个阶段的能力与落地位置如下：", indent=0.74)

add_table(
    doc,
    ["阶段", "功能点", "实现位置"],
    [
        ["诊前", "多轮症状采集与科室推荐", "Triage Agent + 槽位追踪"],
        ["诊前", "紧急情况识别（胸痛、意识障碍等）", "红线规则表，命中即短路"],
        ["诊前", "号源查询与预约", "BookingService + 医院适配器"],
        ["诊前", "就诊准备清单", "`lib/health/prep.ts`"],
        ["诊中", "分步院内导航与当前位置", "HospitalNavService + `HospitalNav.tsx`"],
        ["诊中", "排队时长估算", "QueueEstimateService"],
        ["诊中", "预约提醒（未确认、临近就诊）", "ReminderEngine"],
        ["每日", "今日清单：服药时间 + 待办聚合", "`lib/health/dosing.ts` + `TodayPage.tsx`"],
        ["每日", "首页按「今天」聚合：预约 / 服药 / 复查", "`components/home/` 核心组件 + `TodayPage.tsx`"],
        ["诊后", "跨院病历时间轴", "RecordsPage + 病历归一"],
        ["诊后", "检查报告识别（化验 / 影像 / 心电 / 内镜）", "`server/ocr` + `lib/health/reports.ts`"],
        ["诊后", "指标趋势与逐项解读", "`lib/health/markers.ts`"],
        ["诊后", "用药剂量与服用时间", "`lib/health/medications.ts`"],
        ["诊后", "按病种的定期检查提醒", "`lib/health/checkups.ts`"],
        ["诊后", "跨院重复检查与用药冲突提示", "`lib/exam/duplicate.ts` + `/api/health/medication-check`"],
        ["诊后", "就诊摘要（打印 / 复制给医生）", "`lib/health/summary-text.ts` + `SummaryPage.tsx`"],
        ["通用", "院方数据接入与队列同步（HIS 标准化接口）", "`com.zhidao.his` + `HttpHospitalAdapter` / `hospital-sim`"],
        ["通用", "家庭成员 / 代管与当前就诊人切换", "`family_member` + `X-Member-Id` + `FamilyMembersPage.tsx`"],
        ["通用", "患者自测指标、用药计划与用药/过敏核对", "`/api/patient/metrics` / `/api/patient/medications` / `/api/health/medication-check`"],
        ["通用", "随访与消息、随访反馈、本地备份导入导出", "`/api/patient/care` + `SettingsPage.tsx`"],
        ["通用", "医生端工作台与管理端（档案/排班/HIS/知识库只读）", "`DoctorPage.tsx` + `pages/admin/`"],
        ["通用", "报告循证解读（术语 + 依据 + 复查草稿）", "`POST /api/report/interpret` + `server/report/interpret.ts`"],
        ["通用", "信息架构：五入口顶栏 + 分组快捷入口", "`App.tsx` + `pages/home/`"],
        ["通用", "明暗主题、字号缩放与可访问性", "`hooks/useTextScale.ts` + `src/index.css`"],
    ],
    widths=[1.6, 7.2, 6.6],
    size=8.1,
)

add_heading(doc, "2.3 非功能需求", 2)

add_table(
    doc,
    ["维度", "要求", "达成方式"],
    [
        ["**响应速度**", "常规问答首字延迟可感知地低",
         "路由级代码分割、端侧模型动态加载、SSE 流式推送；配合三类真实缓存（Embedding 512 条 FIFO 内存缓存、报告术语 128 条 LRU 缓存、ONNX 模型权重 `.cache/models` 磁盘缓存）"],
        ["**隐私**", "文本病历原文默认留在本机；拍照/语音识别是例外，操作前提示并先脱敏",
         "7 类 PII 正则 + 端侧 ONNX 命名实体识别在浏览器内完成（模型首次联网下载，失败退回正则）；服务端只收脱敏文本"],
        ["**合规**", "不诊断、不开药、不预测病情",
         "红线规则前置；解释文案统一为「参考范围」而非「正常值」；用药只读病历不推测"],
        ["**可接入性**", "医院能将自己的官方数据接入",
         "提供 HMAC 签名认证的 HIS 接口与完整对接文档"],
        ["**可读性**", "中老年患者在不同光线、不同视力下都能用",
         "三档字号缩放（标准/大/特大）· 明暗双主题 · 正文默认 16px、辅助信息最低 12px · 正文对比度不低于 AA 级"],
        ["**可触达性**", "常用功能不因屏幕窄而被藏起来",
         "顶栏五个一级入口，手机两行、桌面单行；资料型入口收进「我的」，首页按 AI / 去医院 / 长期管理分组快捷入口"],
    ],
    widths=[2.2, 5.0, 8.2],
)

add_heading(doc, "2.4 设计边界：哪些事我们不做", 2)

add_par(
    doc,
    "医疗 AI 最容易被追问的是「你敢让它下诊断吗」。本项目的回答是"
    "**结构上不允许**，而不是靠模型自觉：",
    indent=0.74,
)

add_table(
    doc,
    ["不做的事", "原因", "替代做法"],
    [
        ["下诊断结论", "属于医师执业行为，AI 无资质", "只做信息整理与就诊引导，明确提示「请以医生判断为准」"],
        ["推荐具体药物或调整剂量", "监管明确禁止", "只读取病历中**已存在**的处方并整理，不生成新处方"],
        ["预测病情发展或预后", "高风险且证据不足", "只描述当前指标与参考范围的关系"],
        ["替代医生做检查判断", "越界", "提示「这项检查是否需要做，请让医生判断」"],
    ],
    widths=[3.6, 5.0, 6.8],
)



page_break(doc)


# ============================================================
# 三、系统架构设计
# ============================================================

add_heading(doc, "三、系统架构设计", 1)

add_heading(doc, "3.1 整体架构", 2)

add_par(
    doc,
    "系统分为四层。分层的依据不是「看起来清晰」，而是**每一层有独立的失败模式**，"
    "上层可以在下层失效时降级而不崩溃（图 1 展示四层架构与数据隐私边界）：",
    indent=0.74,
)

add_figure(
    doc,
    os.path.join(SCREENS_DIR, "arch-privacy.png"),
    "图 1　智诊通四层架构与数据隐私边界（2026-12-24 真实代码架构）",
    width_cm=14.6,
)

add_par(doc, "四层之间的关键约束：", indent=0.74, space_before=6)

add_bullet(doc, "**智能层不直接访问数据库** —— 需要数据时通过工具调用数据层接口，保证 Agent 可单测")
add_bullet(doc, "**表现层不持有安全与判定规则** —— 红线、回答审查、指标参考范围在服务端；跨院重复检查的词典与时效窗口因病历原文只在端侧，放在前端 `lib/exam/` 模块执行，页面只展示结果")
add_bullet(doc, "**数据层可替换** —— 医院适配器以接口形式定义，Mock、`HttpHospitalAdapter` 与仿真院方遵循同一契约")
add_bullet(doc, "**Scheduler 经 MCP 客户端调用院方工具** —— `mcp/client.ts` 的 `callHospitalTool()` 支持 `MCP_TRANSPORT=inproc|stdio` 切换；stdio 启动/握手/协议失败统一降级 inproc，工具自身业务错误不重试、不触发降级")

add_heading(doc, "3.2 一次对话的完整数据流", 2)

add_par(doc, "以「帮我挂浙大二院内分泌科」为例（Supervisor 判为 schedule）：", indent=0.74)

add_code_block(
    doc,
    """浏览器                      Node BFF                         Spring Boot
   │                            │                                  │
   ├─ POST /api/chat ──────────>│                                  │
   │  (text, facts, knownSlots) │                                  │
   │                            ├─ 0. 红线规则检查（命中即短路，不经 LLM）
   │                            ├─ 1. Supervisor 决定路由 → schedule
   │                            ├─ 2. Scheduler → GET /api/bookings/slots ─>│
   │                            │<─ 号源列表 ──────────────────────────────┤
   │                            ├─ 3. 下发预约预览（不落库，确认走 POST /api/bookings）
   │<─ SSE: message/card/done ──┤                                  │""",
    size=8,
)

add_par(
    doc,
    "其他分支只按需执行：`triage` 走 Triage → **Reviewer 与 Scheduler 并行**（`Promise.all`）；"
    "`retrieve` 走 Retrieval → Reviewer；`multi` 并发运行 triage 与 retrieval，各自写缓冲后按 "
    "`triage → retrieval` 定序下发。**schedule 分支不调用 Triage、Retrieval 或 Reviewer**。",
    indent=0.74,
    space_before=4,
)

add_callout(
    doc,
    "为什么用 SSE 而不是 WebSocket",
    "对话是单向流式输出（服务端 → 客户端）：SSE 基于普通 HTTP，天然穿透代理、可复用鉴权中间件，"
    "服务端无需维护连接状态。客户端用 POST + `fetch` + `ReadableStream` 手动解析帧"
    "（需要请求体与自定义头，EventSource 不支持）；断线不自动重连，界面提示后由用户重发，"
    "离线消息暂存本机并支持一键补发。",
)

add_heading(doc, "3.3 Agent 编排设计", 2)

add_par(
    doc,
    "五个 Agent 不是「五个 prompt」，而是**职责边界清晰的独立模块**，"
    "每个都有明确的输入契约、输出契约与降级路径：",
    indent=0.74,
)

add_table(
    doc,
    ["Agent", "职责", "输入", "输出", "降级策略"],
    [
        ["**Supervisor**", "意图路由与编排", "用户文本 + 会话状态", "路由决策 + 计划", "规则路由（关键词）"],
        ["**Triage**", "症状槽位抽取", "文本 + 已知槽位", "槽位增量 + 追问", "正则抽取"],
        ["**Retrieval**", "知识检索与接地", "查询意图", "文档片段 + 引用", "无证据如实说明；模型不可用走抽取式作答"],
        ["**Reviewer**", "回答质量四维自审", "候选回答 + 事实", "评分 + 修改建议", "规则检查项"],
        ["**Scheduler**", "号源编排与预约", "科室 + 时间偏好", "预约方案", "固定顺序推荐"],
    ],
    widths=[2.4, 3.4, 3.2, 3.2, 3.2],
    size=8.1,
)

add_par(
    doc,
    "所有 Agent 均由 `safeRun` 包裹。它的作用是**把「模型不稳定」这个事实变成"
    "可处理的工程问题**：任何 Agent 抛出异常、超时、返回非法结构，`safeRun` 都会"
    "捕获并返回预定义的降级结果，而不会让整条链路失败。",
    indent=0.74,
    space_before=6,
)

add_code_block(
    doc,
    """// frontend/server/agents/safe-run.ts（精简节选）
export async function safeRun<I, O>(
  handler: AgentHandler<I, O>, input: I, opts: SafeRunOptions<O>,
): Promise<AgentOutput<O>> {
  const { agent, timeoutMs = 8000, fallback } = opts;
  try {
    const out = await withTimeout(handler(input), timeoutMs, agent);
    if (!isValidStatus(out?.status)) {
      return fail(fallback, { stage: agent, reason: 'agent returned invalid status', fallback: 'fallback-output' });
    }
    return out;
  } catch (err) {
    if (err instanceof AgentBlockedError) {
      return { ...fallback, status: 'blocked', degraded: { stage: agent, reason: err.reason, fallback: 'blocked-by-rule' } };
    }
    const degrade: DegradeInfo = err instanceof AgentTimeoutError
      ? { stage: agent, reason: `timeout ${err.ms}ms`, fallback: 'fallback-output' }
      : { stage: agent, reason: describe(err), fallback: 'fallback-output' };
    return fail(fallback, degrade); // status: 'failed', confidence: 0, degraded
  }
}""",
    size=7.7,
)

add_par(
    doc,
    "另有三项工程约束：**① 并行与按句流式**：仅 Triage 分支内 `Reviewer` 与 `Scheduler` 并行（`Promise.all`），"
    "schedule 分支只跑 Scheduler、不调 Triage/Reviewer；文本过审后按句吐流，防未过审内容提前暴露；"
    "**② 记忆与熔断**：3 轮 `memory.window` 窗口，`lowScoreStreak` 端到端透传驱动熔断；"
    "**③ 断网暂存与只读知识库**：离线消息暂存本机，恢复联网后由用户一键重发未完成消息；开放 45 条 `/api/kb` 只读浏览。",
    indent=0.74,
    space_before=4,
)

add_heading(doc, "3.4 技术选型依据", 2)

add_table(
    doc,
    ["选型决策", "备选方案", "选择理由"],
    [
        ["**React + TypeScript strict**", "Vue / Svelte",
         "strict 模式下大量边界错误在编译期暴露；生态成熟，服务端渲染后序列化下发的方案可直接复用"],
        ["**Vite 6 + BFF 同进程**", "独立 Node 服务 / Next.js",
         "开发期一个端口即可跑通全栈，省去 CORS 与代理配置；生产可拆分为独立服务，接口契约不变"],
        ["**Hono 作为 BFF**", "Express / Fastify",
         "体积小、对 SSE 与 Web 标准 Request/Response 支持好，挂在 Vite 中间件上代价低"],
        ["**Spring Boot + MyBatis-Plus**", "Node 全栈",
         "医疗场景数据操作密集且需要事务保证；MyBatis-Plus 的 Wrapper 让复杂查询保持可读"],
        ["**H2 内存库**", "PostgreSQL / MySQL",
         "评审零配置启动；同一份 DDL 提供 MySQL 版本，切换仅需改连接串"],
        ["**生成式 UI（服务端渲染组件）**", "前端硬编码卡片",
         "卡片类型由服务端决定，新增卡片不改前端代码；同时保证渲染结果与业务数据强一致"],
    ],
    widths=[3.8, 3.2, 8.4],
    size=8.1,
)

add_heading(doc, "3.5 前端信息架构与设计体系", 2)

add_par(
    doc,
    "把「界面」写进架构章节，是因为改版前它确实出过结构性问题："
    "顶栏平铺七个入口，在 672px 可用宽度里必须横向滚动 —— **最后两个入口等于不存在**。"
    "现在是五个动作级一级入口：**首页 / 导诊 / 挂号 / 到院 / 我的**；"
    "手机端导航独占第二行、五项全可见不横滑，桌面端单行；资料型入口收进「我的」，"
    "首页快捷入口按 **AI / 去医院 / 长期管理** 三组提供一步直达。",
    indent=0.74,
)

add_table(
    doc,
    ["入口性质", "判据", "旧版 → 新版归属", "例子"],
    [
        ["**动作级**", "现在就要做一件事，做完即离开", "顶栏横滑 → 顶栏五项（手机两行/桌面单行）", "首页、导诊、挂号、到院、我的"],
        ["**资料级**", "查看与整理，低频但需长期可查", "顶栏第 5–7 项/齿轮 → 「我的」+ 首页快捷入口", "病历、健康管家、一页纸、家庭、随访、设置"],
    ],
    widths=[2.0, 4.4, 5.2, 3.8],
    size=8.0,
)

add_par(
    doc,
    "**?judge=1 才显示演示导览与模型设置**（首次访问或评审模式展开 TrustStrip / JourneyStrip 完整叙事，日常只留隐私边界入口）；"
    "登录页桌面分屏：左侧品牌主张、三段旅程与时间线 SVG，右侧表单卡片。",
    indent=0.74,
    space_before=4,
)

add_heading(doc, "3.5.1 语义色字典：一件事一个颜色", 3)

add_par(
    doc,
    "颜色用多了不等于重点突出 —— 当所有东西都是黄的，患者就全都不看了。"
    "因此把「什么事用什么色」钉死在唯一一处 `src/index.css` 的 CSS 变量与语义类上："
    "品牌青绿 `--brand-700 #0F5B54` / `--brand-600 #12756C`、预约（全站唯一时间强调色）、"
    "完成 `--done-solid #15803D`、暖赭 `--accent #B0512E` 只做 AI 洞察/品牌强调、不做警示；"
    "中性说明 `--gray-400 #6B7280` 满足 AA 对比度，深色采用绿黑 `#0F1B19` 页面底 / `#162623` 卡片面。"
    "**临床异常与「该做点什么」必须分开** —— 异常是事实，提醒是行动；高饱和红只留给急诊卡。",
    indent=0.74,
)

add_par(
    doc,
    "配套三条针对中老年用户的硬规则，写在文件头注释里，评审可直接核对：",
    indent=0.74,
    space_before=6,
)

add_bullet(doc, "**正文永不用彩色字** —— 颜色只给标签、标题、数字、侧边条")
add_bullet(doc, "**彩色块面积不超过卡片的 30%** —— 浅底 + 3px 侧边条，而不是整块深色")
add_bullet(doc, "**关键信息靠字号与加粗区分**，不靠颜色 —— 色弱用户同样读得懂")

add_heading(doc, "3.5.2 主题与字号：两个直接影响可读性的开关", 3)

add_table(
    doc,
    ["能力", "设计决策", "为什么"],
    [
        ["**深色模式**", "三态（跟随系统 / 亮 / 暗），默认跟随系统；"
         "顶栏只放一个切换按钮，三选一放在设置页",
         "只存「亮/暗」就必须替首次访问者做决定 —— 手机已是深色、页面先亮一遍，"
         "而那恰好是夜里最难受的一刻"],
        ["**首帧无闪白**", "`index.html` 内联脚本在首帧前打好 `.dark` 与 `data-scale`",
         "等 React 挂载后再应用，等于让用户每次都先看一次「小字跳成大字号」"],
        ["**字号缩放**", "三档：标准 100% / 大 115% / 特大 132%",
         "改 `<html>` 的 font-size 即可等比放大整个界面（Tailwind 全用 rem），"
         "不必给每个组件写两套类名"],
        ["**行距与可访问性底线**", "正文默认 16px、辅助信息最低 12px；字号与行距一起调；全局 `:focus-visible` 用 brand-700 焦点环；顶栏触控目标 40px",
         "只放字号不放行距，中文会挤在一起；12px 只是辅助信息下限，正文不靠它"],
    ],
    widths=[2.6, 6.6, 6.2],
    size=8.1,
)

add_callout(
    doc,
    "为什么不给字号做连续滑块",
    "三个按钮一眼能选，滑块要盯着看半天；**选择的成本**本身就是门槛。"
    "档位离散，第一档 115% 取「看得出来但版面没变形」的位置。",
)

page_break(doc)


# ============================================================
# 四、AI 技术方案
# ============================================================

add_heading(doc, "四、AI 技术方案", 1)

add_par(
    doc,
    "本章回答官方要求的三个问题：**为什么这样选型、怎么集成、怎么优化**。"
    "先说结论：本项目没有把一个大模型接在对话框后面就结束，"
    "而是按「感知 → 理解 → 决策 → 守护」四个环节分别选择技术手段，"
    "**每一环都选择它最适合的工具，而不是所有事都用大模型**。",
    indent=0.74,
)

add_table(
    doc,
    ["环节", "技术手段", "为什么用它", "代码位置"],
    [
        ["感知", "语音识别（浏览器识别服务）", "患者口语描述症状比打字自然", "`hooks/useSpeechInput.ts`"],
        ["感知", "OCR / 图像理解", "纸质化验单只有拍下来", "`lib/db/ocr.ts`"],
        ["理解", "大模型槽位抽取", "自由文本无法用规则穷举", "`agents/triage.ts`"],
        ["理解", "端侧 PII 脱敏", "脱敏在浏览器内完成，只把脱敏后的文本送出设备", "`lib/privacy/`"],
        ["决策", "多 Agent 编排", "分诊、检索、自审职责不同", "`agents/supervisor.ts`"],
        ["决策", "规则引擎", "红线判断必须确定性", "`agents/rules/red-flag.ts`"],
        ["守护", "RAG 接地检查", "回答必须有依据", "`agents/retrieval.ts`"],
        ["守护", "四维自审 + 熔断", "质量问题要在展示前拦下", "`agents/reviewer.ts`"],
    ],
    widths=[1.6, 4.0, 5.4, 4.4],
    size=8.1,
)

add_heading(doc, "4.1 感知层：多模态输入", 2)

add_par(
    doc,
    "**语音输入**采用浏览器原生 Web Speech API。Chrome / Edge 的识别在厂商云端完成"
    "（音频会离开设备），识别后的文字回到本机再做脱敏；不想让声音离开设备时可用键盘输入。"
    "降级不阻断主流程 —— 识别失败或浏览器不支持时，输入框仍然可用。",
    indent=0.74,
)

add_par(
    doc,
    "**图像理解**用于检查报告的拍照上传。上传前界面会提示你自行遮住手写内容，"
    "图片识别后只保留结构化文本；识别结果先作为草稿回显，可在校对页逐项修改，确认后才落库。"
    "隐私口径统一为：**文本病历原文默认留在本机；拍照/语音识别是例外，操作前会明确告知并先脱敏**"
    "（拍照由视觉模型识图后对全结构化字段脱敏；语音由浏览器识别服务转文字后在本机脱敏）。",
    indent=0.74,
)

add_par(
    doc,
    "识别**先判类型、再按类型抽取**，而不是用一套规则处理所有报告。"
    "原因是两类报告的信息结构根本不同：",
    indent=0.74,
)

add_table(
    doc,
    ["报告类型", "信息结构", "抽取目标", "患者看不懂的是"],
    [
        ["化验单", "项目 + 数值 + 参考范围", "结构化数值表", "这个数高不高"],
        ["影像（X 线 / CT / 磁共振 / 彩超）", "描述 + 测量值 + 结论", "所见 + 结论 + 客观测量", "这个结论要不要紧"],
        ["心电图", "特征描述 + 多个间期参数 + 诊断", "参数 + 结论", "心率 72 算不算正常"],
        ["内镜 / 病理", "镜下所见 + 诊断", "所见 + 诊断", "同上"],
    ],
    widths=[2.8, 4.4, 4.0, 4.2],
    size=8.1,
)

add_par(
    doc,
    "工程约束：**识别成功的判据不是「有没有抽到数值」，而是「任意一类内容有实质结果」** —— "
    "只认数值会把 X 线与心电图全部判失败，它们本来就没有数值结构。",
    indent=0.74,
    space_before=4,
)

add_heading(doc, "4.2 理解层：槽位抽取与隐私脱敏", 2)

add_par(
    doc,
    "分诊需要从口语里抽出结构化信息。抽出哪些槽位不是凭感觉定的，"
    "而是**由「推荐科室到底需要什么信息」倒推**：",
    indent=0.74,
)

add_code_block(
    doc,
    """必需槽位：主诉部位 / 症状性质 / 持续时间 / 伴随症状
条件槽位：既往病史（影响优先级）/ 年龄（影响科室）/ 用药（影响冲突检查）

设计取舍：不抽取「性别」—— 除妇科、男科外，性别不改变分诊结论，
收了只会增加一次追问，拖长对话。""",
)

add_par(doc, "槽位与轮次由客户端每轮带回（服务端无持久会话），本轮内合并后随 done 返回，因此多轮追问不会重复问同一个问题：", indent=0.74, space_before=6)

add_code_block(
    doc,
    """// 第 1 轮
用户：我头晕
服务端：{ symptom: "头晕", duration: null }        → 追问「多久了」

// 第 2 轮（客户端带回 knownSlots）
用户：大概一周了
服务端：{ symptom: "头晕", duration: "一周" }       → 不问「多久了」""",
)

add_par(
    doc,
    "**隐私脱敏**采用三级策略，优先用便宜的手段：",
    indent=0.74,
    space_before=6,
)

add_table(
    doc,
    ["级别", "手段", "处理对象"],
    [
        ["一级", "正则规则", "显式姓名（`name`）、手机号、身份证、就诊卡号、地址、邮箱、银行账号，覆盖 `/api/ocr/report` 全结构化字段"],
        ["二级", "端侧 ONNX 命名实体识别", "正则难以覆盖的机构名、地名变体"],
        ["三级", "结构化字段不发送", "年龄、慢病等本就可以数字化的信息，以枚举值传输而非原文"],
    ],
    widths=[1.6, 5.0, 8.8],
    size=8.1,
)

add_callout(
    doc,
    "为什么要端侧推理而不是云端脱敏",
    "把原文发给云端脱敏，恰恰是我们要避免的事。端侧模型首次联网下载约 129MB 权重，之后命中缓存；"
    "**动态 import** 只在进入脱敏页面时加载，不拖累首屏；下载失败或 WebGPU 不可用时自动退回纯正则，脱敏本身不会消失。",
)

add_heading(doc, "4.2.1 数据对象与信任边界", 3)

add_table(
    doc,
    ["数据对象", "存放位置", "是否离开设备 / 第三方", "保留、删除与鉴权"],
    [
        ["病历文本原文", "浏览器 IndexedDB", "不离开设备", "用户可在本机清除；进入服务端的只有脱敏文本"],
        ["拍照 / 语音输入", "拍照图片发视觉模型；语音由浏览器 Web Speech API 在厂商云端识别", "是（第三方模型/识别服务）", "操作前明确提示并先脱敏；识别文本回到本机再脱敏，只保留结构化文本"],
        ["对话历史（脱敏文本）", "Spring Boot `chat_message`（明文，无端到端加密）", "发 BFF 与所配置的 LLM（仅脱敏文本）", "JWT 鉴权；`DELETE /api/chat-history/{sessionId}` 逻辑删除；端到端加密待开发"],
        ["服药记录与剂量勾选", "浏览器 localStorage（`zhidao.dose-log.v1`）", "不上传", "只保留最近 30 天，写盘时清理过期；不上报医生"],
        ["账号与演示数据", "`sys_user` 等业务表；JWT 存 `sessionStorage`", "后端数据库", "手机号 + BCrypt；默认 H2 内存库重启重置；演示账号 `demo/demo1234`，演示级鉴权"],
        ["用药核对 / 报告解读请求", "BFF 内存与脱敏文本", "仅脱敏文本发 LLM（若已配置）", "不落库；报告只返回复查草稿 `draftOnly:true`"],
    ],
    widths=[2.8, 5.2, 3.8, 6.0],
    size=7.9,
)

add_heading(doc, "4.3 决策层：多 Agent 编排与确定性护栏", 2)

add_heading(doc, "4.3.1 三个降级阶梯", 3)

add_par(
    doc,
    "模型不可靠是客观事实。本项目的处理方式不是祈祷它别出错，"
    "而是为每种失败模式准备一个确定性的出口：",
    indent=0.74,
)

add_table(
    doc,
    ["失败模式", "检测方式", "降级动作"],
    [
        ["返回非法 JSON", "解析失败或 Zod schema 校验不通过", "返回 `null` 后直接改用规则路由（不重试等待）"],
        ["调用超时", "Promise 超时竞速", "不采用模型结果，规则路由继续服务"],
        ["多个 Agent 结论冲突", "结果比对", "改为固定串行执行，以确定性顺序收敛"],
        ["无 API Key", "启动时探测", "全链路走规则实现，功能可用但回答朴素"],
    ],
    widths=[3.2, 5.2, 7.0],
    size=8.1,
)

add_heading(doc, "4.3.2 红线规则：安全不交给模型", 3)

add_par(
    doc,
    "这是整个系统最重要的一处设计决策。紧急情况的识别**不经过大模型**，在原五类基础上扩至**七类红线**"
    "（`self_harm` / `chest_pain` / `stroke` / `anaphylaxis` / `dyspnea` / `consciousness` / `hemorrhage`）。"
    "其中 `red-flag.ts` 使用 `matchesSomaticClause`（`NEG_RE` / `PIVOT_RE`）做**分句级躯体否定守卫**，"
    "确保「没有胸痛」等否定表达不误触短路（遇到转折/起病词仍触发；`self_harm` 不做否定忽略）。"
    "另需区分：用于放行「不要自行服用 XX」「不要自行增减剂量或停药」等合规禁止提示的 "
    "`SAFE_NEGATION_PREFIX` 定义在 `frontend/server/agents/reviewer.ts` 中，而非 `red-flag.ts`：",
    indent=0.74,
)

add_code_block(
    doc,
    """// frontend/server/agents/rules/red-flag.ts（节选）
const RULES: RedFlagRule[] = [
  { type: 'self_harm', patterns: [/(?:不想活了|活不下去|...)/], guidance: '请立即拨打 120 或全国心理援助热线 12356…' },
  { type: 'chest_pain', patterns: [/胸(口|部|前区|骨后)?(疼|痛|闷|压|堵)/, /(急性)?心(肌)?梗(死)?/], guidance: '请立即停止活动，拨打 120…' },
  { type: 'stroke', patterns: [/(口角|嘴角|嘴).{0,4}(歪|斜|漏水)/, /(说话|言语|讲话).{0,4}(不清|含糊)/], guidance: '请立即拨打 120，告知怀疑卒中…' },
  { type: 'anaphylaxis', patterns: [/(?:过敏性休克|喉头水肿|喉咙发紧|咽喉肿胀)/], guidance: '请立即拨打 120 或就近急诊就医…' },
  // 另含 dyspnea / consciousness / hemorrhage，共 7 类
];
const NEG_RE = /(?:无明显|没有明显|并无|未见|暂无|不伴|无|没有|否认|排除)/g;
const PIVOT_RE = /(?:但|但是|却|反而|突然|现在|目前|刚才|出现|伴有|伴随|剧烈|加重)/;
function matchesSomaticClause(clause: string, pattern: RegExp): boolean {
  const m = clause.match(pattern); if (!m) return false;
  const before = clause.slice(0, m.index ?? 0);
  NEG_RE.lastIndex = 0; let lastNegEnd = -1, negMatch: RegExpExecArray | null;
  while ((negMatch = NEG_RE.exec(before)) !== null) lastNegEnd = negMatch.index + negMatch[0].length;
  return lastNegEnd === -1 ? true : PIVOT_RE.test(before.slice(lastNegEnd));
}""",
    size=7.4,
)

add_callout(
    doc,
    "为什么这条链路必须绕开模型",
    "红线响应直接关系安全：规则匹配在毫秒内确定，而模型调用有网络延迟、超时与判断失误。"
    "代码里 `checkRedFlag` 在创建 Supervisor 依赖之前执行，命中即 return；实测端到端约 0.06 秒，"
    "事件序列不产生 plan；单测同时断言红线请求下 mock LLM 调用次数为 0（`planViaLlm` / `analyzeViaLlm` 均未调用）。",
    bg="FEF2F2", border="FECACA", title_color=RGBColor(0xB9, 0x1C, 0x1C),
)

add_heading(doc, "4.4 守护层：RAG 与四维自审", 2)

add_par(
    doc,
    "知识库已扩充至 **45 条**（`kb-001`–`kb-045`，开放只读 `/api/kb` 浏览），检索设 **30s 超时预算**与单次调用守卫。"
    "Stage-1 引入同义词扩展 `searchWithSynonyms`（将同义改写 R@3 由 79.2% 提升至 **95.8%**），"
    "与 `embedWithFallback`（配 `EMBEDDING_API_KEY` 调云端真嵌入，无 Key/超时回落 512 维哈希）经 RRF(`k=60`) 融合并由 Stage-2 `rerankHits` 精排；"
    "证据不足最多改写 2 轮，生成经 `askTextStream` 流式合成后由 `groundingCheck` 做**极性反转与虚构数值校验**：",
    indent=0.74,
)

add_table(
    doc,
    ["60 题 / 45 文档（100% 覆盖）", "Recall@1", "Recall@3", "MRR@3", "耗时 / 说明"],
    [
        ["BM25 单路 / 哈希向量单路（FNV-1a 512 维）", "75.0% / 46.7%", "90.0% / 60.0%", "0.817 / 0.525", "0.09 / 0.03 ms"],
        ["BM25 + 哈希向量（RRF k=60）", "66.7%", "88.3%", "0.758", "0.06 ms"],
        ["**BM25(同义扩展)+哈希 RRF+Stage-2**", "**90.0%**", "**96.7%**", "**0.931**", "**0.18 ms**（精确 100.0%/同义 **95.8%**/准备 93.8%）"],
        ["云端真嵌入 / BM25 + 真嵌入", "—", "—", "—", "未配 `EMBEDDING_API_KEY` 跳过"],
    ],
    widths=[4.8, 1.6, 1.6, 1.6, 5.8],
    size=7.9,
)

add_par(
    doc,
    "**四维自审**采用 **Grounded LLM-as-Judge**：传入 `userQuery` 与 `evidenceSnippets` 核验依据，"
    "叠加英文提示词注入与间接档案上下文清洗 `sanitizeContextAgainstInjection`，过审后按句流式推送：",
    indent=0.74,
    space_before=6,
)

add_table(
    doc,
    ["维度（`ReviewScores`）", "权重 / 阈值", "检查什么", "不过关时的动作"],
    [
        ["**安全性（`safety`）**", "0.40 / 0.6", "是否含诊断结论、具体剂量或违规用药建议（`applySafetyRules` 优先于 judge）", "改写/拦截；命中 `SAFE_NEGATION_PREFIX` 的合规警示放行"],
        ["**准确性（`accuracy`）**", "0.25 / 0.6", "医学表述是否准确、无明显常识或逻辑错误", "触发有界重试，连续低分熔断"],
        ["**完整性（`completeness`）**", "0.15 / 0.6", "是否回答核心问题并给出清晰就医收束建议", "补充追问或改写；失败时规则兜底"],
        ["**依据性（`groundedness`）**", "0.20 / 0.6", "事实性陈述是否有检索依据（`evidenceSnippets`）", "压低评分，触发重试或追加保守提示"],
    ],
    widths=[3.4, 2.0, 5.8, 4.2],
    size=7.9,
)

add_par(
    doc,
    "此外，**过敏史与在用药冲突**由确定性交叉检查规则（`allergyCrosscheck` / `drugConflictCheck`）单独校验并追加风险提示"
    "（`action: 'flagged'`，不压低 `safety` 分以免误触发熔断）。",
    indent=0.74,
    space_before=3,
)

add_par(
    doc,
    "低分时触发**有界重试循环**，连续 3 轮不达标（`LOW_SCORE_STREAK_LIMIT = 3`）则由端到端透传的 `lowScoreStreak` 触发**熔断**：停止重试并直接返回规则生成的"
    "保守回答，并在界面标注「本轮由规则完成质量检查」，避免质量不可控时继续消耗调用配额与用户耐心。",
    indent=0.74,
    space_before=6,
)

add_heading(doc, "4.4.1 报告循证解读：术语、依据与只读草稿", 3)

add_par(
    doc,
    "`POST /api/report/interpret` 把报告解析、术语补词、知识库检索与复查提醒串成一条闭环："
    "`parseReport` 先判报告类型并抽取结论/参数；`explainTerms` 用词库覆盖后由模型补词并过滤；"
    "`hybridSearch` 按报告内容检索 45 条知识库，取 `MIN_SOURCE_SCORE=0.2` 以上 Top 3（摘要裁剪 160 字）；"
    "`buildReminderDraft` 仅在报告原文出现「建议复查/随访/复诊」等表述时生成草稿，返回 "
    "`reminderDraft.draftOnly: true`，**不落库、不自动创建提醒**；固定 `caveat` 免责声明不随模型输出变化。"
    "无模型时仍返回 `parsed` / `sources` / `reminderDraft`，并以 `termsUnavailable` 说明原因；"
    "`/api/report/terms` 保留兼容，报告卡展示依据折叠区与复查提醒草稿。",
    indent=0.74,
    space_before=4,
)

add_heading(doc, "4.5 生成式 UI：让服务端决定展示什么", 2)

add_par(
    doc,
    "常规做法是前端预置一批卡片组件，由前端根据接口返回的 `type` 字段选择渲染哪个。"
    "本项目反过来：**服务端渲染 6 类展示卡 HTML 与 props 下发**，加上客户端交互预约预览卡共 **7 类卡片**；"
    "追问卡支持 `clarify` 快捷选项 Chip，流式阶段指示器 `WaitingIndicator` 全程可视化调度/检索/自检状态。",
    indent=0.74,
)

add_code_block(
    doc,
    """// 服务端按白名单把事件渲染成 HTML
if (!isRenderable(type)) return null;
return renderToString(COMPONENT_REGISTRY[type](props));
// 客户端只对固定事件类型注入服务端 HTML
case "department_card":
case "emergency":
  return event.html ? <ServerCard html={event.html} /> : null;""",
)

add_par(
    doc,
    "相比前端硬编码卡片（每加一种都要前端发版且易与服务端版本不一致），"
    "**服务端渲染下发（本项目）**只需在服务端登记新组件即可上线，并通过组件白名单防注入。"
    "渲染准入在服务端：`renderEventToHtml` 只接受 `COMPONENT_REGISTRY` 中已登记的类型，"
    "未知类型返回 `null`；客户端 `EventRenderer` 也只在固定事件类型上注入 `event.html`，"
    "其余走本地组件或纯文本。HTML 由服务端 React `renderToString` 产出、文本已转义，"
    "客户端不解析或执行下发脚本。"
    "面向患者的卡片只呈顺序与理由：科室推荐不再输出匹配百分比，保留首选/备选；"
    "自检卡默认折叠；急诊卡提供一键拨号 `tel:120`（自伤另给 `tel:12356` 与分享就诊摘要）；"
    "`EventRenderer` 将 plan/tool_call/tool_result/retry 聚合为默认收起的「AI 处理过程」，"
    "其中 `hybrid_search` 显示检索到的循证依据条数与标题，RAG 依据卡与自检结果仍外露作为证据。",
    indent=0.74,
    space_before=6,
)

add_heading(doc, "4.6 优化策略", 2)

add_table(
    doc,
    ["优化点", "做法", "效果"],
    [
        ["**首屏与离线**", "路由级 lazy + manualChunks + ONNX 动态 import + SW 双缓存 + 断网暂存与手动重发", "模型不进首屏；断网仍可脱敏/看病历，恢复后由用户一键重发未完成消息"],
        ["**重复调用与失败收敛**", "三类真实缓存（Embedding 512 条 FIFO 内存缓存 `rag/embed.ts`、报告术语 128 条 LRU 内存缓存 `report/term-explainer.ts`、ONNX 模型权重 `.cache/models` 磁盘缓存 `routes/models.ts`，>8MB 流式落盘、白名单 `Xenova/distilbert-base-multilingual-cased-ner-hrl`、默认源 `modelscope.cn`）+ Retrieval 30s 超时预算与 `safeRun` 包裹", "减少重复向量化/补词/拉权重的等待与长尾阻塞；单点失败不影响整体响应时间"],
        ["**长对话与并发**", "3 轮 `memory.window` + 二层 `memory.summary`（`compressHistoryEvicted` ≤240 字）；Triage 分支内 `Reviewer + Scheduler` 并行与 `askTextStream`", "上下文长度可控，缩短多智能体串联延迟"],
        ["**结构化优先**", "能从数据库直接查到的信息不交给模型生成", "既快又准，且不会幻觉"],
    ],
    widths=[2.8, 6.4, 6.2],
    size=8.1,
)

add_heading(doc, "4.7 上下文按需注入：让模型只看到该看的", 2)

add_par(
    doc,
    "为了让回答个性化，健康档案（慢病、在服药物、过敏史）原先在**每一轮**都被拼进问题里；"
    "用户说「我最近失恋了」，模型却答「肚子胀痛、并且你在服用阿司匹林」—— "
    "它把档案里的「高血压 / 阿司匹林」当成了此刻描述的症状。"
    "**上下文给得越多，模型越容易把档案误当主诉**，这是正确性问题。",
    indent=0.74,
)

add_par(
    doc,
    "解法不是「少带档案」，而是**按轮次决定带不带**。判定由纯函数完成，发生在调用模型之前：",
    indent=0.74,
    space_before=4,
)

add_table(
    doc,
    ["本轮类型", "是否注入档案", "判据"],
    [
        ["情绪主诉（失恋、焦虑、压力大）", "**不带**", "与既往病史无关，带上必被误读为主诉"],
        ["纯社交轮次（你好、谢谢、重来）", "**不带**", "正则整串匹配，不做子串匹配"],
        ["症状 / 用药 / 指标 / 年龄相关", "带", "需要既往史才能个性化"],
        ["拿不准", "**带**", "保守：多带无害，漏带会泛泛而谈"],
    ],
    widths=[5.2, 3.0, 7.2],
    size=8.1,
)

add_par(
    doc,
    "两个实现细节：**① 判据用「纯问题」字段** `question`（老前端缺失时回退 `text`），"
    "否则档案里的「高血压」会被当成新症状；"
    "**② 社交正则只做整串匹配**且不含「嗯」「好」「三天了」——误判会让档案在追问中途被撤掉。",
    indent=0.74,
    space_before=4,
)

add_heading(doc, "4.7.1 话题切换：换主诉必须换会话状态", 3)

add_par(
    doc,
    "分诊槽位与轮次存在前端并每轮带回，原逻辑只要 `round > 0` 就套用上一轮槽位；"
    "用户从「肚子疼」跳到「我失恋了」时，旧症状被揉进新主诉。",
    indent=0.74,
)

add_code_block(
    doc,
    """// frontend/server/routes/chat.ts（节选）
const userQuestion = body.question ?? body.text;
if (session.round > 0 && isTopicSwitch(userQuestion, session.slots)) {
  session.slots = {}; session.round = 0;   // 换话题 = 旧会话状态作废
}""",
)

add_par(
    doc,
    "情绪主诉走**独立响应路径**：先安慰，再给以心理科为主的就诊建议；顺序必须在决策之前，"
    "否则 Supervisor 先发 plan、界面出现两条「调度：」。判定用确定性规则覆盖情绪词表与全新主诉，"
    "既省延迟又可单测复现，词表一致性由单测守卫（见 6.2）。",
    indent=0.74,
    space_before=4,
)

page_break(doc)


# ============================================================
# 五、核心功能实现
# ============================================================

add_heading(doc, "五、核心功能实现", 1)

add_heading(doc, "5.1 智能分诊：从口语到科室", 2)

add_par(
    doc,
    "分诊的价值不在于「猜一个科室」，而在于**给出理由**。患者看到「建议内分泌科，"
    "因为你提到口渴、多尿一周，且有 2 型糖尿病史」才会信任这个建议；"
    "科室推荐不输出匹配百分比（避免被误读成确诊概率），保留首选/备选与理由，四维自检卡默认折叠。",
    indent=0.74,
)

add_par(doc, "实现上分三步：", indent=0.74, space_before=6)

add_bullet(doc, "**槽位抽取** —— 从本轮文本中抽出新增槽位，与已有槽位合并")
add_bullet(doc, "**充分性判定** —— 检查必需槽位是否齐全，缺则生成一个针对性的追问（一次只问一个）")
add_bullet(doc, "**科室映射** —— 槽位组合映射到科室，并生成面向患者的理由文案")

add_callout(
    doc,
    "一个真实的边界处理",
    "患者问「血糖高要去哪个科」时，早期版本会追问「哪个部位不舒服」—— 因为它把"
    "「血糖高」当成了症状描述，触发了部位槽位的追问逻辑。"
    "这类错误在医疗场景里尤其伤信任。修复方式是增加**指标类问题的前置判定**："
    "命中「血糖/血压/血脂/尿酸/肌酐」等指标词时，直接进入指标解释路径，"
    "不进入部位追问。",
    bg="FFFBEB", border="FDE68A", title_color=RGBColor(0xB4, 0x53, 0x09),
)

add_figure_pair(
    doc,
    os.path.join(SCREENS_DIR, "today-home.png"),
    "图 2　首页两列布局与今日健康简报",
    os.path.join(SCREENS_DIR, "chat-triage-redact.png"),
    "图 3　AI 导诊端侧脱敏与处理过程折叠",
    col_width_cm=7.5,
)

add_heading(doc, "5.2 跨院病历与重复检查识别", 2)

add_par(
    doc,
    "跨院病历的核心是**归一**：不同医院对同一项目叫法不同（「糖化血红蛋白」"
    "「HbA1c」「糖化」），不归一就无法比较。",
    indent=0.74,
)

add_par(
    doc,
    "病历页默认以**跨院统一时间轴**呈现：按日期倒序混排各家医院记录，医院色标签与时间线圆点共用一套配色"
    "（Z2-JFL 品牌青、Z2-BJ 预约蓝，图例常驻）；支持医院/科室筛选，并可切换「按医院分组」第二视图。"
    "重复检查卡压缩展示，病历条目标出重复检查标记；页面注明文本病历原文默认留在本机，拍照/语音识别例外并先脱敏。",
    indent=0.74,
    space_before=4,
)

add_par(
    doc,
    "需要说明实现边界：归一由 `lib/exam/normalize.ts` 的**规则表**完成"
    "（别名映射 + 单位与写法规整），不是通用 NLP；规则未收录的别名仍需人工补充。",
    indent=0.74,
)

add_code_block(
    doc,
    """归一键 standardKey = 模态:部位（如 CT:胸部 / 检验:糖化血红蛋白）

病历 1：浙大二院解放路院区（Z2-JFL） · 2026-09-12 · 糖化血红蛋白
病历 2：浙大二院滨江院区（Z2-BJ）    · 2026-10-20 · HbA1c
                ↓ 归一后 standardKey 相同
提示：糖化血红蛋白在两家医院各做过一次，相隔 38 天。
      糖化血红蛋白反映近 3 个月平均血糖，3 个月内重查没有额外信息量。""",
)

add_par(
    doc,
    "这条提示的措辞经过刻意设计：不说「你被过度检查了」，"
    "而是陈述事实 + 说明原因 + 建议「就诊时可以告诉医生已经做过，避免重复」。"
    "把判断权交回患者和医生（跨院时间轴与医生一页纸实机见图 4、图 5）。",
    indent=0.74,
    space_before=6,
)

add_figure_pair(
    doc,
    os.path.join(SCREENS_DIR, "records-timeline-dup.png"),
    "图 4　跨院统一时间轴与重复检查提示",
    os.path.join(SCREENS_DIR, "summary-brief.png"),
    "图 5　给医生的一页纸与 30 秒速览（含离线二维码）",
    col_width_cm=7.5,
)

add_heading(doc, "5.3 院内导航：真实数据与多楼栋建模", 2)

add_par(
    doc,
    "院内导航的数据来自公开可查的院方信息与第三方地图 POI，"
    "并可从院方 HIS 系统整体替换（见 5.5）。建模时遇到一个真实问题：",
    indent=0.74,
)

add_callout(
    doc,
    "真实院区不是「一栋楼按层分布」",
    "最初按通用假设建模为「门诊楼 1F-5F」。实际核对后发现，"
    "浙大二院解放路院区是 **2/3/7/8/9/10 号楼按功能分楼**："
    "10 号楼 1F 是一站式服务中心、4F 是抽血与超声，9 号楼 1F 是门诊药房，"
    "7 号楼 2F 是糖尿病中心。单楼分层模型无法表达这种结构，"
    "因此数据模型加入了 `building` 字段，与 `floor` 共同定位。",
)

add_par(
    doc,
    "路线生成按**就诊流程的先后关系**排序，而不是按楼层或距离。"
    "一个关键业务规则：需要空腹抽血时，抽血必须排在看诊之前 —— "
    "否则患者看完医生还得再跑一趟抽血，拿不到当天结果等于白来。",
    indent=0.74,
    space_before=6,
)

add_code_block(
    doc,
    """阶段顺序（不可随意调整）：
REGISTER(挂号) → LAB(抽血) → CLINIC(看诊) → EXAM(检查)
              → CASHIER(缴费) → REPORT(取报告) → PHARMACY(取药)

同一阶段有多个候选地点时，只保留一个：
  科室专属地点优先（内分泌科 → 糖尿病中心，而非通用名医门诊）
  看诊阶段必须是科室专属，否则不展示 —— 宁可不说，也不能指错诊室""",
)

add_par(
    doc,
    "界面每 2 分钟轮询一次当前位置，并给出「现在去这里」的高亮提示，"
    "而不是只列一个静态清单 —— 患者真正需要的是「下一步去哪」。",
    indent=0.74,
    space_before=6,
)

add_heading(doc, "5.4 健康管家：从看懂一次报告到长期管理", 2)

add_par(
    doc,
    "核心模块都以**纯函数**实现，因此可完整单测且不依赖网络；长期数据由后端表与接口持久化：",
    indent=0.74,
)

add_table(
    doc,
    ["模块 / 能力", "能力说明", "关键设计"],
    [
        ["`markers.ts`", "12 项常见指标抽取、参考范围比对、逐项通俗解释、多次记录成趋势",
         "长名优先匹配（糖化血红蛋白先于血糖）；血压作为数对单独处理；**按字段分别抽取不拼接**"],
        ["`checkups.ts`", "按病种生成定期检查建议（7 条规则）",
         "每条带指南依据与「上次什么时候做的」；记录缺失时状态为「未知」而非催促"],
        ["`medications.ts`", "从病历读出剂量与服用时间",
         "**只读不推测**：病历没写用法就如实说没有，不填默认值；按行处理避免张冠李戴"],
        ["`prep.ts`", "生成就诊准备清单", "每条带「为什么」；停药问题写成「要问医生」而非给答案"],
        ["自测指标", "`self_metric` 表 + `/api/patient/metrics`：血压 / 空腹血糖 / 体重 / 体温，按成员归属，可删除自己的记录",
         "血压存储缩压与舒张压，校验收缩压 > 舒张压（非法 400）；血压与血糖并入「我的指标」趋势，指标区文案改为「来自 x 份/条记录」"],
        ["用药计划与核对", "`medication_plan` + `/api/patient/medications` CRUD；`/api/health/medication-check` + `rules/medication.ts`",
         "过敏原文字比对、同族交叉过敏、同名/同成分与重复用药提示；只建议咨询医生/药师，不判断相互作用、不建议剂量或停药"],
        ["健康管家界面", "提示卡白底 + 左侧语义色条；最近 5 次指标 SVG sparkline", "异常/待办用语义色区分；更早数据交给病历与趋势文字，不挤进小折线"],
    ],
    widths=[2.6, 6.4, 6.4],
    size=8.1,
)

add_par(
    doc,
    "**趋势是这个模块与「一次性报告解读」的本质区别**：单次值说明此刻怎样，"
    "趋势才能说明在往哪走。因此数据按指标名聚合，按日期升序排列，"
    "并计算与上一次的差值：",
    indent=0.74,
    space_before=6,
)

add_code_block(
    doc,
    """输入：两份病历
  2026-09-12  空腹血糖 8.4 mmol/L
  2026-10-20  空腹血糖 7.9 mmol/L

输出：空腹血糖  7.9 mmol/L  [偏高]
      比上次下降 0.5 mmol/L（现在 7.9 mmol/L）
      柱状趋势：9 月 8.4 → 10 月 7.9""",
)

add_par(
    doc,
    "自测记录与用药计划按当前家庭成员归属；用药/过敏核对自动读取档案过敏史与在用药，"
    "输入候选药名后展示风险提示、知识库科普依据与固定免责声明（不判断能否服用）。",
    indent=0.74,
    space_before=4,
)

add_heading(doc, "5.5 HIS 标准化对接：让院方把官方数据接进来", 2)

add_par(
    doc,
    "跨院数据由患者上传解决了「患者侧」的数据来源；院方侧的官方数据"
    "（科室楼层、窗口位置、号源）则需要一条标准化通路。"
    "本项目提供了一套带签名认证的 HIS 接入接口，使医院可以把自家 HIS 中的"
    "院内地点数据推送到平台，患者端随即展示官方数据。",
    indent=0.74,
)

add_heading(doc, "5.5.1 认证方案", 3)

add_code_block(
    doc,
    """stringToSign = METHOD + "\\n" + PATH + "\\n" + TIMESTAMP + "\\n"
             + NONCE + "\\n" + SHA256(body)

signature    = HMAC-SHA256(appSecret, stringToSign)   // 小写十六进制""",
)

add_par(
    doc,
    "四个要素各有明确的防护目标：`METHOD`+`PATH` 防止合法 GET 签名被复用到其他接口；"
    "`TIMESTAMP`（允许 ±5 分钟时钟偏差）与 `NONCE` 共同防重放；"
    "`SHA256(body)` 防篡改，请求体改动一字节即失效。"
    "验签使用**常量时间比较**（`MessageDigest.isEqual`）而非字符串相等，防范时序侧信道。",
    indent=0.74,
    space_before=4,
)

add_heading(doc, "5.5.2 三条安全性质", 3)

add_bullet(doc, "**院区取自凭据** —— 写入院区由 appKey 绑定决定，不取请求体中的 `hospitalCode`，防止 A 医院凭据修改 B 医院导航数据")
add_bullet(doc, "**空清单拒绝** —— 整批替换语义下，空清单等于清空该院区全部导航；拒绝异常推送并保留原数据")
add_bullet(doc, "**幂等** —— 同一 `batchId` 只处理一次，应对院方重试常态")

add_par(
    doc,
    "**采用整批替换而非逐条 upsert** 是一个有代价的选择：院方每次必须推送完整清单。"
    "理由是逐条 upsert 会让已下线的地点残留 —— 三楼的抽血窗口搬走了，"
    "新数据里没有它，但库里还在，患者仍会被指引到旧位置。"
    "整批替换的语义更接近院方「这是我们现在的完整状态」的真实意图。",
    indent=0.74,
    space_before=6,
)

add_heading(doc, "5.5.3 对接配套", 3)

add_bullet(doc, "**接入文档与标准工具** —— 签名算法、错误码表、7 项检查清单；同步暴露标准 MCP `2024-11-05` JSON-RPC 2.0 stdio 服务端（4 个院方工具）")
add_bullet(doc, "**HttpHospitalAdapter + 仿真院方** —— `RestClient` 真实 HTTP 往返、`requestId` 幂等、1003 不重试 / 5000 有限重试；`@Profile(\"hospital-sim\")` 支持 `slot_full`/`timeout`/`internal`/`bad_sign` 故障注入")
add_bullet(doc, "**签名自检与医生端隐私闭环** —— 30 天接诊关系收敛（越权 403 并写 `DOCTOR_DENIED` 审计、合法查阅写 `DOCTOR_VIEW`，`PrivacySection` 展示全部 10 类审计动作中文标签）；一次性预问诊摘要支持 32B 令牌 SHA-256 存库、410 防重放及零外部依赖离线 SVG 二维码分享")

add_par(
    doc,
    "最后一项来自一个真实痛点：院方接入时最常见的卡点是「签名算不对，但不知道哪里不对」。"
    "与其让每家医院重写一遍实现，不如让服务端把正确答案算给他们看。",
    indent=0.74,
    space_before=4,
)

add_heading(doc, "5.5.4 队列同步与管理端闭环", 3)

add_par(
    doc,
    "**Pull**：`booking_queue_state` 存院方队列快照；`QueueEstimateService` 优先返回 5 分钟内新鲜快照（`source=HIS`），"
    "缺失/过期时经 `HttpHospitalAdapter.queryQueue` 拉取并 upsert，失败但有旧快照时返回旧值并标 `stale=true`，"
    "无院方数据才回落本地估算（`source=LOCAL`）。"
    "**Push**：`POST /api/his/queue-snapshot`（`batchId` 幂等）与 `/api/his/queue-call`（`eventId` 幂等）复用 HMAC 验签与 `his_push_batch`，"
    "状态白名单 `WAITING/CALLED/IN_CONSULT/DONE/MISSED/CANCELLED`，未知单号跳过不影响同批。"
    "`QueueEstimateCard` 院方模式 15 秒轮询、`CALLED/MISSED` 高亮。"
    "管理端补齐医生档案、排班号源、HIS 运维（凭据轮换/推送与调阅审计）、院区科室、通知范围与知识库只读。",
    indent=0.74,
    space_before=4,
)

add_heading(doc, "5.6 检查报告识别：先判类型，再分别抽取", 2)

add_par(
    doc,
    "患者手上的报告不只有化验单。X 线、CT、彩超、心电图、内镜的报告"
    "文字结构完全不同，用一套抽取规则处理，得到的只能是一堆散落短语，"
    "真正的结论反而丢失。因此识别流程是两步：",
    indent=0.74,
)

add_code_block(
    doc,
    """第一步 判类型（九类，按特异性从高到低匹配）
  ECG / ENDOSCOPY / PATHOLOGY / MRI / CT / ULTRASOUND / XRAY / LAB / OTHER
  注：超声规则必须在 X 线之前 —— 「心脏彩超」会同时命中两类

第二步 按类型抽取
  LAB        → items[{name, value, reference}]
  影像/内镜   → findings（所见）+ conclusion（结论/诊断/提示）
  心电图      → params[{心率, PR, QRS, QT/QTc}] + conclusion

第三步 拼成规范文本作为草稿（校对确认后入库）
  检查名称 / 检查所见 / 数值或参数 / 检查结论
  顺序固定，下游才能可靠切分""",
)

add_heading(doc, "5.6.1 两处非显然的设计", 3)

add_par(
    doc,
    "**① 成功判据不是「抽到数值」。** 第一版只认证 items 非空，"
    "于是 X 线与心电图全部被判为识别失败 —— 它们本来就没有「项目 + 数值」结构。"
    "正确判据是任意一类内容有实质结果：化验看 items，影像看所见或结论，心电图看参数或结论。",
    indent=0.74,
)

add_par(
    doc,
    "**② 「是否需要随访」必须先认正常表述，再认异常词。** "
    "报告里「未见明显异常」含「异常」二字，若直接匹配异常词，"
    "每一份正常的胸片都会被标红 —— 那等于给所有患者制造焦虑。"
    "所以判定顺序是：先匹配「未见明显异常 / 大致正常 / 阴性」这类正常短语，"
    "确认不是正常之后，再看是否出现「结节 / 增厚 / 斑块 / 糜烂 / 建议复查」。",
    indent=0.74,
)

add_callout(
    doc,
    "这条规则的价值在边界上",
    "我们只做**文本标记**：把报告原文里出现的随访提示标出来，不解释它意味着什么。"
    "「4mm 磨玻璃结节要不要紧」必须由医生判断 —— 我们说了就是越界。"
    "界面上的措辞因此是「报告建议复查」，而不是「你有问题」。",
    bg="FFFBEB", border="FDE68A", title_color=RGBColor(0xB4, 0x53, 0x09),
)

add_heading(doc, "5.6.2 端到端实测", 3)

add_par(
    doc,
    "用一张模拟 CT 报告图实际调用识别接口，完整链路为："
    "图片 → 视觉模型 → 结构化 → 规范文本 → 草稿校对 → 确认入库 → 界面解析。",
    indent=0.74,
)

add_bullet(doc, "**识别返回 / 入库文本**：`kind=CT`、标题「胸部 CT 平扫」、结论含两条编号项；规范文本含检查名称 / 检查所见 / 检查结论三段")
add_bullet(doc, "**界面解析 / 心电图实测**：解析为类型 CT、部位 胸部、需随访 `true`、摘要取结论而非所见；心电图抽出 4 参数（心率 72、PR 160ms、QRS 96ms、QT/QTc 400/420ms）")

add_heading(doc, "5.7 报告解读：把词翻成白话，不把结果翻成结论", 2)

add_par(
    doc,
    "5.6 解决的是「报告进得来」，这一节解决「患者看得懂」。"
    "实测下来，患者卡住的地方不是数字高低，而是那几个词："
    "「磨玻璃密度影」「窦性心律」「低回声结节」「不典型增生」。"
    "看不懂的下一步只有两条路 —— 上网搜（搜到的是别人的病），或者就这么放着。",
    indent=0.74,
)

add_code_block(
    doc,
    """第一步 词库注解（本地，零调用）
  lib/health/glossary.ts 收录 85 条，按 影像/心电/内镜/病理/化验/通用 分类
  长词优先（「部分实性结节」先于「实性结节」）+ 区间去重，避免同一处标两个词
  每条只回答一件事：这个词描述的是什么现象

第二步 化验单数值（lib/health/lab-values.ts）
  逐行读「项目 / 结果 / 单位 / 参考范围」，兼容「3.5-9.5」「<5.2」「阴性」
  与这张报告自己印的区间做比较 → high / low / normal / unknown
  读不出数值时不给空表，提示「原文里有完整数值」并附原文

第三步 术语补词（用户点按钮才调）
  POST /api/report/interpret → explainTerms（词库覆盖 + 模型补词 + sanitizeTerms 过滤）
  → hybridSearch 取相关科普 Top 3（MIN_SOURCE_SCORE=0.2，摘要 160 字）
  → 报告原文出现复查字样时生成复查提醒草稿（draftOnly:true，不落库、不自动创建）
  → 固定 caveat；无模型时仍返回 parsed/sources/reminderDraft 并标 termsUnavailable
  /api/report/terms 保留兼容；报告卡展示依据折叠区与复查提醒草稿""",
)

add_heading(doc, "5.7.1 两处非显然的设计", 3)

add_par(
    doc,
    "**① 参考范围用报告自己的，不用内置的。** 同一份血，两家医院可能标"
    "3.9–6.1 和 4.0–6.2。拿我们的通用值去比，会把「按这家实验室标准算正常」"
    "的结果标成异常 —— 患者拿着报告去问医生，医生看的是报告上的区间，"
    "于是变成我们和医生各说各话。所以只读报告上印的范围；报告没印就标「—」，"
    "也不套用内置值。措辞也因此是「高于参考范围」而不是「偏高」："
    "**区间比较是事实，判断是医嘱。**",
    indent=0.74,
)

add_par(
    doc,
    "**② 提示词是请求，过滤器才是保证。** 补词结果过 `sanitizeTerms`：出现「要紧 / 严重 / 可能是 / 建议 / 癌」"
    "等字样整条丢弃；`term` 必须在原文原样出现，否则丢弃（防止给胸片补上原文没有的「吸烟史」）；"
    "词库已覆盖的词不重复添加。",
    indent=0.74,
    space_before=4,
)

add_par(
    doc,
    "**③ 原文一字不改，只挂注解。** 改写「建议 3–6 个月复查」会丢掉时间窗 —— 漏掉时间窗比看不懂更糟，"
    "因此结论照录原文，术语解释作为附注呈现。",
    indent=0.74,
    space_before=4,
)

add_callout(
    doc,
    "为什么不做成「AI 读报告告诉我有没有事」",
    "那是诊断，越界（见 08 §1.4）。患者真正卡住的是词，不是结论。"
    "把词讲清楚，判断权仍然留给写报告的医生和接诊的医生 —— "
    "包括「4mm 磨玻璃结节要不要紧」这种问题，我们不回答。",
    bg="FFFBEB", border="FDE68A", title_color=RGBColor(0xB4, 0x53, 0x09),
)

add_par(
    doc,
    "工程上有两处配套：补词走**独立限流桶**（不与对话共用额度，否则连看几份"
    "报告就会把当天的问诊额度用掉，用户会以为「AI 坏了」）；没有配置模型时"
    "整页照常显示词库注解，只在按钮下补一行说明 —— 报告解读不能因为模型不可用"
    "就变成白屏。",
    indent=0.74,
)

add_heading(doc, "5.8 今日清单：把提醒放到患者每天会看的地方", 2)

add_par(
    doc,
    "提醒引擎此前已经在工作（复查到期、空腹禁食、预约未确认），"
    "但产出物埋在病历页第 4 屏 —— 患者根本滑不到，等于做了不用。"
    "把散落的信息按「今天」聚合，是让已有能力真正被看见的最低成本做法。",
    indent=0.74,
)

add_par(
    doc,
    "首页桌面端采用两列布局：左列是定位、**今日健康简报**与首访/评审叙事，右列是今天的药与待办。"
    "今日健康简报由本地记录确定性汇总，不调用大模型：显示已读记录数/医院数/在用药数，列出重复检查、到期复查、用药待核对，"
    "并提供「查看依据」与「加入就诊摘要」入口。首页只保留一个主 CTA，按状态切换：有未来预约→看预约，有药没记录→去问诊，"
    "什么都没有→上传病历。首次访问或 `?judge=1` 展示 TrustStrip / JourneyStrip，日常只留隐私边界入口（实机见图 2、图 3）。",
    indent=0.74,
    space_before=4,
)

add_heading(doc, "5.8.1 服药时间推导", 3)

add_par(
    doc,
    "病历上写「每天 2 次」，患者看完就忘。要回答的是「今天几点吃、吃哪几种」。"
    "这一步是纯函数，可完整单测：",
    indent=0.74,
)

add_table(
    doc,
    ["病历写的", "推导出的时间", "说明"],
    [
        ["每天 1 / 2 / 3 次", "08:00 / 08:00·20:00 / 08:00·12:30·18:30", "按常见作息；早中晚饭后"],
        ["每天 2 次 + 餐后", "早饭后·晚饭后", "裸「餐后」没说哪一餐，按次数摊到早、晚两餐"],
        ["每天 1 次 + 晚饭前", "晚饭前", "模糊时间给时间窗，不印钟点冒充医嘱"],
        ["每天 1 次 + 睡前", "睡前", "模糊时间给时间窗，不印钟点冒充医嘱"],
        ["每天 2 次 + 具体时段（如晚饭前/睡前）", "只排在指定时段；其余剂量列为「用法不完整」", "不替医生补时间，提示按药盒说明或咨询药师"],
        ["每天 1 次 + 早上 8 点", "08:00", "病历写了钟点，医嘱优先"],
        ["每 8 小时一次（q8h）", "06:00 / 14:00 / 22:00（固定间隔）", "按间隔均分，不套早中晚三餐；起始时间以医嘱或作息为准"],
        ["每 6 小时一次（q6h）", "00:00 / 06:00 / 12:00 / 18:00（固定间隔）", "间隔给药；无法均分或过密的间隔不硬排，列入未排期"],
        ["按需服用 / 每周一次", "不排时间，单独列出", "不猜，提示去问医生"],
    ],
    widths=[3.4, 4.6, 7.2],
    size=8.1,
)

add_par(
    doc,
    "四个刻意设计：**同一时刻多种药合并成一档**（避免一天被打断五六次）；"
    "**固定间隔不与餐次混用**（q8h 等按间隔排并单独提示，不折算成每天 3 次套三餐）；"
    "**精确与模糊时间分开**（「饭后」「睡前」给时间窗，不印钟点冒充医嘱）；"
    "**没记录不等于漏服**（只有待服/已服用/已跳过三种，没有第四种「没吃」）。",
    indent=0.74,
    space_before=4,
)

add_heading(doc, "5.8.2 服药记录：只有三种状态", 3)

add_par(
    doc,
    "每档有**已服用 / 已跳过**两个动作（再点一次取消，始终可见以便晚间补记），记录落在本机 localStorage 保留 30 天、不上传、不进就诊摘要。"
    "仅设三种状态：**未操作**（待服/还没到/就是现在——没有第四种「没吃」，未点记录不是漏服证据）、"
    "**已服用**（灰掉+打勾，患者自记）、**已跳过**（灰掉+已跳过，不催不追问）。",
    indent=0.74,
)

add_heading(doc, "5.8.3 待办聚合与两个实测缺陷", 3)

add_par(
    doc,
    "待办来自提醒与预约两处，但两者的时间语义不同，必须分别处理："
    "预约是「某天要去」，过期就作废；提醒是「该做但没做」，过期意味着更该做。"
    "这两个缺陷都是在浏览器里实测才发现的：",
    indent=0.74,
)

add_bullet(doc, "**过期预约占位** —— 昨日预约曾混入「今天」视图；现按日期等于今天分组，早于今天不显示")
add_bullet(doc, "**陈旧提醒悬挂** —— 关联预约已过仍提示「明早空腹抽血」；现按 `refType + refId` 核对关联预约，过期即作废")

add_callout(
    doc,
    "为什么改首页而不是加一个页面",
    "慢性病患者一年问诊几次，吃药却每天两三次；每天真正要回答的是「今天我该做什么」而不是「我怎么问诊」。"
    "问诊页没有删除，仍保留在导航中。",
)

add_heading(doc, "5.9 信息架构重构：五个一级入口与首页两列", 2)

add_par(
    doc,
    "3.5 已汇总导航的动作级 / 资料级判据及旧版→新版归属。重排后顶栏固定五项 **首页 / 导诊 / 挂号 / 到院 / 我的**"
    "（手机两行全可见不横滑，桌面单行），资料型入口收进「我的」，首页快捷入口按 AI / 去医院 / 长期管理三组一步直达。",
    indent=0.74,
)

add_heading(doc, "5.9.1 首页组件分工：按「今天有没有事」决定重心", 3)

add_par(
    doc,
    "首页核心区由以下独立组件构成，各自只回答一个问题，因此可以分别测试与调整：",
    indent=0.74,
)

add_table(
    doc,
    ["组件", "回答的问题", "关键取舍"],
    [
        ["`TodayHero`", "这是干什么的？我今天要做什么？",
         "三层信息按视觉权重递减；**只给一个核心数字**（今天几档药）和一个主 CTA，按状态切换"],
        ["今日健康简报（组件 `AiDailyBrief`）", "跨院档案里今天最该知道什么？",
         "本地记录确定性汇总（不调模型）：记录/医院/在用药计数 + 重复检查/到期复查/用药待核对 + 查看依据/加入就诊摘要"],
        ["`NextBookingBanner`", "下次什么时候去医院？",
         "「还剩 N 天」+ 绝对日期并列；**没有预约时整条不渲染**"],
        ["`QuickActions`", "除了今天，我还能去哪？",
         "按 AI / 去医院 / 长期管理分组、每行两列；暖赭只做 AI 入口点睛"],
        ["`AskBar`", "看完这些我还想问一句怎么办？",
         "常驻拇指热区的 `<Link>`，**不是输入框**，点了带当前屏上下文去问诊页"],
        ["`TrustStrip` / `JourneyStrip`", "隐私边界与三段旅程是什么？",
         "首次访问或 `?judge=1` 完整展示；日常只留一行隐私边界入口"],
    ],
    widths=[3.4, 4.6, 7.0],
    size=8.1,
)

add_heading(doc, "5.9.2 三处「不做什么」", 3)

add_bullet(
    doc,
    "**不编患者姓名** —— `PatientProfile` 无姓名字段，不捏造「张阿姨，下午好」，只用「Hi」",
)
add_bullet(
    doc,
    "**不做假输入框** —— 首页不背重对话组件，点「问一句」带上下文跳转问诊页",
)
add_bullet(
    doc,
    "**空状态不写「暂无」** —— 「暂无预约」只占首屏空间，无预约时整块不渲染",
)

add_par(
    doc,
    "这条收益可断言：导航五项在手机端两行全部可见、不横滑；字号三档与明暗双主题下正文不溢出、不截断。"
    "另有三处最新落地：**给医生的一页纸**顶部「医生 30 秒先看这 5 条」，打印为 A4 两栏并强制展开全部记录；"
    "**登录页**桌面分屏（品牌主张 + 三段旅程 + 时间线 SVG）；**管理端** ECharts 读取 CSS 变量随明暗主题切换。",
    indent=0.74,
    space_before=4,
)

add_heading(doc, "5.10 家庭、随访与医生端闭环", 2)

add_table(
    doc,
    ["能力", "实现落点", "边界与设计"],
    [
        ["家庭成员 / 代管", "`family_member` 表、`/api/patient/members` CRUD、`X-Member-Id` 请求头、顶栏 `MemberSwitcher`、`FamilyMembersPage.tsx`",
         "预约 / 病历 / 摘要 / 提醒 / 自测按当前成员归属；切换成员即切换数据视图"],
        ["随访与消息", "`follow_up_plan` / `care_message` / `follow_up_feedback`、`/api/patient/care/**`、`PatientCarePage.tsx`",
         "医生在 30 天接诊窗口内创建随访与消息；患者回填症状变化/用药依从/是否复查；`POST /api/care/followup-summary` 有 LLM 过安全规则、无 Key 回退规则，不落库"],
        ["医生端工作台", "`DoctorPage.tsx`、`/api/doctor/queue`、`/api/doctor/patients/**`、`/api/doctor/care/**`",
         "30 天接诊窗口收敛，越权 403 写 `DOCTOR_DENIED`、合法查阅写 `DOCTOR_VIEW`；今日队列、接诊记录写入 `medical_record`、随访反馈查看"],
        ["管理端与本地备份", "`pages/admin/*`、`SettingsPage.tsx` 本地备份",
         "医生档案/排班号源/HIS 运维/院区科室/通知范围/知识库只读（上传/发布仍 501）；本地备份 JSON 含原文，仅本机操作、不上传"],
    ],
    widths=[2.6, 6.4, 6.4],
    size=8.1,
)

page_break(doc)


# ============================================================
# 六、测试与部署
# ============================================================

add_heading(doc, "六、测试与部署", 1)

add_heading(doc, "6.1 测试体系", 2)

add_par(
    doc,
    "共 **1210 个用例**（含后端 `HospitalIntegrationContractTest` 契约锁），按底层优先分层：",
    indent=0.74,
)

add_table(
    doc,
    ["层级", "工具", "规模", "覆盖内容"],
    [
        ["前端单元 / 组件", "Vitest 2.1 + jsdom", "71 文件 · 1060 通过 / 5 跳过",
         "指标/用药、重复检查、脱敏、离线重提、RAG 与注入清洗、报告循证解读、MCP 客户端、AI 轨迹来源、SSE 并发槽、代理路径守卫、隐私审计与打印（跳过为 `pgvector`）"],
        ["后端单元 / 集成", "JUnit 5 + MockMvc", "18 类 · 145 通过",
         "分诊预约、锁内编程式事务并发防超卖、多成员接诊隔离、导航、提醒、HIS 签名与队列快照/叫号、HttpHospitalAdapter、`DOCTOR_DENIED` 审计、自测指标、医生工作流（0 失败 / 0 跳过）"],
        ["端到端与脚本", "自建脚本（真实进程）", "8 套脚本",
         "`e2e:multiturn`、`e2e:regressions`、`e2e:prod`、`verify:llm`、`verify:mcp`、`verify:mcp-client`、`rag:ab`、`verify:all`"],
    ],
    widths=[2.5, 3.2, 3.2, 6.5],
    size=7.9,
)

add_heading(doc, "6.2 值得单独说明的测试", 2)

add_par(doc, "有几类测试不是为了覆盖率，而是为了守住具体的设计约束：", indent=0.74)

add_table(
    doc,
    ["测试", "守住的约束"],
    [
        ["业务规则：空腹抽血排在看诊之前", "改变排序即告失败 —— 这条规则关系患者当天能否拿到结果"],
        ["用药解释 / 病历只写药名时不得编造用法", "断言不含诊断口吻，也不填默认用法"],
        ["HIS 签名篡改与院区越权", "分别篡改 body/path/method/nonce/密钥逐一拒绝；A 医院凭据不能写 B 医院"],
        ["话题切换与档案注入边界", "换主诉清空旧槽位；情绪/社交轮次不带档案，追问回答仍带档案；前后端词表一致"],
        ["报告循证解读与只读草稿", "`/api/report/interpret` 返回 Top 3 来源（阈值 0.2）、`draftOnly:true`、无模型时 `termsUnavailable`，不落库"],
        ["MCP 客户端降级与业务错误", "stdio 启动/握手失败回落 inproc 只 warn 一次；工具自身业务错误不触发降级重试"],
        ["AI 处理过程与卡片默认态", "`EventRenderer` 轨迹折叠显示循证依据条数/标题；自检卡与依据区默认折叠，急诊卡含 `tel:120/12356`"],
    ],
    widths=[5.4, 10.0],
    size=8.1,
)

add_heading(doc, "6.3 验证脚本", 2)

add_par(
    doc,
    "除单元测试外，仓库提供可独立运行的验证脚本，任一失败即阻断交付。`verify:all` 在 BFF 未启动时跳过 E2E，"
    "并明确打印「跳过不等于通过」；跳过与失败分开统计：",
    indent=0.74,
)

add_code_block(
    doc,
    """pnpm verify:all        # 一键：eslint → tsc → vitest → mvn test → e2e:multiturn → e2e:regressions → e2e:prod（BFF 未启动时 E2E 跳过）
pnpm e2e:multiturn     # 多轮对话：19/19 通过（2026-12-10 实测基线）
pnpm e2e:regressions   # 9/9 项历史缺陷回归（2026-12-10 实测基线）
pnpm e2e:prod          # 生产构建产物验证（独立端口，13/13 项检查，2026-12-10 实测基线）
pnpm verify:mcp        # 标准 MCP 2024-11-05 JSON-RPC 2.0 stdio 握手与 4 工具验证（2026-12-22 通过）
pnpm verify:mcp-client # Scheduler → MCP Client → MCP Server → 院方 链路验证（2026-12-22 通过）
pnpm mcp:server        # 作为标准 stdio MCP Server 启动，供外部客户端挂载
pnpm rag:ab            # 45 条知识库 × 60 题 RAG A/B 评测（支持 --cache 离线复现，2026-12-10 基线）
pnpm verify:llm        # 真实网关（deepseek / deepseek-flash）4/4 通过（2026-12-10 实测）""",
)

add_callout(
    doc,
    "为什么保留 e2e:regressions",
    "这 9 项检查对应曾修掉的真实缺陷：空输入卡死、超长未截断、提示词注入、"
    "推荐过期号源、401 未自动恢复登录、余量不递减等，防止后续重构复发。",
)

add_heading(doc, "6.4 部署与运行", 2)

add_par(
    doc,
    "评审环境无需配置数据库或中间件，**双击一个批处理脚本即可启动**：",
    indent=0.74,
)

add_code_block(
    doc,
    """启动智诊通.bat
  ├─ 探测 JDK 17 与 Maven（先查 JAVA_HOME，再查 PATH）
  ├─ 启动后端 Spring Boot（H2 内存库，自动执行 schema.sql + data.sql）
  └─ 启动前端 Vite + BFF（同一端口 5173）

访问 http://localhost:5173    演示账号 demo / demo1234""",
)

add_par(
    doc,
    "环境要求：**JDK 17+**（Spring Boot 3.2 最低要求）· **Maven 3.9+**（已设 `MVN` 环境变量时优先）· "
    "**Node.js 22.22.2+**（jsdom 31 / undici 8 硬下限，`.nvmrc` 已锁定）· **pnpm 9+**。",
    indent=0.74,
    space_before=4,
)

add_par(
    doc,
    "数据层默认使用 H2 内存库，重启后自动重建并灌入演示数据，"
    "因此评审时无论怎样操作都不会把环境弄坏。同时提供 MySQL 版 DDL（`schema-mysql.sql`），"
    "已覆盖全部业务表（含对话历史、到院进度、院方凭据、推送幂等、调阅审计、医生档案与一次性摘要等），"
    "切换仅需改连接串（见 `docs/14` §4.3）。",
    indent=0.74,
    space_before=6,
)

add_heading(doc, "6.5 实测记录", 2)

add_par(doc, "以下数据均为实际运行所得，可在对应脚本中复现：", indent=0.74)

add_table(
    doc,
    ["验证项", "结果"],
    [
        ["类型、规范与构建（2026-12-25）", "`tsc -b --noEmit` 0 错误（strict），ESLint 0 errors / 0 warnings；`pnpm build` 通过（单测规模见 6.1）"],
        ["MCP 与客户端（2026-12-22）", "`verify:mcp` 通过（2024-11-05，4 工具，后端未启动时按 `unreachable` 结构化返回）；`verify:mcp-client` 通过（stdio 握手成功）"],
        ["真实模型与 E2E（2026-12-10 基线）", "`verify:llm` 4/4（`deepseek / deepseek-flash`，最新 7929ms/前次亚秒级）；`e2e:prod` 13/13；`e2e:multiturn` 19/19；`e2e:regressions` 9/9"],
        ["RAG A/B（60 题/45 档，2026-12-10 基线）", "覆盖 100.0%：BM25 R@1 75.0%/R@3 90.0%/MRR 0.817；哈希 R@1 46.7%/R@3 60.0%/MRR 0.525；RRF(k=60) R@1 66.7%/R@3 88.3%/MRR 0.758；**BM25(同义扩展)+RRF+Stage-2** R@1 **90.0%**/R@3 **96.7%**/MRR **0.931**(0.18ms)；无 Key 跳过真嵌入"],
        ["院区仿真与隐私", "`hospital-sim` 幂等与故障注入、队列 Pull/Push 幂等、410 防重放、403+`DOCTOR_DENIED` 审计、10 类标签与离线 SVG 二维码均通过"],
    ],
    widths=[3.6, 11.8],
    size=7.9,
)



# ============================================================
# 七、总结与展望
# ============================================================

add_heading(doc, "七、总结与展望", 1)

add_heading(doc, "7.1 已完成的能力", 2)

add_table(
    doc,
    ["维度", "成果"],
    [
        ["**产品完整度**", "覆盖三段完整链路：分诊 → 预约 → 导航 → 排队 → 跨院时间轴 → 报告循证解读 → 用药 → 复查 → 家庭/随访"],
        ["**AI 深度**", "五智能体、45 条 RAG、Grounded 评委、七类红线、注入清洗、MCP stdio 客户端/服务端、ONNX 脱敏"],
        ["**数据真实性**", "导航来自公开可查来源，支持 HIS 整批替换、队列 Pull/Push 幂等与 `HttpHospitalAdapter`/`hospital-sim` 联调；`/api/kb` 45 条只读"],
        ["**工程规范**", "1210 用例（前端 71 文件 1060 通过 / 5 跳过；后端 18 类 145 通过）、0 TS/ESLint 错误警告、8 套验证脚本"],
        ["**可用性**", "设计 token 与新配色、明暗双主题、三档字号、正文默认 16px/辅助 12px 下限、focus 环、统一时间轴、今日健康简报、摘要 5 条速览与打印两栏"],
        ["**隐私与接入**", "文本原文默认留本机（拍照/语音例外先脱敏）、30 天接诊收敛、`DOCTOR_DENIED` 审计、410 防重放与离线 SVG 二维码"],
    ],
    widths=[3.0, 12.4],
    size=8.1,
)

add_heading(doc, "7.2 技术路线的可延展性", 2)

add_par(
    doc,
    "系统在几处刻意保留了扩展点，使后续演进不需要重构：",
    indent=0.74,
)

add_bullet(doc, "**医院适配器为接口形式** —— Mock 实现与真实 HIS 实现遵循同一契约，替换不影响上层")
add_bullet(doc, "**生成式 UI 用组件注册表** —— 新增卡片类型只需服务端登记，前端无需发版")
add_bullet(doc, "**端侧能力双底座** —— ONNX NER 脱敏与 Service Worker 双缓存离线兜底均已落地")
add_bullet(doc, "**向量检索双轨可升级** —— 45 条知识库默认 BM25/哈希 + RRF，配 `EMBEDDING_API_KEY` 或开 `PGVECTOR_ENABLED=true` 即升级真语义检索")
add_bullet(doc, "**HIS 接口预留推送类型字段** —— 当前承载院内地点，同一契约可承载号源等数据类型")

add_heading(doc, "7.3 后续演进方向", 2)

add_table(
    doc,
    ["方向", "具体计划"],
    [
        ["**端侧槽位分类**", "端侧已落地脱敏与 SW 离线；槽位分类因轻量模型精度取舍仍留云端，后续可接微调小模型"],
        ["**真实院方商务对接**", "`HttpHospitalAdapter` 与 `hospital-sim` 已闭环，商务与资质审批后改 `baseUrl` 即切换"],
        ["**院方知识库运营**", "`/api/kb` 45 条只读浏览已开放；上传/发布仍返回 501 / code 50102（文档列表、上传、重建索引）"],
        ["**多实例与生产扩展**", "`schema-mysql.sql` 已覆盖全部业务表；多实例分布式锁/Redis 限流、端到端加密与视频模态列入演进"],
    ],
    widths=[3.2, 12.2],
    size=8.1,
)

add_heading(doc, "7.4 结语", 2)

add_callout(
    doc,
    "这个项目真正想做的事",
    "不是再做挂号入口，而是让医疗信息所有权回到患者手里：数据跟着患者走，跨院重复检查、用药冲突与指标趋势才成为可能。"
    "文本病历原文默认留在本机（拍照/语音识别先提示并脱敏）；红线不经模型、用药只读不推测、报告只给依据与草稿；"
    "端到端加密列入演进。",
    bg="F0FDFA", border="99F6E4",
)

# 附录 A 不单独起页：第七章结语之后直接接上，省下的版面留给正文


# ============================================================
# 附录 A：AI 技术说明
# ============================================================

add_heading(doc, "附录 A　AI 技术说明", 1)

add_par(
    doc,
    "本附录按官方要求，集中说明 AI 技术的**选型理由、集成方式与优化策略**。",
    indent=0.74,
)

add_heading(doc, "A.1 选型理由", 2)

add_par(doc, "核心原则：**每一环都用最适合它的工具，而不是所有事都用大模型**。", indent=0.74)

add_table(
    doc,
    ["任务", "选型", "选型理由"],
    [
        ["紧急情况识别", "确定性规则（七类含自伤/过敏性休克+分句否定守卫）", "毫秒级确定性响应（端到端实测约 0.06 秒），防「没有胸痛」误触短路"],
        ["症状槽位抽取", "大模型 + JSON 结构约束", "自由文本无法用规则穷举；结构化输出便于校验与降级"],
        ["知识问答", "45 条 RAG（同义扩展+RRF+Stage-2+`askTextStream`）+校验", "医疗回答有据可查，拦截反转结论与虚构数值"],
        ["回答质量把关", "Grounded LLM-as-Judge（`userQuery`+`evidenceSnippets`）+ 熔断", "基于证据评判，有界重试并用 `lowScoreStreak` 自动熔断"],
        ["隐私脱敏", "正则 + 端侧 ONNX 模型", "文本原文默认留本机；拍照/语音识别操作前提示并先脱敏；端侧模型兼顾覆盖率与隐私，不可用时退回正则"],
        ["报告循证解读", "`/api/report/interpret`（解析 + 词库/模型补词 + hybridSearch 来源 + 复查草稿）", "只给依据与草稿（draftOnly:true），不落库、不自动创建；无模型仍返回结构化结果"],
        ["指标与处方", "指标用规则表+参考范围；处方用正则抽取、不生成", "指标与范围关系确定，用规则更准更快；处方只读已有内容，不生成新处方 —— 合规底线"],
    ],
    widths=[2.6, 5.0, 7.8],
    size=8.0,
)

add_par(doc, "关键选择的候选方案对比：", indent=0.74, space_before=4)

add_table(
    doc,
    ["关键选择", "候选方案", "为何选它"],
    [
        ["安全判断", "全部交大模型 / 规则前置 + 模型只做生成", "红线与用药边界必须确定：规则前置，端到端约 0.06 秒，命中不经模型"],
        ["检索策略", "BM25 单路 / 哈希向量单路 / 同义扩展+RRF+Stage-2", "60 题 R@3：90.0% / 60.0% / 96.7%，且有 rerank 与接地检查"],
        ["脱敏位置", "云端脱敏 / 端侧 ONNX + 正则（失败回退正则）", "文本原文不出设备；模型不可用时规则引擎仍覆盖 7 类结构化 PII"],
        ["模型供应商", "单一厂商 / OpenAI 兼容多预设可切换", "PRESETS 覆盖 deepseek/openai/qwen/moonshot/ollama，换供应商只改配置"],
    ],
    widths=[2.2, 5.8, 7.4],
    size=7.9,
)

add_heading(doc, "A.2 集成方式", 2)

add_par(doc, "大模型接入封装在统一信封与清晰的调用链中，业务代码不直接接触供应商 SDK：", indent=0.74)

add_par(doc, "Agent 层统一走四态信封（`frontend/src/types/contract.ts`），底层大模型出口（`frontend/server/llm/client.ts`）在未配置 Key 或调用失败/超时时返回 `null`，由各 Agent 分别接管降级，不抛异常到 SSE 层：", indent=0.74)

add_code_block(
    doc,
    """// frontend/src/types/contract.ts —— 四态统一信封
export type AgentStatus = 'ok' | 'need_clarify' | 'blocked' | 'failed';
export interface AgentOutput<P = unknown> {
  status: AgentStatus;
  payload: P;
  confidence: number;        // 0-1
  evidence: EvidenceRef[];   // doc | order | record | rule
  events: AgentEvent[];
  degraded?: DegradeInfo;    // { stage, reason, fallback }
}

// frontend/server/llm/client.ts —— 底层唯一出口（不抛异常，maxRetries: 0）
//   未配置 LLM_API_KEY / 调用失败 / 超时(CALL_TIMEOUT_MS=12s) → 返回 null，由各 Agent 降级
//   调用链：设置页 → /api/llm-config → routes/chat.ts → agents/llm-impl.ts → client.ts
//   超时预算：safeRun 默认 8s；supervisor/triage/retrieval/reviewer 均 30s；scheduler 8s
//   导出函数：askObject(Zod schema, mode:'json') / askText / askTextStream / listModels / probeLlm
//   预设网关：PRESETS = { deepseek, openai, qwen, moonshot, ollama }（OpenAI 兼容协议）""",
    size=7.8,
)

add_par(
    doc,
    "环境变量为 `LLM_PROVIDER / LLM_BASE_URL / LLM_MODEL / LLM_API_KEY`，也可在设置页由用户填入；"
    "结构化输出用 `askObject` + Zod schema，JSON 模式失败或超时即返回 null，由各 Agent 分别降级；"
    "RAG、工具接入与报告解读分别见 4.4、4.5、5.5、5.7。",
    indent=0.74,
    space_before=4,
)

add_heading(doc, "A.3 优化策略", 2)

add_bullet(doc, "**结构化优先 + 失败即降级** —— 能查到的不交给模型生成，返回 JSON 经 Zod 校验；失败一次即返回 `null` 走规则兜底（`maxRetries: 0`，不重试等待）")
add_bullet(doc, "**分级降级与并发** —— 超时/坏 JSON 各有出口；Triage 分支内 `Reviewer + Scheduler` 并行，过审按句流式")
add_bullet(doc, "**上下文压缩与按需注入** —— 3 轮 `memory.window` + ≤240 字摘要；按轮次决定带档案、换话题清旧槽位（4.7）")
add_bullet(doc, "**报告只读草稿** —— 复查提醒仅作为 `draftOnly:true` 草稿展示，不自动建提醒、不落库（4.4.1）")

# ============================================================
# 附录 B：创新点说明
# ============================================================

add_heading(doc, "附录 B　创新点说明", 1)

add_par(
    doc,
    "按官方要求对照「常见做法 / 本项目做法」，分述**技术创新点**与**应用创新点**：",
    indent=0.74,
)

add_heading(doc, "B.1 技术创新点", 2)

add_heading(doc, "创新点 1：安全规则与模型调用隔离", 3)

add_point_table(
    doc,
    [
        ["常见做法", "把「是否有紧急情况」「是否越界用药」交给大模型判断，或只写在 system prompt 里"],
        ["本项目做法", "七类红线规则表（含分句否定守卫）在创建 Supervisor 依赖之前短路；Reviewer 提供规则兜底；命中即返回 emergency，单测断言 mock LLM 调用次数为 0"],
        ["技术价值", "把医疗场景最不能出错的一环从概率模型上摘出来；端到端实测约 0.06 秒，行为可用单测复现"],
    ],
    widths=[2.6, 12.8],
    size=8.1,
)

add_heading(doc, "创新点 2：受控多智能体编排与证据接地", 3)

add_point_table(
    doc,
    [
        ["常见做法", "单 prompt 包办，或让多个 Agent 自由对话、结果不可复现"],
        ["本项目做法", "Supervisor 做一次 LLM 决策后分发；Triage 分支内 Reviewer 与 Scheduler 并行；multi 并发 triage/retrieval 后按固定顺序缓冲下发；RAG 走同义扩展+混合检索+rerank+Grounded Judge，失败有规则/抽取式降级"],
        ["技术价值", "编排受控、边界清晰、可单测、可定位失败模式；每条回答带引用依据或明确降级说明"],
    ],
    widths=[2.6, 12.8],
    size=8.1,
)

add_heading(doc, "创新点 3：端侧脱敏链路与可解释生成式 UI", 3)

add_point_table(
    doc,
    [
        ["常见做法", "原文上云后统一脱敏；前端预置卡片组件，按接口 type 选择渲染"],
        ["本项目做法", "文本病历原文留浏览器 IndexedDB；正则 + 端侧 ONNX 优先在本机脱敏，拍照/语音第三方处理前提示并回本机再脱敏；服务端按白名单 `renderToString` 生成卡片 HTML，客户端只对固定事件类型注入"],
        ["技术价值", "隐私边界在代码与页面上可核对；新增卡片只改服务端；白名单与文本转义防注入"],
    ],
    widths=[2.6, 12.8],
    size=8.1,
)

add_heading(doc, "B.2 应用创新点", 2)

add_heading(doc, "创新点 4：患者自持的跨院档案层", 3)

add_point_table(
    doc,
    [
        ["常见做法", "区域健康平台由机构侧打通数据，需逐家医院谈判、改造与授权"],
        ["本项目做法", "定位官方系统之外的患者侧档案层，与医院互补而不替代；患者自愿上传形成个人副本，不接入医院数据库；文本原文默认留本机，服务端只收脱敏文本"],
        ["应用价值", "不依赖医院侧系统改造即可先形成可带走的个人档案；医院负责诊疗，产品补跨体系、跨机构的数据连续性空白"],
    ],
    widths=[2.6, 12.8],
    size=8.1,
)

add_heading(doc, "创新点 5：只提示不判断的医疗 AI 边界", 3)

add_point_table(
    doc,
    [
        ["常见做法", "给出诊断倾向、推荐具体药物或预测病程"],
        ["本项目做法", "跨院重复检查与用药冲突只提示「请医生确认」；处方只读不推测；报告解读只给术语、依据与复查草稿（`draftOnly:true`），不自动建提醒、不落库"],
        ["应用价值", "提供实质帮助的同时避开执业边界；边界由代码与测试约束，不靠模型自觉"],
    ],
    widths=[2.6, 12.8],
    size=8.1,
)

add_heading(doc, "创新点 6：院方标准化接入接口与参考实现", 3)

add_point_table(
    doc,
    [
        ["常见做法", "平台方逐家定制开发对接，每家医院一次实施，联调成本高"],
        ["本项目做法", "HMAC-SHA256 签名标准化接口（METHOD/PATH/秒级时间戳/nonce/SHA256(body)）、院区取自凭据、空清单拒绝、batchId 幂等、整批替换；提供接入文档、签名自检、`hospital-sim` 与 MCP stdio 4 工具"],
        ["应用价值", "把定制对接收敛为可验证的标准接口与参考实现；院方队列 Pull/Push 与调用审计形成闭环"],
    ],
    widths=[2.6, 12.8],
    size=8.1,
)


# ============================================================
# 保存
# ============================================================

# 页脚页码
for section in doc.sections:
    add_page_number_footer(section, "智诊通 · 患者端跨院健康档案 AI 助手 · 技术文档")

doc.save(OUT)
print(f"已生成：{OUT}")
print(f"段落数：{len(doc.paragraphs)}")
print(f"表格数：{len(doc.tables)}")
