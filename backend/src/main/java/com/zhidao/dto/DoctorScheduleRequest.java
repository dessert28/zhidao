package com.zhidao.dto;

import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;

import java.time.LocalDate;

/** 管理端排班/号源容量维护。 */
public record DoctorScheduleRequest(
        @NotNull(message = "医生用户 ID 不能为空") Long doctorUserId,
        @NotBlank(message = "院区编码不能为空") String hospitalCode,
        @NotBlank(message = "科室不能为空") @Size(max = 64) String department,
        @NotNull(message = "排班日期不能为空") LocalDate workDate,
        @NotBlank(message = "开始时间不能为空") String startTime,
        @NotBlank(message = "结束时间不能为空") String endTime,
        @Min(1) @Max(100) Integer capacity,
        Boolean enabled
) {
}
