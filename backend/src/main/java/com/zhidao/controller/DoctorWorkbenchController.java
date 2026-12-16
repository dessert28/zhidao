package com.zhidao.controller;

import com.zhidao.common.ApiResult;
import com.zhidao.common.PageResult;
import com.zhidao.service.DoctorPatientService;
import com.zhidao.vo.DoctorPatientView;
import com.zhidao.vo.DoctorRecordView;
import jakarta.servlet.http.HttpServletRequest;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * 医生工作台 · 患者。
 *
 * <p>权限规则写在 {@link com.zhidao.config.SecurityConfig}：
 * {@code /api/doctor/patients/** -> hasAnyRole("DOCTOR","ADMIN")}。
 * 业务层进一步按 30 天接诊窗口收敛 {@code ROLE_DOCTOR} 的访问范围，
 * 并对每次详情查阅写入 {@code DOCTOR_VIEW} 审计日志。
 */
@RestController
@RequestMapping("/api/doctor/patients")
@RequiredArgsConstructor
public class DoctorWorkbenchController {

    private final DoctorPatientService doctorPatientService;

    @GetMapping
    public ApiResult<PageResult<DoctorPatientView>> page(
            @RequestParam(required = false) String keyword,
            @RequestParam(defaultValue = "1") long page,
            @RequestParam(defaultValue = "20") long size) {
        return ApiResult.ok(doctorPatientService.page(keyword, page, size));
    }

    /**
     * 患者详情（受 30 天接诊窗口约束，并记录 DOCTOR_VIEW 审计）。
     */
    @GetMapping("/{userId}")
    public ApiResult<DoctorPatientView> detail(@PathVariable long userId, HttpServletRequest request) {
        return ApiResult.ok(doctorPatientService.detail(userId, clientIp(request)));
    }

    /** 单份报告详情（脱敏正文），受 30 天接诊窗口约束并写审计。 */
    @GetMapping("/{userId}/records/{recordId}")
    public ApiResult<DoctorRecordView> recordDetail(@PathVariable long userId,
                                                    @PathVariable long recordId,
                                                    HttpServletRequest request) {
        return ApiResult.ok(doctorPatientService.recordDetail(userId, recordId, clientIp(request)));
    }

    private static String clientIp(HttpServletRequest req) {
        if (req == null) {
            return null;
        }
        String xff = req.getHeader("X-Forwarded-For");
        if (xff != null && !xff.isBlank()) {
            return xff.split(",")[0].trim();
        }
        return req.getRemoteAddr();
    }
}
