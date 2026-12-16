package com.zhidao.service;

import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.zhidao.common.BizException;
import com.zhidao.dto.AdminDoctorRequest;
import com.zhidao.entity.DoctorProfile;
import com.zhidao.entity.Hospital;
import com.zhidao.entity.SysUser;
import com.zhidao.mapper.DoctorProfileMapper;
import com.zhidao.mapper.HospitalMapper;
import com.zhidao.mapper.SysUserMapper;
import com.zhidao.vo.AdminDoctorView;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;

import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * 管理端医生档案：把 DOCTOR 账号绑定到院区/科室/职称。
 *
 * <p>这层是预约归属与医生工作台范围的前提：没有医生档案，
 * 预约无法自动落到医生名下，医生工作台也看不到新预约。
 */
@Service
@RequiredArgsConstructor
public class AdminDoctorService {

    private final DoctorProfileMapper doctorProfileMapper;
    private final SysUserMapper userMapper;
    private final HospitalMapper hospitalMapper;
    private final AdminScopeService scopeService;

    public List<AdminDoctorView> list(String keyword) {
        AdminScope scope = scopeService.current();
        LambdaQueryWrapper<DoctorProfile> qw = new LambdaQueryWrapper<DoctorProfile>()
                .orderByAsc(DoctorProfile::getHospitalCode)
                .orderByAsc(DoctorProfile::getDepartment)
                .orderByAsc(DoctorProfile::getId);
        if (!scope.platform()) {
            qw.in(DoctorProfile::getHospitalCode, scope.hospitalCodes());
        }
        List<DoctorProfile> profiles = doctorProfileMapper.selectList(qw);
        if (profiles.isEmpty()) {
            return List.of();
        }
        Map<Long, SysUser> users = new HashMap<>();
        for (SysUser u : userMapper.selectBatchIds(
                profiles.stream().map(DoctorProfile::getUserId).distinct().toList())) {
            users.put(u.getId(), u);
        }
        String kw = keyword == null ? "" : keyword.trim().toLowerCase();
        return profiles.stream()
                .map(p -> {
                    SysUser u = users.get(p.getUserId());
                    return new AdminDoctorView(
                            p.getId(), p.getUserId(),
                            u == null ? null : u.getUsername(),
                            u == null ? null : u.getDisplayName(),
                            p.getHospitalCode(), p.getDepartment(), p.getTitle());
                })
                .filter(v -> kw.isEmpty()
                        || contains(v.username(), kw)
                        || contains(v.displayName(), kw)
                        || contains(v.hospitalCode(), kw)
                        || contains(v.department(), kw))
                .toList();
    }

    @Transactional
    public Long create(AdminDoctorRequest req) {
        AdminScope scope = scopeService.current();
        String hospitalCode = req.hospitalCode().trim();
        String department = req.department().trim();
        if (!scope.allows(hospitalCode)) {
            throw new BizException(40301, "无权维护其他院区的医生档案");
        }
        requireHospital(hospitalCode);
        SysUser user = requireDoctorUser(req.userId());
        Long existing = doctorProfileMapper.selectCount(new LambdaQueryWrapper<DoctorProfile>()
                .eq(DoctorProfile::getUserId, user.getId()));
        if (existing != null && existing > 0) {
            throw new BizException(40901, "该医生账号已有档案，请编辑现有档案");
        }
        DoctorProfile p = new DoctorProfile();
        p.setUserId(user.getId());
        p.setHospitalCode(hospitalCode);
        p.setDepartment(department);
        p.setTitle(StringUtils.hasText(req.title()) ? req.title().trim() : null);
        doctorProfileMapper.insert(p);
        return p.getId();
    }

    @Transactional
    public void update(long id, AdminDoctorRequest req) {
        AdminScope scope = scopeService.current();
        DoctorProfile p = doctorProfileMapper.selectById(id);
        if (p == null) {
            throw new BizException(40401, "医生档案不存在");
        }
        scope.requireAllowed(p.getHospitalCode());
        String hospitalCode = req.hospitalCode().trim();
        if (!scope.allows(hospitalCode)) {
            throw new BizException(40301, "无权维护其他院区的医生档案");
        }
        requireHospital(hospitalCode);
        SysUser user = requireDoctorUser(req.userId());
        Long other = doctorProfileMapper.selectCount(new LambdaQueryWrapper<DoctorProfile>()
                .eq(DoctorProfile::getUserId, user.getId())
                .ne(DoctorProfile::getId, id));
        if (other != null && other > 0) {
            throw new BizException(40901, "该医生账号已有其他档案");
        }
        p.setUserId(user.getId());
        p.setHospitalCode(hospitalCode);
        p.setDepartment(req.department().trim());
        p.setTitle(StringUtils.hasText(req.title()) ? req.title().trim() : null);
        doctorProfileMapper.updateById(p);
    }

    @Transactional
    public void delete(long id) {
        DoctorProfile p = doctorProfileMapper.selectById(id);
        if (p == null) {
            throw new BizException(40401, "医生档案不存在");
        }
        scopeService.current().requireAllowed(p.getHospitalCode());
        doctorProfileMapper.deleteById(id);
    }

    private void requireHospital(String code) {
        Long exists = hospitalMapper.selectCount(new LambdaQueryWrapper<Hospital>()
                .eq(Hospital::getHospitalCode, code));
        if (exists == null || exists == 0) {
            throw new BizException(40001, "院区编码不存在：" + code);
        }
    }

    private SysUser requireDoctorUser(long userId) {
        SysUser user = userMapper.selectById(userId);
        if (user == null) {
            throw new BizException(40401, "医生账号不存在");
        }
        if (!"DOCTOR".equals(user.getRole())) {
            throw new BizException(40001, "该账号不是医生角色，请先在用户管理中创建/改为 DOCTOR");
        }
        return user;
    }

    private static boolean contains(String value, String kw) {
        return value != null && value.toLowerCase().contains(kw);
    }
}
