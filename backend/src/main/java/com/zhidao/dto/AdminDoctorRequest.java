package com.zhidao.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;

/**
 * 管理端医生档案维护。userId 必须是一个已有的 DOCTOR 账号。
 */
public record AdminDoctorRequest(
        @NotNull(message = "医生用户 ID 不能为空") Long userId,
        @NotBlank(message = "院区编码不能为空") String hospitalCode,
        @NotBlank(message = "科室不能为空") @Size(max = 64) String department,
        @Size(max = 64) String title
) {
}
