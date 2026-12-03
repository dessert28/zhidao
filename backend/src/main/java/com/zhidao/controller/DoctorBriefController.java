package com.zhidao.controller;

import com.zhidao.common.ApiResult;
import com.zhidao.service.DoctorBriefService;
import jakarta.servlet.http.HttpServletRequest;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * 医生端「一次性脱敏预问诊摘要」消费接口。
 *
 * <p>不要求患者 JWT，安全边界由高熵一次性 token 承担：
 * <ul>
 *   <li>未知 token -> HTTP 404（40402）</li>
 *   <li>已撤销或过期 -> HTTP 410（41001）</li>
 *   <li>已被消费（重放）-> HTTP 410（41002）</li>
 *   <li>首次读取成功 -> HTTP 200 返回脱敏摘要，同时原子失效并留痕</li>
 * </ul>
 */
@RestController
@RequestMapping("/api/doctor")
@RequiredArgsConstructor
public class DoctorBriefController {

    private final DoctorBriefService briefService;

    @GetMapping("/brief/{token}")
    public ResponseEntity<ApiResult<DoctorBriefService.DoctorBriefView>> brief(
            @PathVariable String token,
            HttpServletRequest request) {
        DoctorBriefService.ConsumeOutcome outcome = briefService.consumeBrief(token, clientIp(request));
        if (outcome.brief() != null) {
            return ResponseEntity.ok(ApiResult.ok(outcome.brief()));
        }
        return ResponseEntity.status(outcome.status())
                .body(ApiResult.fail(outcome.code(), outcome.message()));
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
