package com.zhidao.service;

import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.baomidou.mybatisplus.extension.plugins.pagination.Page;
import com.zhidao.common.BizException;
import com.zhidao.common.PageResult;
import com.zhidao.entity.AccessAudit;
import com.zhidao.entity.BookingOrder;
import com.zhidao.entity.DoctorProfile;
import com.zhidao.entity.MedicalRecord;
import com.zhidao.entity.PatientProfile;
import com.zhidao.entity.SysUser;
import com.zhidao.mapper.AccessAuditMapper;
import com.zhidao.mapper.BookingOrderMapper;
import com.zhidao.mapper.DoctorProfileMapper;
import com.zhidao.mapper.MedicalRecordMapper;
import com.zhidao.mapper.SysUserMapper;
import com.zhidao.dto.DoctorNoteRequest;
import com.zhidao.vo.DoctorPatientView;
import com.zhidao.vo.DoctorQueueItem;
import com.zhidao.vo.DoctorRecordView;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.stereotype.Service;
import org.springframework.util.StringUtils;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;

/**
 * 医生工作台的患者列表与详情。
 *
 * <p>这与 {@code /api/doctor/brief/**} 是<b>两条不同的路</b>：
 * <ul>
 *   <li>brief 是一次性 token 的免登录链接，给"医生在自己电脑上快速看一眼
 *       预问诊摘要"用，范围极小、会过期</li>
 *   <li>这里需要医生账号（JWT + ROLE_DOCTOR），并按 30 天接诊窗口收敛名下患者，
 *       每次查阅详情写入 {@code DOCTOR_VIEW} 审计日志</li>
 * </ul>
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class DoctorPatientService {

    private static final String PATIENT = "PATIENT";
    private static final String ROLE_DOCTOR = "ROLE_DOCTOR";
    private static final String ROLE_ADMIN = "ROLE_ADMIN";
    private static final long MAX_PAGE_SIZE = 100;
    private static final int RECENT_LIMIT = 10;
    private static final int WINDOW_DAYS = 30;

    private final SysUserMapper userMapper;
    private final MedicalRecordMapper recordMapper;
    private final BookingOrderMapper bookingMapper;
    private final DoctorProfileMapper doctorProfileMapper;
    private final AccessAuditMapper auditMapper;

    /** 复用患者侧服务做档案 JSON 解析与年龄推算，避免两套口径各算一遍 */
    private final PatientService patientService;

    public PageResult<DoctorPatientView> page(String keyword, long page, long size) {
        long safePage = Math.max(1, page);
        long safeSize = Math.min(MAX_PAGE_SIZE, Math.max(1, size));

        CallerContext caller = currentCaller();

        LambdaQueryWrapper<SysUser> qw = new LambdaQueryWrapper<SysUser>()
                .select(SysUser::getId, SysUser::getUsername, SysUser::getDisplayName)
                .eq(SysUser::getRole, PATIENT);

        if (caller.isScopedDoctor()) {
            if (caller.userId() == null) {
                return PageResult.of(List.of(), 0, safePage, safeSize);
            }
            List<Long> authorizedUserIds = authorizedPatientIds(caller.userId());
            if (authorizedUserIds.isEmpty()) {
                return PageResult.of(List.of(), 0, safePage, safeSize);
            }
            qw.in(SysUser::getId, authorizedUserIds);
        }

        if (StringUtils.hasText(keyword)) {
            String kw = keyword.trim();
            qw.and(w -> w.like(SysUser::getDisplayName, kw)
                    .or().like(SysUser::getUsername, kw));
        }
        qw.orderByDesc(SysUser::getId);

        Page<SysUser> result = userMapper.selectPage(new Page<>(safePage, safeSize), qw);
        List<DoctorPatientView> records = result.getRecords().stream()
                .map(u -> build(u, null, null))
                .toList();
        return PageResult.of(records, result.getTotal(), safePage, safeSize);
    }

    public DoctorPatientView detail(long userId) {
        return detail(userId, null);
    }

    public DoctorPatientView detail(long userId, String clientIp) {
        SysUser u = userMapper.selectById(userId);
        // 不是 PATIENT 也按 404 处理，不返回 403，避免枚举管理员或不存在的账号
        if (u == null || !PATIENT.equals(u.getRole())) {
            throw new BizException(40401, "患者不存在");
        }

        CallerContext caller = currentCaller();
        if (caller.isScopedDoctor()) {
            if (caller.userId() == null || !hasActiveWindow(caller.userId(), userId)) {
                recordDoctorDeniedAudit(caller, userId, clientIp);
                throw new BizException(40301, "无权查阅非本人接诊窗口内的患者档案");
            }
        }

        List<DoctorPatientView.RecordItem> records = recordMapper.selectList(
                        new LambdaQueryWrapper<MedicalRecord>()
                                .eq(MedicalRecord::getUserId, userId)
                                .orderByDesc(MedicalRecord::getVisitDate)
                                .orderByDesc(MedicalRecord::getId)
                                .last("LIMIT " + RECENT_LIMIT))
                .stream()
                .map(r -> new DoctorPatientView.RecordItem(r.getId(), r.getVisitDate(),
                        r.getHospitalCode(), r.getDepartment(), r.getDiagnosisBrief()))
                .toList();

        List<DoctorPatientView.BookingItem> bookings = bookingMapper.selectList(
                        new LambdaQueryWrapper<BookingOrder>()
                                .eq(BookingOrder::getUserId, userId)
                                .orderByDesc(BookingOrder::getVisitTime)
                                .orderByDesc(BookingOrder::getId)
                                .last("LIMIT " + RECENT_LIMIT))
                .stream()
                .map(b -> new DoctorPatientView.BookingItem(b.getId(), b.getVisitTime(),
                        b.getDepartment(), b.getStatus()))
                .toList();

        DoctorPatientView view = build(u, records, bookings);
        recordDoctorViewAudit(caller, userId, records, clientIp);
        return view;
    }

    /* ============================ 内部 ============================ */

    private CallerContext currentCaller() {
        Authentication auth = SecurityContextHolder.getContext().getAuthentication();
        if (auth == null || !auth.isAuthenticated()) {
            return new CallerContext(null, false, false);
        }
        Long id = auth.getPrincipal() instanceof Long principalId ? principalId : null;
        boolean hasDoctor = auth.getAuthorities().stream()
                .anyMatch(a -> ROLE_DOCTOR.equals(a.getAuthority()));
        boolean hasAdmin = auth.getAuthorities().stream()
                .anyMatch(a -> ROLE_ADMIN.equals(a.getAuthority()));
        return new CallerContext(id, hasDoctor, hasAdmin);
    }

    /**
     * 今日门诊队列：医生本人名下、指定日期的预约（不含已取消）。
     * 管理员没有医生档案时用于核对全量当日预约。
     */
    public List<DoctorQueueItem> queue(LocalDate date) {
        CallerContext caller = currentCaller();
        LocalDate day = date == null ? LocalDate.now() : date;
        LocalDateTime start = day.atStartOfDay();
        LocalDateTime end = day.plusDays(1).atStartOfDay();

        LambdaQueryWrapper<BookingOrder> qw = new LambdaQueryWrapper<BookingOrder>()
                .ge(BookingOrder::getVisitTime, start)
                .lt(BookingOrder::getVisitTime, end)
                .ne(BookingOrder::getStatus, BookingOrder.STATUS_CANCELLED)
                .orderByAsc(BookingOrder::getVisitTime)
                .orderByAsc(BookingOrder::getId);
        if (caller.isScopedDoctor()) {
            if (caller.userId() == null) {
                return List.of();
            }
            qw.eq(BookingOrder::getDoctorId, caller.userId());
        } else if (!caller.isAdmin()) {
            return List.of();
        }

        List<BookingOrder> orders = bookingMapper.selectList(qw);
        if (orders.isEmpty()) {
            return List.of();
        }
        Set<Long> patientIds = orders.stream()
                .map(BookingOrder::getUserId)
                .collect(Collectors.toSet());
        Map<Long, SysUser> users = new HashMap<>();
        for (SysUser u : userMapper.selectBatchIds(patientIds)) {
            users.put(u.getId(), u);
        }
        return orders.stream()
                .map(o -> {
                    SysUser u = users.get(o.getUserId());
                    return new DoctorQueueItem(
                            o.getId(), o.getUserId(),
                            u == null ? null : u.getDisplayName(),
                            o.getHospitalCode(), o.getDepartment(), o.getVisitTime(),
                            o.getStatus(), o.getCheckinAt());
                })
                .toList();
    }

    /** 医生完成就诊：只允许操作自己名下的预约（管理员可核对） */
    public BookingOrder completeVisit(long bookingId, String clientIp) {
        CallerContext caller = currentCaller();
        BookingOrder order = requireOwnedBooking(caller, bookingId);
        if (BookingOrder.STATUS_CANCELLED.equals(order.getStatus())
                || BookingOrder.STATUS_COMPLETED.equals(order.getStatus())) {
            throw new BizException(40901, "当前预约状态不能标记为已完成");
        }
        order.setStatus(BookingOrder.STATUS_COMPLETED);
        if (bookingMapper.updateById(order) == 0) {
            throw new BizException(40905, "这张预约单刚刚被其他操作修改过，请刷新后重试。");
        }
        insertDoctorAudit(caller, order.getUserId(), AccessAudit.ACTION_DOCTOR_COMPLETE,
                List.of(), clientIp);
        return order;
    }

    /** 医生写接诊记录：写入患者的跨院就诊记录（来源标记 DOCTOR） */
    public MedicalRecord writeNote(long bookingId, DoctorNoteRequest req, String clientIp) {
        CallerContext caller = currentCaller();
        BookingOrder order = requireOwnedBooking(caller, bookingId);
        MedicalRecord record = new MedicalRecord();
        record.setUserId(order.getUserId());
        record.setMemberId(order.getMemberId());
        record.setHospitalCode(order.getHospitalCode());
        record.setVisitDate(order.getVisitTime().toLocalDate());
        record.setDepartment(order.getDepartment());
        record.setDiagnosisBrief(req.diagnosisBrief().trim());
        String note = req.note() == null ? null : req.note().trim();
        record.setOcrText(note == null || note.isEmpty() ? null : note);
        record.setFileName("医生接诊记录");
        record.setSource("DOCTOR");
        recordMapper.insert(record);
        insertDoctorAudit(caller, order.getUserId(), AccessAudit.ACTION_DOCTOR_NOTE,
                List.of(record.getId()), clientIp);
        return record;
    }

    /**
     * 单份报告详情：仅限授权窗口内的患者，读取后写 DOCTOR_VIEW 审计。
     * 返回脱敏后的报告正文（ocrText），不返回任何原文/附件。
     */
    public DoctorRecordView recordDetail(long patientId, long recordId, String clientIp) {
        CallerContext caller = currentCaller();
        SysUser u = userMapper.selectById(patientId);
        if (u == null || !PATIENT.equals(u.getRole())) {
            throw new BizException(40401, "患者不存在");
        }
        if (caller.isScopedDoctor()) {
            if (caller.userId() == null || !hasActiveWindow(caller.userId(), patientId)) {
                insertDoctorAudit(caller, patientId, AccessAudit.ACTION_DOCTOR_DENIED,
                        List.of(), clientIp);
                throw new BizException(40301, "无权查阅非本人接诊窗口内的患者档案");
            }
        } else if (!caller.isAdmin()) {
            throw new BizException(40301, "无权查阅该患者");
        }
        MedicalRecord r = recordMapper.selectById(recordId);
        if (r == null || !r.getUserId().equals(patientId)) {
            throw new BizException(40401, "病历不存在");
        }
        insertDoctorAudit(caller, patientId, AccessAudit.ACTION_DOCTOR_VIEW,
                List.of(recordId), clientIp);
        return new DoctorRecordView(r.getId(), r.getVisitDate(), r.getHospitalCode(),
                r.getDepartment(), r.getDiagnosisBrief(), r.getOcrText(), r.getFileName(),
                r.getSource(), r.getCreatedAt());
    }

    private BookingOrder requireOwnedBooking(CallerContext caller, long bookingId) {
        BookingOrder order = bookingMapper.selectById(bookingId);
        if (order == null) {
            throw new BizException(40401, "预约不存在");
        }
        if (caller.isScopedDoctor()) {
            if (caller.userId() == null || !caller.userId().equals(order.getDoctorId())) {
                insertDoctorAudit(caller, order.getUserId(), AccessAudit.ACTION_DOCTOR_DENIED,
                        List.of(), null);
                throw new BizException(40301, "无权操作非本人接诊的预约");
            }
        } else if (!caller.isAdmin()) {
            throw new BizException(40301, "无权操作该预约");
        }
        return order;
    }

    private List<Long> authorizedPatientIds(long doctorId) {
        LocalDateTime windowStart = LocalDateTime.now().minusDays(WINDOW_DAYS);
        return bookingMapper.selectList(new LambdaQueryWrapper<BookingOrder>()
                        .select(BookingOrder::getUserId)
                        .eq(BookingOrder::getDoctorId, doctorId)
                        .ge(BookingOrder::getVisitTime, windowStart)
                        .ne(BookingOrder::getStatus, BookingOrder.STATUS_CANCELLED))
                .stream()
                .map(BookingOrder::getUserId)
                .distinct()
                .toList();
    }

    private boolean hasActiveWindow(long doctorId, long patientId) {
        LocalDateTime windowStart = LocalDateTime.now().minusDays(WINDOW_DAYS);
        Long count = bookingMapper.selectCount(new LambdaQueryWrapper<BookingOrder>()
                .eq(BookingOrder::getUserId, patientId)
                .eq(BookingOrder::getDoctorId, doctorId)
                .ge(BookingOrder::getVisitTime, windowStart)
                .ne(BookingOrder::getStatus, BookingOrder.STATUS_CANCELLED));
        return count != null && count > 0;
    }

    private void recordDoctorViewAudit(CallerContext caller, long patientId,
                                       List<DoctorPatientView.RecordItem> records, String clientIp) {
        List<Long> ids = records.stream().map(DoctorPatientView.RecordItem::id).toList();
        insertDoctorAudit(caller, patientId, AccessAudit.ACTION_DOCTOR_VIEW, ids, clientIp);
    }

    private void recordDoctorDeniedAudit(CallerContext caller, long patientId, String clientIp) {
        insertDoctorAudit(caller, patientId, AccessAudit.ACTION_DOCTOR_DENIED, List.of(), clientIp);
    }

    private void insertDoctorAudit(CallerContext caller, long patientId, String action,
                                   List<Long> recordIds, String clientIp) {
        try {
            Long callerId = caller.userId();
            String hospitalCode = resolveHospitalCode(caller, patientId);

            AccessAudit audit = new AccessAudit();
            audit.setDoctorId(callerId);
            audit.setUserId(patientId);
            audit.setHospitalCode(hospitalCode);
            audit.setAppKey(callerId != null ? "DOCTOR:" + callerId : "DOCTOR:UNKNOWN");
            audit.setAction(action);
            audit.setVisitDate(LocalDate.now());
            audit.setItemCount(recordIds.size());
            audit.setRecordIds(recordIds.isEmpty() ? null : joinIds(recordIds));
            audit.setArchived(false);
            audit.setClientIp(clientIp);
            auditMapper.insert(audit);
        } catch (RuntimeException e) {
            log.error("[doctor-workbench] 写入 {} 审计失败 userId={}", action, patientId, e);
        }
    }

    private String resolveHospitalCode(CallerContext caller, long patientId) {
        if (caller.userId() != null) {
            DoctorProfile profile = doctorProfileMapper.selectOne(new LambdaQueryWrapper<DoctorProfile>()
                    .eq(DoctorProfile::getUserId, caller.userId())
                    .last("LIMIT 1"));
            if (profile != null && StringUtils.hasText(profile.getHospitalCode())) {
                return profile.getHospitalCode();
            }
            BookingOrder matched = bookingMapper.selectOne(new LambdaQueryWrapper<BookingOrder>()
                    .eq(BookingOrder::getUserId, patientId)
                    .eq(BookingOrder::getDoctorId, caller.userId())
                    .orderByDesc(BookingOrder::getVisitTime)
                    .last("LIMIT 1"));
            if (matched != null && StringUtils.hasText(matched.getHospitalCode())) {
                return matched.getHospitalCode();
            }
        }
        return caller.isAdmin() ? "ADMIN" : "WORKBENCH";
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

    private DoctorPatientView build(SysUser u, List<DoctorPatientView.RecordItem> records,
                                    List<DoctorPatientView.BookingItem> bookings) {
        long userId = u.getId();
        PatientProfile p = patientService.getProfile(userId, null);

        Long recordCount = recordMapper.selectCount(new LambdaQueryWrapper<MedicalRecord>()
                .eq(MedicalRecord::getUserId, userId));
        Long bookingCount = bookingMapper.selectCount(new LambdaQueryWrapper<BookingOrder>()
                .eq(BookingOrder::getUserId, userId));

        MedicalRecord last = recordMapper.selectOne(new LambdaQueryWrapper<MedicalRecord>()
                .eq(MedicalRecord::getUserId, userId)
                .orderByDesc(MedicalRecord::getVisitDate)
                .orderByDesc(MedicalRecord::getId)
                .last("LIMIT 1"));
        LocalDate lastVisitDate = last == null ? null : last.getVisitDate();

        return new DoctorPatientView(
                userId,
                u.getDisplayName(),
                p.getGender(),
                patientService.ageOf(p),
                patientService.parseJsonList(p.getAllergyJson()),
                patientService.parseJsonList(p.getChronicJson()),
                patientService.parseJsonList(p.getMedicationJson()),
                recordCount == null ? 0 : recordCount,
                bookingCount == null ? 0 : bookingCount,
                lastVisitDate,
                records,
                bookings);
    }

    private record CallerContext(Long userId, boolean isDoctor, boolean isAdmin) {
        boolean isScopedDoctor() {
            return isDoctor && !isAdmin;
        }
    }
}
