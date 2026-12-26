package com.zhidao.mapper;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import com.zhidao.entity.VisitStepProgress;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;
import org.apache.ibatis.annotations.Update;

import java.time.LocalDateTime;

/**
 * VisitStepProgress 数据访问。
 *
 * <p>单表 CRUD 够用：读取全是「按 booking_id 取这一单的全部进度」，
 * 写入是「同一 nav_key 覆盖」，都可以用 LambdaQueryWrapper + BaseMapper 完成。
 *
 * <p>但「撤销标记」是逻辑删除（deleted=1），而唯一索引不包含 deleted：
 * 撤销后重新标记同一步时，用 BaseMapper 查不到那行（被逻辑删除过滤），
 * 直接 insert 会撞唯一索引 → 500。所以恢复旧行必须绕过逻辑删除过滤，
 * 见 {@link #selectAny} 与 {@link #restore}。
 */
@Mapper
public interface VisitStepProgressMapper extends BaseMapper<VisitStepProgress> {

    /** 按业务唯一键查一行，包含已被逻辑删除的记录 */
    @Select("SELECT * FROM visit_step_progress "
            + "WHERE user_id = #{userId} AND booking_id = #{bookingId} AND nav_key = #{navKey} LIMIT 1")
    VisitStepProgress selectAny(@Param("userId") long userId,
                                @Param("bookingId") long bookingId,
                                @Param("navKey") String navKey);

    /** 恢复并覆盖一行，包括 deleted=1 的旧行（BaseMapper.updateById 会自动过滤逻辑删除行） */
    @Update("UPDATE visit_step_progress "
            + "SET state = #{state}, done_at = #{doneAt}, updated_at = #{updatedAt}, deleted = 0 "
            + "WHERE id = #{id}")
    int restore(@Param("id") long id,
                @Param("state") String state,
                @Param("doneAt") LocalDateTime doneAt,
                @Param("updatedAt") LocalDateTime updatedAt);
}
