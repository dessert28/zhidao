package com.zhidao.service;

import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.zhidao.common.BizException;
import com.zhidao.dto.DoctorScheduleRequest;
import com.zhidao.entity.DoctorProfile;
import com.zhidao.entity.DoctorSchedule;
import com.zhidao.entity.Hospital;
import com.zhidao.entity.SysUser;
import com.zhidao.mapper.DoctorProfileMapper;
import com.zhidao.mapper.DoctorScheduleMapper;
import com.zhidao.mapper.HospitalMapper;
import com.zhidao.mapper.SysUserMapper;
import com.zhidao.vo.AdminScheduleView;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;

import java.time.LocalDate;
import java.time.LocalTime;
import java.time.format.DateTimeParseException;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * 管理端排班/号源容量。配置了排班的日期由排班覆盖适配器默认号表；
 * 停用（enabled=false）即停诊。
 */
@Service
@RequiredArgsConstructor
public class AdminScheduleService {

    private final DoctorScheduleMapper scheduleMapper;
    private final DoctorProfileMapper doctorProfileMapper;
    private final SysUserMapper userMapper;
    private final HospitalMapper hospitalMapper;
    private final AdminScopeService scopeService;

    public List<AdminScheduleView> list(String hospitalCode, LocalDate from) {
        AdminScope scope = scopeService.current();
        LambdaQueryWrapper<DoctorSchedule> qw = new LambdaQueryWrapper<DoctorSchedule>()
                .orderByDesc(DoctorSchedule::getWorkDate)
                .orderByAsc(DoctorSchedule::getStartTime)
                .orderByAsc(DoctorSchedule::getId);
        if (!scope.platform()) {
            qw.in(DoctorSchedule::getHospitalCode, scope.hospitalCodes());
        }
        if (StringUtils.hasText(hospitalCode)) {
            qw.eq(DoctorSchedule::getHospitalCode, hospitalCode.trim());
        }
        if (from != null) {
            qw.ge(DoctorSchedule::getWorkDate, from);
        }
        List<DoctorSchedule> rows = scheduleMapper.selectList(qw);
        Map<Long, SysUser> users = new HashMap<>();
        if (!rows.isEmpty()) {
            for (SysUser u : userMapper.selectBatchIds(
                    rows.stream().map(DoctorSchedule::getDoctorUserId).distinct().toList())) {
                users.put(u.getId(), u);
            }
        }
        return rows.stream().map(r -> new AdminScheduleView(
                r.getId(), r.getDoctorUserId(),
                users.get(r.getDoctorUserId()) == null ? null : users.get(r.getDoctorUserId()).getDisplayName(),
                r.getHospitalCode(), r.getDepartment(), r.getWorkDate(),
                r.getStartTime(), r.getEndTime(), r.getCapacity(), r.getEnabled())).toList();
    }

    @Transactional
    public Long create(DoctorScheduleRequest req) {
        AdminScope scope = scopeService.current();
        validate(req, scope);
        DoctorSchedule s = new DoctorSchedule();
        apply(s, req);
        scheduleMapper.insert(s);
        return s.getId();
    }

    @Transactional
    public void update(long id, DoctorScheduleRequest req) {
        AdminScope scope = scopeService.current();
        DoctorSchedule s = scheduleMapper.selectById(id);
        if (s == null) {
            throw new BizException(40401, "排班不存在");
        }
        scope.requireAllowed(s.getHospitalCode());
        validate(req, scope);
        apply(s, req);
        scheduleMapper.updateById(s);
    }

    @Transactional
    public void delete(long id) {
        DoctorSchedule s = scheduleMapper.selectById(id);
        if (s == null) {
            throw new BizException(40401, "排班不存在");
        }
        scopeService.current().requireAllowed(s.getHospitalCode());
        scheduleMapper.deleteById(id);
    }

    private void validate(DoctorScheduleRequest req, AdminScope scope) {
        String code = req.hospitalCode().trim();
        scope.requireAllowed(code);
        Long hospital = hospitalMapper.selectCount(new LambdaQueryWrapper<Hospital>()
                .eq(Hospital::getHospitalCode, code));
        if (hospital == null || hospital == 0) {
            throw new BizException(40001, "院区编码不存在");
        }
        DoctorProfile profile = doctorProfileMapper.selectOne(new LambdaQueryWrapper<DoctorProfile>()
                .eq(DoctorProfile::getUserId, req.doctorUserId())
                .last("LIMIT 1"));
        if (profile == null) {
            throw new BizException(40001, "医生尚未建立档案，请先在「医生档案」中绑定院区/科室");
        }
        if (!code.equals(profile.getHospitalCode())
                || !req.department().trim().equals(profile.getDepartment())) {
            throw new BizException(40001, "排班的院区/科室必须与医生档案一致");
        }
        LocalTime start = parseTime(req.startTime(), "开始时间");
        LocalTime end = parseTime(req.endTime(), "结束时间");
        if (!start.isBefore(end)) {
            throw new BizException(40001, "结束时间必须晚于开始时间");
        }
        if (req.workDate().isBefore(LocalDate.now())) {
            throw new BizException(40001, "排班日期不能早于今天");
        }
    }

    private void apply(DoctorSchedule s, DoctorScheduleRequest req) {
        s.setDoctorUserId(req.doctorUserId());
        s.setHospitalCode(req.hospitalCode().trim());
        s.setDepartment(req.department().trim());
        s.setWorkDate(req.workDate());
        s.setStartTime(parseTime(req.startTime(), "开始时间").toString());
        s.setEndTime(parseTime(req.endTime(), "结束时间").toString());
        s.setCapacity(req.capacity() == null ? 3 : req.capacity());
        s.setEnabled(req.enabled() == null || req.enabled());
    }

    private LocalTime parseTime(String raw, String label) {
        try {
            return LocalTime.parse(raw.trim());
        } catch (DateTimeParseException | NullPointerException e) {
            throw new BizException(40001, label + "格式应为 HH:mm");
        }
    }
}
