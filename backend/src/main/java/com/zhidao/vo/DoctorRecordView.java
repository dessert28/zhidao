package com.zhidao.vo;

import java.time.LocalDate;
import java.time.LocalDateTime;

/** 医生工作台内的单份脱敏报告/病历详情。 */
public record DoctorRecordView(
        Long id,
        LocalDate visitDate,
        String hospitalCode,
        String department,
        String diagnosisBrief,
        String ocrText,
        String fileName,
        String source,
        LocalDateTime createdAt
) {
}
