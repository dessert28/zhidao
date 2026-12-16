-- ============================================================
-- 智诊通 · 业务库 schema（MySQL 8 专用）
-- 依据：docs/09-数据模型.md
--
-- 为什么不能直接用 schema.sql：
--   schema.sql 是 H2 语法（虽然标注"兼容 MySQL"），但几处细节在 MySQL 下会失败：
--     · reminder_task.detail 等字段的 TEXT/DEFAULT 组合
--     · MySQL 8 里 TIMESTAMP 的自动更新语义与 H2 不同
--     · H2 允许 CREATE INDEX IF NOT EXISTS，MySQL 不接受这个写法
--       （MySQL 要用 ALTER TABLE ... ADD INDEX，或者先判断存在性）
--   所以单独一份，宁可多一个文件，也不要"看起来兼容"的隐式失败。
--
-- 三条硬约束与 schema.sql 完全一致（这是产品级约束，与数据库无关）：
--   ① 原文不进库：medical_record.ocr_text 存的是脱敏后文本
--   ② 逻辑删除统一用 deleted
--   ③ 跨院一律用 hospital_code，不建外键
-- ============================================================

SET NAMES utf8mb4;

-- sys_notice 放最前：它不引用任何表，先删它不会遇到"还有表依赖"的问题
DROP TABLE IF EXISTS brief_share;
DROP TABLE IF EXISTS doctor_profile;
DROP TABLE IF EXISTS access_audit;
DROP TABLE IF EXISTS access_preference;
DROP TABLE IF EXISTS patient_binding;
DROP TABLE IF EXISTS his_push_batch;
DROP TABLE IF EXISTS hospital_credential;
DROP TABLE IF EXISTS visit_step_progress;
DROP TABLE IF EXISTS chat_message;
DROP TABLE IF EXISTS sys_notice;
DROP TABLE IF EXISTS sys_admin_hospital;
DROP TABLE IF EXISTS reminder_task;
DROP TABLE IF EXISTS booking_order;
DROP TABLE IF EXISTS medical_record;
DROP TABLE IF EXISTS patient_profile;
DROP TABLE IF EXISTS hospital;
DROP TABLE IF EXISTS sys_user;

