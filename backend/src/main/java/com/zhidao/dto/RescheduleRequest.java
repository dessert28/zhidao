package com.zhidao.dto;

import jakarta.validation.constraints.Future;
import jakarta.validation.constraints.NotNull;

import java.time.LocalDateTime;

/** 患者改约请求：只换就诊时间，院区/科室不变。 */
public record RescheduleRequest(
        @NotNull(message = "新的就诊时间不能为空")
        @Future(message = "新的就诊时间必须在将来")
        LocalDateTime visitTime
) {
}
