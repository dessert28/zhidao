package com.zhidao.controller;

import com.zhidao.common.ApiResult;
import com.zhidao.security.CurrentUser;
import com.zhidao.service.DoctorBriefService;
import jakarta.servlet.http.HttpServletRequest;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

/**
 * 患者端一次性预问诊摘要链接管理。
 */
@RestController
@RequestMapping("/api/patient/brief-shares")
@RequiredArgsConstructor
public class PatientBriefShareController {

    private final DoctorBriefService briefService;

    public record CreateShareRequest(Long bookingId) {
    }

    @PostMapping
    public ApiResult<DoctorBriefService.IssuedShare> create(
            @RequestBody(required = false) CreateShareRequest req,
            HttpServletRequest request) {
        Long bookingId = req == null ? null : req.bookingId();
        return ApiResult.ok(briefService.issueShare(CurrentUser.id(), bookingId, clientIp(request)));
    }

    @GetMapping
    public ApiResult<List<DoctorBriefService.ShareItem>> list() {
        return ApiResult.ok(briefService.listShares(CurrentUser.id()));
    }

    @DeleteMapping("/{id}")
    public ApiResult<Void> revoke(@PathVariable long id) {
        briefService.revokeShare(CurrentUser.id(), id);
        return ApiResult.ok();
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