-- ---------------- 用户 ----------------
CREATE TABLE sys_user (
  id            BIGINT AUTO_INCREMENT PRIMARY KEY,
  username      VARCHAR(64)  NOT NULL COMMENT '登录名，手机号即登录名',
  display_name  VARCHAR(64)           COMMENT '展示名（注册填的姓名），不做身份核验',
  password_hash VARCHAR(100) NOT NULL COMMENT 'bcrypt，绝不明文',
  recovery_hash VARCHAR(100)          COMMENT '恢复码，也是 bcrypt',
  role          VARCHAR(20)  NOT NULL DEFAULT 'PATIENT',
  enabled       TINYINT(1)   NOT NULL DEFAULT 1,
  created_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  deleted       TINYINT(1)   NOT NULL DEFAULT 0,
  UNIQUE KEY uk_user_username (username)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='认证主体。手机号即登录名；不收身份证、不做真实身份核验';

-- ---------------- 院区 ----------------
CREATE TABLE hospital (
  id            BIGINT AUTO_INCREMENT PRIMARY KEY,
  hospital_code VARCHAR(32)  NOT NULL COMMENT '对外标识，跨表引用只用它',
  name          VARCHAR(128) NOT NULL,
  level         VARCHAR(32)           COMMENT '三甲 / 二甲',
  city          VARCHAR(64),
  adapter_type  VARCHAR(32)  NOT NULL DEFAULT 'MOCK' COMMENT 'MOCK / HL7 / FHIR',
  enabled       TINYINT(1)   NOT NULL DEFAULT 1,
  created_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  deleted       TINYINT(1)   NOT NULL DEFAULT 0,
  UNIQUE KEY uk_hospital_code (hospital_code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='院区。外部系统，不建外键';

-- ---------------- 管理员院区范围 ----------------
-- 空绑定 = 平台管理员（可看全部院区）；有绑定 = 院区管理员（只能看绑定的院区）。
CREATE TABLE sys_admin_hospital (
  id            BIGINT AUTO_INCREMENT PRIMARY KEY,
  admin_user_id BIGINT       NOT NULL COMMENT '管理员 user_id',
  hospital_code VARCHAR(32)  NOT NULL COMMENT '允许管理的院区编码',
  created_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uk_admin_hospital (admin_user_id, hospital_code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='管理员与院区的范围绑定';

-- ---------------- 患者档案 ----------------
-- 刻意不存：真名 / 身份证 / 手机号 / 住址
CREATE TABLE patient_profile (
  id            BIGINT AUTO_INCREMENT PRIMARY KEY,
  user_id       BIGINT       NOT NULL,
  birth_year    INT                   COMMENT '只存年份',
  gender        VARCHAR(10),
  allergy_json  VARCHAR(2000) NOT NULL DEFAULT '[]',
  chronic_json  VARCHAR(2000) NOT NULL DEFAULT '[]',
  -- 在用的药（跨院处方汇总）。为什么单独一列而不是并进 chronic_json：
  -- 用药冲突检测要按药名精确匹配，和慢病混在一起还得先拆
  medication_json VARCHAR(2000) NOT NULL DEFAULT '[]',
  created_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  deleted       TINYINT(1)   NOT NULL DEFAULT 0,
  UNIQUE KEY uk_profile_user (user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='患者档案。过敏与慢病用 JSON，永远整份读写';

-- ---------------- 就诊记录 ----------------
CREATE TABLE medical_record (
  id              BIGINT AUTO_INCREMENT PRIMARY KEY,
  user_id         BIGINT       NOT NULL,
  hospital_code   VARCHAR(32)  NOT NULL COMMENT '跨院标识，非外键',
  visit_date      DATE         NOT NULL,
  department      VARCHAR(64),
  diagnosis_brief VARCHAR(500)          COMMENT '脱敏后的诊断摘要',
  member_id       BIGINT                COMMENT 'NULL=本人；非空=家庭成员 id',
  ocr_text        TEXT                  COMMENT '脱敏后文本；原文不落库',
  file_name       VARCHAR(255),
  file_size       BIGINT,
  source          VARCHAR(20)  NOT NULL DEFAULT 'UPLOAD' COMMENT 'UPLOAD / MANUAL',
  created_at      TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  deleted         TINYINT(1)   NOT NULL DEFAULT 0,
  KEY idx_record_user_date (user_id, visit_date),
  KEY idx_record_user_hospital (user_id, hospital_code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='就诊记录。ocr_text 是脱敏后的，不是原文';

-- ---------------- 预约单 ----------------
CREATE TABLE booking_order (
  id                BIGINT AUTO_INCREMENT PRIMARY KEY,
  user_id           BIGINT       NOT NULL,
  member_id         BIGINT                COMMENT 'NULL=本人；非空=家庭成员 id',
  hospital_code     VARCHAR(32)  NOT NULL,
  department        VARCHAR(64)  NOT NULL,
  visit_time        DATETIME     NOT NULL,
  status            VARCHAR(20)  NOT NULL DEFAULT 'CREATED'
                    COMMENT 'CREATED -> CONFIRMED -> COMPLETED，任一状态可 -> CANCELLED',
  external_order_no VARCHAR(64)           COMMENT '对方系统单号，Mock 阶段为空',
  remark            VARCHAR(500),
  checkin_at        DATETIME              COMMENT '本地签到时间；不代表院方侧已报到',
  doctor_id         BIGINT                COMMENT '接诊医生 user_id',
  version           INT          NOT NULL DEFAULT 0 COMMENT '乐观锁版本',
  created_at        TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at        TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  deleted           TINYINT(1)   NOT NULL DEFAULT 0,
  KEY idx_booking_user (user_id, visit_time),
  KEY idx_booking_status (status, visit_time)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='预约单。状态迁移由 Service 校验，不依赖数据库约束';

-- ---------------- 提醒任务 ----------------
CREATE TABLE reminder_task (
  id          BIGINT AUTO_INCREMENT PRIMARY KEY,
  user_id     BIGINT       NOT NULL,
  member_id   BIGINT                COMMENT 'NULL=本人；非空=家庭成员 id',
  ref_type    VARCHAR(20)  NOT NULL COMMENT 'BOOKING / RECORD / PLAN',
  ref_id      BIGINT                COMMENT '可能为空，表示不挂具体单据',
  title       VARCHAR(200) NOT NULL,
  detail      VARCHAR(1000),
  reason      VARCHAR(500)          COMMENT '为什么提醒（可解释性）',
  -- 幂等键：规则名|关联类型|关联id|判别串
  -- 引擎每 5 分钟扫一次，同一份数据跑一万次也只能落一条，靠的就是这列
  dedupe_key  VARCHAR(200),
  due_at      DATETIME     NOT NULL,
  status      VARCHAR(20)  NOT NULL DEFAULT 'PENDING',
  sent_at     TIMESTAMP    NULL,
  created_at  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  deleted     TINYINT(1)   NOT NULL DEFAULT 0,
  KEY idx_reminder_due (status, due_at),
  KEY idx_reminder_user (user_id, due_at),
  -- 唯一的是「用户 + 幂等键」，不是全局唯一：两个患者各有一条"明天禁食"很正常。
  -- NULL 不参与唯一约束，所以手工录入的提醒（dedupe_key 为空）不受影响。
  UNIQUE KEY uk_reminder_dedupe (user_id, dedupe_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='提醒任务。reason 字段是这张表的灵魂';

-- ============================================================
-- 院内地点与服务点（与 schema.sql 的 hospital_place 一一对应）
-- ============================================================
CREATE TABLE IF NOT EXISTS hospital_place (
  id            BIGINT AUTO_INCREMENT PRIMARY KEY,
  hospital_code VARCHAR(32)  NOT NULL COMMENT '院区标识',
  place_type    VARCHAR(20)  NOT NULL COMMENT 'REGISTER/LAB/CLINIC/EXAM/PHARMACY/CASHIER/REPORT/OTHER',
  department    VARCHAR(64)           COMMENT '为 NULL 表示与科室无关',
  name          VARCHAR(128) NOT NULL,
  building      VARCHAR(64),
  floor         VARCHAR(20),
  directions    VARCHAR(500)          COMMENT '口语化指引，不是坐标',
  open_hours    VARCHAR(200),
  est_minutes   INT                   COMMENT '处理时长（分钟）',
  sort_order    INT          NOT NULL DEFAULT 100,
  data_quality  VARCHAR(20)  NOT NULL DEFAULT 'SAMPLE' COMMENT 'REAL 院方提供 / SAMPLE 示意',
  created_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  deleted       TINYINT(1)   NOT NULL DEFAULT 0,
  KEY idx_place_lookup (hospital_code, place_type, department)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='院内地点。data_quality 区分院方真实数据与演示示意数据';

-- ============================================================
-- 系统公告（与 schema.sql 的 sys_notice 一一对应）
--
-- status 与 published_at 分开：草稿没有发布时间，已发布公告撤回后
-- 再发布时不该丢历史时间。患者端按 published_at <= now 过滤，
-- 因此不能合并成一个字段。
-- ============================================================
CREATE TABLE IF NOT EXISTS sys_notice (
  id            BIGINT AUTO_INCREMENT PRIMARY KEY,
  title         VARCHAR(200) NOT NULL,
  content       TEXT         NOT NULL COMMENT '正文，课设阶段按纯文本渲染',
  level         VARCHAR(20)  NOT NULL DEFAULT 'INFO' COMMENT 'INFO 通知 / WARN 提醒 / URGENT 紧急',
  pinned        TINYINT(1)   NOT NULL DEFAULT 0 COMMENT '置顶；排序优先于发布时间',
  status        VARCHAR(20)  NOT NULL DEFAULT 'DRAFT' COMMENT 'PUBLISHED / DRAFT',
  hospital_code VARCHAR(32)           COMMENT 'NULL=全院公告；非空=仅该院区患者可见',
  published_at  DATETIME              COMMENT 'null 表示尚未发布',
  created_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  deleted       TINYINT(1)   NOT NULL DEFAULT 0,
  KEY idx_notice_published (status, published_at),
  KEY idx_notice_hospital (hospital_code, status, published_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='系统公告。草稿只对管理端可见';

-- ---------------- 患者用药计划 ----------------
CREATE TABLE medication_plan (
  id         BIGINT AUTO_INCREMENT PRIMARY KEY,
  user_id    BIGINT       NOT NULL,
  member_id  BIGINT                COMMENT 'NULL=本人；非空=家庭成员 id',
  drug_name  VARCHAR(128) NOT NULL,
  dose       VARCHAR(64),
  times      VARCHAR(200) NOT NULL COMMENT 'HH:mm 逗号分隔',
  start_date DATE,
  end_date   DATE,
  enabled    TINYINT(1)   NOT NULL DEFAULT 1,
  created_at TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  deleted    TINYINT(1)   NOT NULL DEFAULT 0,
  KEY idx_med_plan_user (user_id, enabled)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='患者用药计划（每日服药提醒）';

-- ---------------- 医患随访与消息 ----------------
CREATE TABLE follow_up_plan (
  id              BIGINT AUTO_INCREMENT PRIMARY KEY,
  doctor_user_id  BIGINT       NOT NULL,
  patient_user_id BIGINT       NOT NULL,
  title           VARCHAR(200) NOT NULL,
  content         VARCHAR(2000),
  due_date        DATE,
  status          VARCHAR(20)  NOT NULL DEFAULT 'ACTIVE',
  created_at      TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  deleted         TINYINT(1)   NOT NULL DEFAULT 0,
  KEY idx_followup_doctor_patient (doctor_user_id, patient_user_id),
  KEY idx_followup_patient (patient_user_id, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='医生随访计划';

CREATE TABLE care_message (
  id               BIGINT AUTO_INCREMENT PRIMARY KEY,
  sender_user_id   BIGINT        NOT NULL,
  receiver_user_id BIGINT        NOT NULL,
  content          VARCHAR(2000) NOT NULL,
  read_at          TIMESTAMP,
  created_at       TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  deleted          TINYINT(1)    NOT NULL DEFAULT 0,
  KEY idx_care_msg_pair (sender_user_id, receiver_user_id, created_at),
  KEY idx_care_msg_receiver (receiver_user_id, read_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='医患消息';

-- ---------------- 医生排班 / 号源容量 ----------------
CREATE TABLE doctor_schedule (
  id             BIGINT AUTO_INCREMENT PRIMARY KEY,
  doctor_user_id BIGINT       NOT NULL,
  hospital_code  VARCHAR(32)  NOT NULL,
  department     VARCHAR(64)  NOT NULL,
  work_date      DATE         NOT NULL,
  start_time     VARCHAR(5)   NOT NULL COMMENT 'HH:mm',
  end_time       VARCHAR(5)   NOT NULL COMMENT 'HH:mm，不含端点',
  capacity       INT          NOT NULL DEFAULT 3 COMMENT '每 30 分钟时段容量',
  enabled        TINYINT(1)   NOT NULL DEFAULT 1,
  created_at     TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at     TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  deleted        TINYINT(1)   NOT NULL DEFAULT 0,
  KEY idx_schedule_lookup (hospital_code, department, work_date, enabled)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='医生排班与号源容量（覆盖适配器默认号表）';

-- ---------------- 院方队列/叫号最近快照 ----------------
CREATE TABLE booking_queue_state (
  id                BIGINT AUTO_INCREMENT PRIMARY KEY,
  external_order_no VARCHAR(64)  NOT NULL,
  hospital_code     VARCHAR(32)  NOT NULL,
  department        VARCHAR(64),
  queue_no          VARCHAR(32),
  pickup_code       VARCHAR(32),
  state             VARCHAR(20)  NOT NULL DEFAULT 'WAITING',
  current_called_no VARCHAR(32),
  ahead_count       INT,
  wait_minutes      INT,
  room              VARCHAR(128),
  source            VARCHAR(16)  NOT NULL DEFAULT 'HIS',
  reported_at       TIMESTAMP,
  created_at        TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at        TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uk_queue_state_order (hospital_code, external_order_no)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='院方队列/叫号最近快照（Pull/Push 写入）';

-- ---------------- 患者自测指标 ----------------
CREATE TABLE self_metric (
  id          BIGINT AUTO_INCREMENT PRIMARY KEY,
  user_id     BIGINT       NOT NULL,
  member_id   BIGINT,
  metric_type VARCHAR(20)  NOT NULL COMMENT 'BP / GLUCOSE / WEIGHT / TEMP',
  value1      DOUBLE       NOT NULL,
  value2      DOUBLE,
  unit        VARCHAR(20),
  measured_at DATE         NOT NULL,
  note        VARCHAR(200),
  created_at  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  deleted     TINYINT(1)   NOT NULL DEFAULT 0,
  KEY idx_self_metric_user (user_id, member_id, measured_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='患者自测指标（血压/血糖/体重/体温）';

-- ---------------- 随访反馈 ----------------
CREATE TABLE follow_up_feedback (
  id                   BIGINT AUTO_INCREMENT PRIMARY KEY,
  plan_id              BIGINT       NOT NULL,
  patient_user_id      BIGINT       NOT NULL,
  doctor_user_id       BIGINT       NOT NULL,
  member_id            BIGINT,
  symptom_change       VARCHAR(20)  NOT NULL COMMENT 'BETTER / SAME / WORSE',
  symptom_note         VARCHAR(1000),
  medication_adherence VARCHAR(20)  COMMENT 'REGULAR / OCCASIONAL_MISSED / NOT_TAKING / NO_MEDICATION',
  medication_note      VARCHAR(500),
  rechecked            TINYINT(1)   NOT NULL DEFAULT 0,
  rechecked_date       DATE,
  metric_snapshot      VARCHAR(1000),
  note                 VARCHAR(1000),
  created_at           TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  deleted              TINYINT(1)   NOT NULL DEFAULT 0,
  KEY idx_followup_feedback_plan (plan_id, created_at),
  KEY idx_followup_feedback_doctor (doctor_user_id, patient_user_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='随访反馈（患者回填，医生端生成摘要）';

-- ---------------- 家庭成员 / 代管档案 ----------------
CREATE TABLE family_member (
  id               BIGINT AUTO_INCREMENT PRIMARY KEY,
  owner_user_id    BIGINT       NOT NULL,
  name             VARCHAR(64)  NOT NULL,
  relation         VARCHAR(20),
  birth_year       INT,
  gender           VARCHAR(10),
  allergy_json     VARCHAR(2000) NOT NULL DEFAULT '[]',
  chronic_json     VARCHAR(2000) NOT NULL DEFAULT '[]',
  medication_json  VARCHAR(2000) NOT NULL DEFAULT '[]',
  created_at       TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at       TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  deleted          TINYINT(1)   NOT NULL DEFAULT 0,
  KEY idx_family_owner (owner_user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='家庭成员 / 代管档案';

-- ============================================================
-- 以下表与 schema-chat / schema-visit / schema-his / schema-access 一一对应。
-- 之前这些表只在 H2 脚本里创建，切 mysql profile 会直接缺表 —— 补在这里，
-- 使 schema-mysql.sql 成为 MySQL 的完整建库脚本。
-- ============================================================

-- ---------------- 问诊对话留痕 ----------------
CREATE TABLE chat_message (
  id          BIGINT AUTO_INCREMENT PRIMARY KEY,
  user_id     BIGINT      NOT NULL COMMENT '归属患者；查询必须带，防越权',
  session_id  VARCHAR(64) NOT NULL COMMENT '前端生成的会话标识',
  turn_id     VARCHAR(64)          COMMENT '一问一答配对键',
  role        VARCHAR(16) NOT NULL COMMENT 'user / assistant',
  content     TEXT        NOT NULL COMMENT '脱敏后的文本；原文不落库',
  created_at  DATETIME,
  deleted     TINYINT(1)  NOT NULL DEFAULT 0,
  KEY idx_chat_user_session (user_id, session_id, created_at),
  KEY idx_chat_user_time (user_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='问诊对话留痕（脱敏文本）';

-- ---------------- 就诊流程进度 ----------------
CREATE TABLE visit_step_progress (
  id            BIGINT AUTO_INCREMENT PRIMARY KEY,
  user_id       BIGINT       NOT NULL COMMENT '归属患者',
  booking_id    BIGINT       NOT NULL COMMENT '预约单 id',
  nav_key       VARCHAR(96)  NOT NULL COMMENT '阶段编码或 阶段:科室',
  state         VARCHAR(16)  NOT NULL COMMENT 'DONE / SKIPPED',
  done_at       TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  deleted       TINYINT(1)   NOT NULL DEFAULT 0,
  UNIQUE KEY uk_visit_step (user_id, booking_id, nav_key),
  KEY idx_visit_step_booking (booking_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='患者自报的院内流程进度';

-- ---------------- 院方接入凭据 ----------------
CREATE TABLE hospital_credential (
  id            BIGINT AUTO_INCREMENT PRIMARY KEY,
  hospital_code VARCHAR(32)  NOT NULL,
  app_key       VARCHAR(64)  NOT NULL,
  app_secret    VARCHAR(128) NOT NULL,
  label         VARCHAR(64),
  contact       VARCHAR(128),
  enabled       TINYINT(1)   NOT NULL DEFAULT 1,
  last_used_at  TIMESTAMP,
  created_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  deleted       TINYINT(1)   NOT NULL DEFAULT 0,
  UNIQUE KEY uk_credential_appkey (app_key),
  KEY idx_credential_hospital (hospital_code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='院方 HMAC 接入凭据';

-- ---------------- 院方推送幂等记录 ----------------
CREATE TABLE his_push_batch (
  id            BIGINT AUTO_INCREMENT PRIMARY KEY,
  hospital_code VARCHAR(32)  NOT NULL,
  batch_id      VARCHAR(128) NOT NULL,
  push_type     VARCHAR(20)  NOT NULL DEFAULT 'PLACES',
  item_count    INT          NOT NULL DEFAULT 0,
  applied_count INT          NOT NULL DEFAULT 0,
  result        VARCHAR(20)  NOT NULL DEFAULT 'APPLIED',
  message       VARCHAR(500),
  created_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uk_push_batch (hospital_code, batch_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='院方推送批次幂等表';

-- ---------------- 患者与院方绑定 ----------------
CREATE TABLE patient_binding (
  id            BIGINT AUTO_INCREMENT PRIMARY KEY,
  user_id       BIGINT       NOT NULL,
  hospital_code VARCHAR(32)  NOT NULL,
  match_code    VARCHAR(32)  NOT NULL,
  enabled       TINYINT(1)   NOT NULL DEFAULT 1,
  created_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  deleted       TINYINT(1)   NOT NULL DEFAULT 0,
  UNIQUE KEY uk_binding_code (match_code),
  KEY idx_binding_hospital (hospital_code, user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='患者院方绑定（一次性匹配码）';

-- ---------------- 调阅授权偏好 ----------------
CREATE TABLE access_preference (
  id            BIGINT AUTO_INCREMENT PRIMARY KEY,
  user_id       BIGINT       NOT NULL,
  auto_grant    TINYINT(1)   NOT NULL DEFAULT 1,
  created_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uk_access_pref_user (user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='患者是否允许就诊期间自动授权院方调阅';

-- ---------------- 调阅审计 ----------------
CREATE TABLE access_audit (
  id            BIGINT AUTO_INCREMENT PRIMARY KEY,
  user_id       BIGINT       NOT NULL COMMENT '被查阅的患者',
  hospital_code VARCHAR(32)  NOT NULL,
  app_key       VARCHAR(64)  NOT NULL,
  action        VARCHAR(32)  NOT NULL,
  visit_date    DATE,
  record_ids    VARCHAR(1000),
  item_count    INT          NOT NULL DEFAULT 0,
  archived      TINYINT(1)   NOT NULL DEFAULT 0,
  client_ip     VARCHAR(64),
  doctor_id     BIGINT,
  created_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_audit_user_time (user_id, created_at),
  KEY idx_audit_hospital_time (hospital_code, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='院方/医生调阅审计';

-- ---------------- 医生档案 ----------------
CREATE TABLE doctor_profile (
  id            BIGINT AUTO_INCREMENT PRIMARY KEY,
  user_id       BIGINT       NOT NULL,
  hospital_code VARCHAR(32)  NOT NULL,
  department    VARCHAR(64)  NOT NULL,
  title         VARCHAR(64),
  created_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uk_doctor_profile_user (user_id),
  KEY idx_doctor_hospital (hospital_code, department)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='医生与院区/科室绑定';

-- ---------------- 一次性预问诊摘要分享 ----------------
CREATE TABLE brief_share (
  id         BIGINT AUTO_INCREMENT PRIMARY KEY,
  token_hash VARCHAR(64)  NOT NULL,
  user_id    BIGINT       NOT NULL,
  member_id  BIGINT                COMMENT 'NULL=本人；非空=家庭成员 id',
  booking_id BIGINT,
  expires_at TIMESTAMP    NOT NULL,
  used_at    TIMESTAMP,
  revoked_at TIMESTAMP,
  issued_ip  VARCHAR(64),
  created_at TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uk_brief_share_token (token_hash),
  KEY idx_brief_share_user (user_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='医生一次性摘要分享令牌（只存 SHA-256）';
