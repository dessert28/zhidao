package com.zhidao.entity;

import com.baomidou.mybatisplus.annotation.*;
import lombok.Data;

import java.time.LocalDate;
import java.time.LocalDateTime;

/** 医生排班 / 号源容量配置（按院区+科室+日期覆盖默认号表）。 */
@Data
@TableName("doctor_schedule")
public class DoctorSchedule {

    @TableId(type = IdType.AUTO)
    private Long id;

    private Long doctorUserId;

    private String hospitalCode;

    private String department;

    private LocalDate workDate;

    /** HH:mm */
    private String startTime;

    /** HH:mm，不含端点 */
    private String endTime;

    private Integer capacity;

    private Boolean enabled;

    @TableField(fill = FieldFill.INSERT)
    private LocalDateTime createdAt;

    @TableField(fill = FieldFill.INSERT_UPDATE)
    private LocalDateTime updatedAt;

    @TableLogic
    private Integer deleted;
}
