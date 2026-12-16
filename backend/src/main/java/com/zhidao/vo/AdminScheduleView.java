package com.zhidao.vo;

import java.time.LocalDate;

/** 管理端排班视图。 */
public record AdminScheduleView(
        Long id,
        Long doctorUserId,
        String doctorName,
        String hospitalCode,
        String department,
        LocalDate workDate,
        String startTime,
        String endTime,
        Integer capacity,
        Boolean enabled
) {
}
