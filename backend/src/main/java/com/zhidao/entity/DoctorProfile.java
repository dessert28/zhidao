package com.zhidao.entity;

import com.baomidou.mybatisplus.annotation.FieldFill;
import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableField;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;

import java.time.LocalDateTime;

/**
 * 医生档案，关联院区与科室，用于医生工作台审计归属。
 */
@Data
@TableName("doctor_profile")
public class DoctorProfile {

    @TableId(type = IdType.AUTO)
    private Long id;

    private Long userId;

    private String hospitalCode;

    private String department;

    private String title;

    @TableField(fill = FieldFill.INSERT)
    private LocalDateTime createdAt;
}
