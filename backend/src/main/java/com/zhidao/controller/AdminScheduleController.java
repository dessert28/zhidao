package com.zhidao.controller;

import com.zhidao.common.ApiResult;
import com.zhidao.dto.DoctorScheduleRequest;
import com.zhidao.service.AdminScheduleService;
import com.zhidao.vo.AdminScheduleView;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.web.bind.annotation.*;

import java.time.LocalDate;
import java.util.List;
import java.util.Map;

/** 管理端 · 医生排班/号源容量。 */
@RestController
@RequestMapping("/api/admin/schedules")
@RequiredArgsConstructor
public class AdminScheduleController {

    private final AdminScheduleService scheduleService;

    @GetMapping
    public ApiResult<List<AdminScheduleView>> list(
            @RequestParam(required = false) String hospitalCode,
            @RequestParam(required = false)
            @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate from) {
        return ApiResult.ok(scheduleService.list(hospitalCode, from));
    }

    @PostMapping
    public ApiResult<Map<String, Object>> create(@Valid @RequestBody DoctorScheduleRequest req) {
        return ApiResult.ok(Map.of("id", scheduleService.create(req)));
    }

    @PutMapping("/{id}")
    public ApiResult<Void> update(@PathVariable long id,
                                  @Valid @RequestBody DoctorScheduleRequest req) {
        scheduleService.update(id, req);
        return ApiResult.ok();
    }

    @DeleteMapping("/{id}")
    public ApiResult<Void> delete(@PathVariable long id) {
        scheduleService.delete(id);
        return ApiResult.ok();
    }
}
