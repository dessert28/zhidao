package com.zhidao.controller;

import com.zhidao.common.ApiResult;
import com.zhidao.dto.AdminDoctorRequest;
import com.zhidao.service.AdminDoctorService;
import com.zhidao.vo.AdminDoctorView;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.*;

import java.util.List;
import java.util.Map;

/**
 * 管理端 · 医生档案（账号 ↔ 院区/科室/职称）。
 *
 * <p>权限前缀 /api/admin/** 要求 ADMIN；院区管理员只能维护自己绑定院区的档案。
 */
@RestController
@RequestMapping("/api/admin/doctors")
@RequiredArgsConstructor
public class AdminDoctorController {

    private final AdminDoctorService doctorService;

    @GetMapping
    public ApiResult<List<AdminDoctorView>> list(@RequestParam(required = false) String keyword) {
        return ApiResult.ok(doctorService.list(keyword));
    }

    @PostMapping
    public ApiResult<Map<String, Object>> create(@Valid @RequestBody AdminDoctorRequest req) {
        long id = doctorService.create(req);
        return ApiResult.ok(Map.of("id", id));
    }

    @PutMapping("/{id}")
    public ApiResult<Void> update(@PathVariable long id,
                                  @Valid @RequestBody AdminDoctorRequest req) {
        doctorService.update(id, req);
        return ApiResult.ok();
    }

    @DeleteMapping("/{id}")
    public ApiResult<Void> delete(@PathVariable long id) {
        doctorService.delete(id);
        return ApiResult.ok();
    }
}
