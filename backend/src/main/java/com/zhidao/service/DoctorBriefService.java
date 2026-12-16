package com.zhidao.service;

import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.baomidou.mybatisplus.core.conditions.update.LambdaUpdateWrapper;
import com.zhidao.common.BizException;
import com.zhidao.entity.AccessAudit;
import com.zhidao.entity.BookingOrder;
import com.zhidao.entity.BriefShare;
import com.zhidao.entity.ChatMessage;
import com.zhidao.entity.MedicalRecord;
import com.zhidao.entity.PatientProfile;
import com.zhidao.mapper.AccessAuditMapper;
import com.zhidao.mapper.BookingOrderMapper;
import com.zhidao.mapper.BriefShareMapper;
import com.zhidao.mapper.ChatMessageMapper;
import com.zhidao.mapper.MedicalRecordMapper;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.util.StringUtils;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Collections;
import java.util.HexFormat;
import java.util.List;
import java.util.stream.Collectors;

/**
 * 一次性脱敏预问诊摘要服务。
 *
 * <p>安全边界：
 * <ul>
 *   <li>token 为 32 字节高熵随机数（Base64URL），数据库仅落盘 SHA-256 十六进制摘要</li>
 *   <li>单次消费采用数据库条件更新（{@code used_at IS NULL AND revoked_at IS NULL}），防并发重放</li>
 *   <li>严格脱敏输出：不含姓名、用户名、手机号、证件号、住址或原始病历图片</li>
 *   <li>每次读取（成功/过期或撤销/重放/无效）均写入 {@code access_audit}</li>
 * </ul>
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class DoctorBriefService {

    private static final SecureRandom RANDOM = new SecureRandom();
    private static final int TOKEN_BYTES = 32;
    private static final int DEFAULT_TTL_HOURS = 24;
    private static final int BOOKING_GRACE_HOURS = 6;
    private static final int RECENT_RECORD_LIMIT = 10;
    private static final String BRIEF_HOSPITAL_CODE = "BRIEF";
    private static final String BRIEF_APP_KEY = "BRIEF_ANON";

    private final BriefShareMapper briefShareMapper;
    private final BookingOrderMapper bookingMapper;
    private final MedicalRecordMapper recordMapper;
    private final ChatMessageMapper chatMapper;
    private final AccessAuditMapper auditMapper;
    private final PatientService patientService;
    private final FamilyMemberService memberService;

    /* ============================ 患者侧：签发 / 列表 / 撤销 ============================ */

    public IssuedShare issueShare(long userId, Long bookingId, String issuedIp) {
        Long memberId = memberService.resolveCurrent(userId);
        LocalDateTime now = LocalDateTime.now();
        LocalDateTime expiresAt = now.plusHours(DEFAULT_TTL_HOURS);

        if (bookingId != null) {
            BookingOrder booking = bookingMapper.selectById(bookingId);
            if (booking == null || !booking.getUserId().equals(userId)
                    || !java.util.Objects.equals(booking.getMemberId(), memberId)) {
                throw new BizException(40400, "预约单不存在");
            }
            if (booking.getVisitTime() != null) {
                LocalDateTime bookingDeadline = booking.getVisitTime().plusHours(BOOKING_GRACE_HOURS);
                if (bookingDeadline.isBefore(expiresAt)) {
                    expiresAt = bookingDeadline;
                }
            }
        }

        byte[] bytes = new byte[TOKEN_BYTES];
        RANDOM.nextBytes(bytes);
        String rawToken = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
        String tokenHash = sha256Hex(rawToken);

        BriefShare share = new BriefShare();
        share.setTokenHash(tokenHash);
        share.setUserId(userId);
        share.setMemberId(memberId);
        share.setBookingId(bookingId);
        share.setExpiresAt(expiresAt);
        share.setIssuedIp(issuedIp);
        briefShareMapper.insert(share);

        return new IssuedShare(
                share.getId(),
                rawToken,
                "/doctor/brief?token=" + rawToken,
                expiresAt);
    }

    public List<ShareItem> listShares(long userId) {
        Long memberId = memberService.resolveCurrent(userId);
        LocalDateTime now = LocalDateTime.now();
        return briefShareMapper.selectList(new LambdaQueryWrapper<BriefShare>()
                        .eq(BriefShare::getUserId, userId)
                        .isNull(memberId == null, BriefShare::getMemberId)
                        .eq(memberId != null, BriefShare::getMemberId, memberId)
                        .orderByDesc(BriefShare::getCreatedAt)
                        .orderByDesc(BriefShare::getId))
                .stream()
                .map(s -> new ShareItem(
                        s.getId(),
                        s.getBookingId(),
                        s.getExpiresAt(),
                        s.getUsedAt(),
                        s.getRevokedAt(),
                        s.getCreatedAt(),
                        statusOf(s, now)))
                .toList();
    }

    public void revokeShare(long userId, long shareId) {
        BriefShare share = briefShareMapper.selectById(shareId);
        if (share == null || !share.getUserId().equals(userId)) {
            throw new BizException(40400, "分享记录不存在");
        }
        if (share.getRevokedAt() == null) {
            share.setRevokedAt(LocalDateTime.now());
            briefShareMapper.updateById(share);
        }
    }

    /* ============================ 医生侧：一次性消费 ============================ */

    public ConsumeOutcome consumeBrief(String rawToken, String clientIp) {
        if (!StringUtils.hasText(rawToken)) {
            writeAudit(0L, AccessAudit.ACTION_BRIEF_VIEW_INVALID, List.of(), clientIp);
            return ConsumeOutcome.fail(HttpStatus.NOT_FOUND, 40402, "一次性摘要链接无效或不存在");
        }

        String tokenHash = sha256Hex(rawToken.trim());
        BriefShare share = briefShareMapper.selectOne(new LambdaQueryWrapper<BriefShare>()
                .eq(BriefShare::getTokenHash, tokenHash)
                .last("LIMIT 1"));

        if (share == null) {
            writeAudit(0L, AccessAudit.ACTION_BRIEF_VIEW_INVALID, List.of(), clientIp);
            return ConsumeOutcome.fail(HttpStatus.NOT_FOUND, 40402, "一次性摘要链接无效或不存在");
        }

        LocalDateTime now = LocalDateTime.now();
        if (share.getUsedAt() != null) {
            writeAudit(share.getUserId(), AccessAudit.ACTION_BRIEF_VIEW_REPLAY, List.of(), clientIp);
            return ConsumeOutcome.fail(HttpStatus.GONE, 41002, "该一次性摘要链接已被使用，请让患者重新生成");
        }
        if (share.getRevokedAt() != null || !share.getExpiresAt().isAfter(now)) {
            writeAudit(share.getUserId(), AccessAudit.ACTION_BRIEF_VIEW_EXPIRED, List.of(), clientIp);
            return ConsumeOutcome.fail(HttpStatus.GONE, 41001, "该一次性摘要链接已过期或已撤销，请让患者重新生成");
        }

        // 原子单次消费：并发下只有一条请求能把 used_at 从 NULL 置为当前时间
        int updated = briefShareMapper.update(null, new LambdaUpdateWrapper<BriefShare>()
                .eq(BriefShare::getId, share.getId())
                .isNull(BriefShare::getUsedAt)
                .isNull(BriefShare::getRevokedAt)
                .gt(BriefShare::getExpiresAt, now)
                .set(BriefShare::getUsedAt, now));

        if (updated == 0) {
            BriefShare latest = briefShareMapper.selectById(share.getId());
            if (latest != null && latest.getUsedAt() == null
                    && (latest.getRevokedAt() != null || !latest.getExpiresAt().isAfter(now))) {
                writeAudit(share.getUserId(), AccessAudit.ACTION_BRIEF_VIEW_EXPIRED, List.of(), clientIp);
                return ConsumeOutcome.fail(HttpStatus.GONE, 41001, "该一次性摘要链接已过期或已撤销，请让患者重新生成");
            }
            writeAudit(share.getUserId(), AccessAudit.ACTION_BRIEF_VIEW_REPLAY, List.of(), clientIp);
            return ConsumeOutcome.fail(HttpStatus.GONE, 41002, "该一次性摘要链接已被使用，请让患者重新生成");
        }

        List<MedicalRecord> records = recordMapper.selectList(new LambdaQueryWrapper<MedicalRecord>()
                .eq(MedicalRecord::getUserId, share.getUserId())
                .isNull(share.getMemberId() == null, MedicalRecord::getMemberId)
                .eq(share.getMemberId() != null, MedicalRecord::getMemberId, share.getMemberId())
                .orderByDesc(MedicalRecord::getVisitDate)
                .orderByDesc(MedicalRecord::getId)
                .last("LIMIT " + RECENT_RECORD_LIMIT));

        DoctorBriefView brief = buildDeidentifiedBrief(share.getUserId(), records, now,
                share.getMemberId());
        List<Long> recordIds = records.stream().map(MedicalRecord::getId).toList();
        writeAudit(share.getUserId(), AccessAudit.ACTION_BRIEF_VIEW_OK, recordIds, clientIp);

        return ConsumeOutcome.ok(brief);
    }

    /* ============================ 内部构造与审计 ============================ */

    private DoctorBriefView buildDeidentifiedBrief(long userId, List<MedicalRecord> records,
                                                   LocalDateTime now, Long memberId) {
        PatientProfile profile = patientService.getProfile(userId, memberId);
        List<String> allergies = nonNullList(patientService.parseJsonList(profile.getAllergyJson()));
        List<String> medications = nonNullList(patientService.parseJsonList(profile.getMedicationJson()));
        List<String> chronics = nonNullList(patientService.parseJsonList(profile.getChronicJson()));

        List<ChatMessage> sessionMessages = recentSessionMessages(userId);
        List<String> userChats = sessionMessages.stream()
                .filter(m -> ChatMessage.ROLE_USER.equals(m.getRole()))
                .map(ChatMessage::getContent)
                .filter(StringUtils::hasText)
                .map(String::trim)
                .toList();
        List<String> assistantChats = sessionMessages.stream()
                .filter(m -> ChatMessage.ROLE_ASSISTANT.equals(m.getRole()))
                .map(ChatMessage::getContent)
                .filter(StringUtils::hasText)
                .map(String::trim)
                .toList();

        String chiefComplaint = resolveChiefComplaint(userChats, records, chronics);
        String presentIllness = resolvePresentIllness(userChats, records, chronics);
        List<String> completedExams = extractCompletedExams(records);
        List<String> suggestions = buildSuggestions(assistantChats, allergies, medications, chronics);

        return new DoctorBriefView(
                chiefComplaint,
                presentIllness,
                allergies,
                medications,
                completedExams,
                suggestions,
                now.withNano(0).toString());
    }

    private List<ChatMessage> recentSessionMessages(long userId) {
        ChatMessage latest = chatMapper.selectOne(new LambdaQueryWrapper<ChatMessage>()
                .eq(ChatMessage::getUserId, userId)
                .orderByDesc(ChatMessage::getCreatedAt)
                .orderByDesc(ChatMessage::getId)
                .last("LIMIT 1"));
        if (latest == null || !StringUtils.hasText(latest.getSessionId())) {
            return List.of();
        }
        List<ChatMessage> desc = chatMapper.selectList(new LambdaQueryWrapper<ChatMessage>()
                .eq(ChatMessage::getUserId, userId)
                .eq(ChatMessage::getSessionId, latest.getSessionId())
                .orderByDesc(ChatMessage::getCreatedAt)
                .orderByDesc(ChatMessage::getId)
                .last("LIMIT 20"));
        List<ChatMessage> asc = new ArrayList<>(desc);
        Collections.reverse(asc);
        return asc;
    }

    private String resolveChiefComplaint(List<String> userChats, List<MedicalRecord> records, List<String> chronics) {
        if (!userChats.isEmpty()) {
            return clip(userChats.get(0), 120);
        }
        for (MedicalRecord r : records) {
            if (StringUtils.hasText(r.getDiagnosisBrief())) {
                return clip(r.getDiagnosisBrief().trim(), 120);
            }
        }
        if (!chronics.isEmpty()) {
            return "既往慢病随访：" + String.join("、", chronics);
        }
        return "";
    }

    private String resolvePresentIllness(List<String> userChats, List<MedicalRecord> records, List<String> chronics) {
        if (!userChats.isEmpty()) {
            return clip(userChats.stream().limit(3).collect(Collectors.joining("；")), 300);
        }
        List<String> parts = new ArrayList<>();
        if (!chronics.isEmpty()) {
            parts.add("既往慢病：" + String.join("、", chronics));
        }
        if (!records.isEmpty()) {
            String recent = records.stream()
                    .limit(3)
                    .map(r -> {
                        String dept = StringUtils.hasText(r.getDepartment()) ? r.getDepartment() : "门诊";
                        String diag = StringUtils.hasText(r.getDiagnosisBrief()) ? r.getDiagnosisBrief() : "就诊记录";
                        return r.getVisitDate() + " " + dept + "（" + diag + "）";
                    })
                    .collect(Collectors.joining("；"));
            parts.add("近期跨院就诊：" + recent);
        }
        return clip(String.join("。", parts), 300);
    }

    private List<String> extractCompletedExams(List<MedicalRecord> records) {
        List<String> items = new ArrayList<>();
        for (MedicalRecord r : records) {
            String examName = extractExamName(r.getOcrText());
            String summary = StringUtils.hasText(examName)
                    ? examName
                    : (StringUtils.hasText(r.getDiagnosisBrief()) ? r.getDiagnosisBrief().trim() : "");
            if (!StringUtils.hasText(summary)) {
                continue;
            }
            String entry = (r.getVisitDate() != null ? r.getVisitDate() + " " : "")
                    + (StringUtils.hasText(r.getDepartment()) ? r.getDepartment() + " · " : "")
                    + clip(summary, 60);
            if (!items.contains(entry)) {
                items.add(entry);
            }
        }
        return items;
    }

    private static String extractExamName(String ocrText) {
        if (!StringUtils.hasText(ocrText)) {
            return null;
        }
        for (String line : ocrText.split("\\R")) {
            String trimmed = line.trim();
            if (trimmed.startsWith("检查名称：") || trimmed.startsWith("检查名称:")) {
                return trimmed.substring(5).trim();
            }
        }
        return null;
    }

    private List<String> buildSuggestions(List<String> assistantChats, List<String> allergies,
                                          List<String> medications, List<String> chronics) {
        List<String> list = new ArrayList<>();
        if (!assistantChats.isEmpty()) {
            String last = clip(assistantChats.get(assistantChats.size() - 1), 160);
            list.add(last.contains("非诊断") ? last : last + "（仅供参考，非诊断结论）");
        }
        if (!allergies.isEmpty()) {
            list.add("患者记录存在过敏史：" + String.join("、", allergies) + "，开具处方前请核对（仅供就诊参考，非诊断结论）");
        }
        if (medications.size() >= 2) {
            list.add("患者汇总跨院在用药共 " + medications.size() + " 种，请确认能否同服（仅供就诊参考，非诊断结论）");
        } else if (!chronics.isEmpty() && list.isEmpty()) {
            list.add("患者登记有慢病管理需求，建议结合近期化验结果评估复查计划（仅供就诊参考，非诊断结论）");
        }
        return list;
    }

    private void writeAudit(long userId, String action, List<Long> recordIds, String clientIp) {
        try {
            AccessAudit audit = new AccessAudit();
            audit.setUserId(userId);
            audit.setDoctorId(null);
            audit.setHospitalCode(BRIEF_HOSPITAL_CODE);
            audit.setAppKey(BRIEF_APP_KEY);
            audit.setAction(action);
            audit.setVisitDate(LocalDate.now());
            List<Long> ids = recordIds == null ? List.of() : recordIds;
            audit.setItemCount(ids.size());
            audit.setRecordIds(ids.isEmpty() ? null : joinIds(ids));
            audit.setArchived(false);
            audit.setClientIp(clientIp);
            auditMapper.insert(audit);
        } catch (RuntimeException e) {
            log.error("[doctor-brief] 写入审计失败 userId={} action={}", userId, action, e);
        }
    }

    private static String statusOf(BriefShare s, LocalDateTime now) {
        if (s.getUsedAt() != null) {
            return "USED";
        }
        if (s.getRevokedAt() != null) {
            return "REVOKED";
        }
        if (!s.getExpiresAt().isAfter(now)) {
            return "EXPIRED";
        }
        return "ACTIVE";
    }

    private static List<String> nonNullList(List<String> list) {
        return list == null ? List.of() : list;
    }

    private static String clip(String s, int maxLen) {
        if (s == null) {
            return "";
        }
        String normalized = s.replaceAll("\\s+", " ").trim();
        return normalized.length() <= maxLen ? normalized : normalized.substring(0, maxLen) + "…";
    }

    private static String joinIds(List<Long> ids) {
        StringBuilder sb = new StringBuilder();
        for (Long id : ids) {
            if (!sb.isEmpty()) {
                sb.append(',');
            }
            sb.append(id);
            if (sb.length() > 900) {
                break;
            }
        }
        return sb.toString();
    }

    public static String sha256Hex(String input) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] digest = md.digest(input.getBytes(StandardCharsets.UTF_8));
            return HexFormat.of().formatHex(digest);
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 unavailable", e);
        }
    }

    /* ============================ 返回结构 ============================ */

    public record IssuedShare(
            Long id,
            String token,
            String sharePath,
            LocalDateTime expiresAt
    ) {
    }

    public record ShareItem(
            Long id,
            Long bookingId,
            LocalDateTime expiresAt,
            LocalDateTime usedAt,
            LocalDateTime revokedAt,
            LocalDateTime createdAt,
            String status
    ) {
    }

    public record DoctorBriefView(
            String chiefComplaint,
            String presentIllness,
            List<String> allergies,
            List<String> medications,
            List<String> completedExams,
            List<String> suggestions,
            String generatedAt
    ) {
    }

    public record ConsumeOutcome(
            HttpStatus status,
            int code,
            String message,
            DoctorBriefView brief
    ) {
        static ConsumeOutcome ok(DoctorBriefView brief) {
            return new ConsumeOutcome(HttpStatus.OK, 0, "ok", brief);
        }

        static ConsumeOutcome fail(HttpStatus status, int code, String message) {
            return new ConsumeOutcome(status, code, message, null);
        }
    }
}
