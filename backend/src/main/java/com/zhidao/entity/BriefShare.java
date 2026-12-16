package com.zhidao.entity;

import com.baomidou.mybatisplus.annotation.FieldFill;
import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableField;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;

import java.time.LocalDateTime;

/**
 * 一次性预问诊摘要分享令牌记录（只存 SHA-256 摘要，不存原文）。
 */
@Data
@TableName("brief_share")
public class BriefShare {

    @TableId(type = IdType.AUTO)
    private Long id;

    private String tokenHash;

    private Long userId;

    /** NULL=本人；非空=家庭成员 id */
    private Long memberId;

    private Long bookingId;

    private LocalDateTime expiresAt;

    private LocalDateTime usedAt;

    private LocalDateTime revokedAt;

    private String issuedIp;

    @TableField(fill = FieldFill.INSERT)
    private LocalDateTime createdAt;
}
