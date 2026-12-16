package com.zhidao.vo;

/**
 * 管理端医生档案视图。
 */
public record AdminDoctorView(
        Long id,
        Long userId,
        String username,
        String displayName,
        String hospitalCode,
        String department,
        String title
) {
}
