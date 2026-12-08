package com.zhidao.service;

import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.zhidao.entity.AccessAudit;
import com.zhidao.entity.BookingOrder;
import com.zhidao.entity.BriefShare;
import com.zhidao.entity.SysUser;
import com.zhidao.mapper.AccessAuditMapper;
import com.zhidao.mapper.BookingOrderMapper;
import com.zhidao.mapper.BriefShareMapper;
import com.zhidao.mapper.SysUserMapper;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.annotation.Transactional;

import java.nio.charset.StandardCharsets;
import java.time.LocalDateTime;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@SpringBootTest
@AutoConfigureMockMvc
@Transactional
class DoctorBriefAndPrivacyTest {

    @Autowired
    private MockMvc mvc;

    @Autowired
    private ObjectMapper json;

    @Autowired
    private SysUserMapper userMapper;

    @Autowired
    private BookingOrderMapper bookingMapper;

    @Autowired
    private BriefShareMapper briefShareMapper;

    @Autowired
    private AccessAuditMapper auditMapper;

    @Autowired
    private PasswordEncoder passwordEncoder;

    private String demoToken;
    private long demoUserId;
    private String doctorToken;
    private long doctorUserId;
    private String adminToken;

    @BeforeEach
    void setUp() throws Exception {
        LoginInfo demo = login("demo", "demo1234");
        demoToken = demo.token();
        demoUserId = demo.userId();

        LoginInfo doctor = login("doctor", "demo1234");
        doctorToken = doctor.token();
        doctorUserId = doctor.userId();

        LoginInfo admin = login("admin", "demo1234");
        adminToken = admin.token();
    }

    @Test
    @DisplayName("一次性摘要：签发 -> 首次脱敏读取 200 -> 二次读取 410 重放 -> 审计留痕")
    void briefOneTimeLifecycleAndDeidentification() throws Exception {
        String issueBody = mvc.perform(post("/api/patient/brief-shares")
                        .header("Authorization", "Bearer " + demoToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}"))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);

        JsonNode issueData = json.readTree(issueBody).path("data");
        long shareId = issueData.path("id").asLong();
        String rawToken = issueData.path("token").asText();
        String sharePath = issueData.path("sharePath").asText();
        assertThat(shareId).isPositive();
        assertThat(rawToken).isNotBlank();
        assertThat(sharePath).isEqualTo("/doctor/brief?token=" + rawToken);
        assertThat(issueData.path("expiresAt").asText()).isNotBlank();

        // 数据库只落 SHA-256 哈希，绝不存明文 token
        BriefShare stored = briefShareMapper.selectById(shareId);
        assertThat(stored).isNotNull();
        assertThat(stored.getTokenHash()).isEqualTo(DoctorBriefService.sha256Hex(rawToken));
        assertThat(stored.getTokenHash()).isNotEqualTo(rawToken);

        // 首次读取：匿名访问，返回 200 脱敏摘要
        String firstBody = mvc.perform(get("/api/doctor/brief/" + rawToken))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);

        JsonNode brief = json.readTree(firstBody).path("data");
        assertThat(brief.has("chiefComplaint")).isTrue();
        assertThat(brief.has("presentIllness")).isTrue();
        assertThat(brief.path("allergies").isArray()).isTrue();
        assertThat(brief.path("medications").isArray()).isTrue();
        assertThat(brief.path("completedExams").isArray()).isTrue();
        assertThat(brief.path("suggestions").isArray()).isTrue();
        assertThat(brief.path("generatedAt").asText()).isNotBlank();
        // 严格脱敏：不含身份字段与账号名
        assertThat(firstBody)
                .doesNotContain("displayName")
                .doesNotContain("username")
                .doesNotContain("phone")
                .doesNotContain("idCard")
                .doesNotContain("address")
                .doesNotContain("\"demo\"");

        // 第二次读取：410 Gone + 41002 + BRIEF_VIEW_REPLAY 审计
        String secondBody = mvc.perform(get("/api/doctor/brief/" + rawToken))
                .andExpect(status().isGone())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        assertThat(json.readTree(secondBody).path("code").asInt()).isEqualTo(41002);

        List<AccessAudit> audits = auditMapper.selectList(new LambdaQueryWrapper<AccessAudit>()
                .eq(AccessAudit::getUserId, demoUserId)
                .eq(AccessAudit::getHospitalCode, "BRIEF")
                .orderByAsc(AccessAudit::getId));
        assertThat(audits).extracting(AccessAudit::getAction)
                .contains(AccessAudit.ACTION_BRIEF_VIEW_OK, AccessAudit.ACTION_BRIEF_VIEW_REPLAY);
    }

    @Test
    @DisplayName("一次性摘要：绑定预约收紧有效期，患者撤销后读取返回 410 + BRIEF_VIEW_EXPIRED")
    void briefBookingExpiryAndPatientRevoke() throws Exception {
        BookingOrder soonBooking = new BookingOrder();
        soonBooking.setUserId(demoUserId);
        soonBooking.setHospitalCode("Z2-JFL");
        soonBooking.setDepartment("内分泌科");
        soonBooking.setVisitTime(LocalDateTime.now().plusHours(2));
        soonBooking.setStatus(BookingOrder.STATUS_CONFIRMED);
        bookingMapper.insert(soonBooking);

        String issueBody = mvc.perform(post("/api/patient/brief-shares")
                        .header("Authorization", "Bearer " + demoToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"bookingId\":" + soonBooking.getId() + "}"))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);

        JsonNode issueData = json.readTree(issueBody).path("data");
        long shareId = issueData.path("id").asLong();
        String rawToken = issueData.path("token").asText();
        BriefShare stored = briefShareMapper.selectById(shareId);
        assertThat(stored.getExpiresAt()).isBefore(LocalDateTime.now().plusHours(9));

        // 列表可见
        String listBody = mvc.perform(get("/api/patient/brief-shares")
                        .header("Authorization", "Bearer " + demoToken))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        assertThat(listBody).contains(String.valueOf(shareId));

        // 患者撤销
        mvc.perform(delete("/api/patient/brief-shares/" + shareId)
                        .header("Authorization", "Bearer " + demoToken))
                .andExpect(status().isOk());

        // 撤销后消费 -> 410 + 41001 + BRIEF_VIEW_EXPIRED
        String revokedBody = mvc.perform(get("/api/doctor/brief/" + rawToken))
                .andExpect(status().isGone())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        assertThat(json.readTree(revokedBody).path("code").asInt()).isEqualTo(41001);

        List<AccessAudit> audits = auditMapper.selectList(new LambdaQueryWrapper<AccessAudit>()
                .eq(AccessAudit::getUserId, demoUserId)
                .eq(AccessAudit::getAction, AccessAudit.ACTION_BRIEF_VIEW_EXPIRED));
        assertThat(audits).isNotEmpty();

        // 未知 token -> 404 + BRIEF_VIEW_INVALID (userId = 0)
        mvc.perform(get("/api/doctor/brief/unknown-invalid-token"))
                .andExpect(status().isNotFound());
        List<AccessAudit> invalidAudits = auditMapper.selectList(new LambdaQueryWrapper<AccessAudit>()
                .eq(AccessAudit::getUserId, 0L)
                .eq(AccessAudit::getHospitalCode, "BRIEF")
                .eq(AccessAudit::getAppKey, "BRIEF_ANON")
                .eq(AccessAudit::getAction, AccessAudit.ACTION_BRIEF_VIEW_INVALID));
        assertThat(invalidAudits).isNotEmpty();
    }

    @Test
    @DisplayName("医生工作台：仅见 30 天接诊窗口内患者，越权查无关患者 403，合法查阅写 DOCTOR_VIEW 审计")
    void doctorWorkbenchScopedAndAudited() throws Exception {
        SysUser unrelated = new SysUser();
        unrelated.setUsername("13900009999");
        unrelated.setDisplayName("无关患者");
        unrelated.setPasswordHash(passwordEncoder.encode("demo1234"));
        unrelated.setRole("PATIENT");
        unrelated.setEnabled(true);
        userMapper.insert(unrelated);

        // 医生列表只见 demo，不见无关患者
        String listBody = mvc.perform(get("/api/doctor/patients")
                        .header("Authorization", "Bearer " + doctorToken))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        JsonNode records = json.readTree(listBody).path("data").path("records");
        assertThat(records.toString()).contains(String.valueOf(demoUserId));
        assertThat(records.toString()).doesNotContain("无关患者");

        // 越权查看无关患者 -> 403 + 40301 + DOCTOR_DENIED 审计
        String forbiddenBody = mvc.perform(get("/api/doctor/patients/" + unrelated.getId())
                        .header("Authorization", "Bearer " + doctorToken))
                .andExpect(status().isForbidden())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        assertThat(json.readTree(forbiddenBody).path("code").asInt()).isEqualTo(40301);

        List<AccessAudit> deniedAudits = auditMapper.selectList(new LambdaQueryWrapper<AccessAudit>()
                .eq(AccessAudit::getUserId, unrelated.getId())
                .eq(AccessAudit::getDoctorId, doctorUserId)
                .eq(AccessAudit::getAction, AccessAudit.ACTION_DOCTOR_DENIED));
        assertThat(deniedAudits).isNotEmpty();
        assertThat(deniedAudits.get(deniedAudits.size() - 1).getItemCount()).isZero();

        // 合法查看绑定患者 -> 200 + DOCTOR_VIEW 审计
        mvc.perform(get("/api/doctor/patients/" + demoUserId)
                        .header("Authorization", "Bearer " + doctorToken))
                .andExpect(status().isOk());

        List<AccessAudit> doctorAudits = auditMapper.selectList(new LambdaQueryWrapper<AccessAudit>()
                .eq(AccessAudit::getUserId, demoUserId)
                .eq(AccessAudit::getDoctorId, doctorUserId)
                .eq(AccessAudit::getAction, AccessAudit.ACTION_DOCTOR_VIEW));
        assertThat(doctorAudits).isNotEmpty();
        AccessAudit latestAudit = doctorAudits.get(doctorAudits.size() - 1);
        assertThat(latestAudit.getAppKey()).isEqualTo("DOCTOR:" + doctorUserId);
        assertThat(latestAudit.getItemCount()).isGreaterThan(0);
        assertThat(latestAudit.getRecordIds()).isNotBlank();

        // 管理员保留核对权限
        mvc.perform(get("/api/doctor/patients/" + unrelated.getId())
                        .header("Authorization", "Bearer " + adminToken))
                .andExpect(status().isOk());
    }

    private LoginInfo login(String username, String password) throws Exception {
        String body = mvc.perform(post("/api/auth/login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"username\":\"" + username + "\",\"password\":\"" + password + "\"}"))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        JsonNode data = json.readTree(body).path("data");
        return new LoginInfo(data.path("token").asText(), data.path("userId").asLong());
    }

    private record LoginInfo(String token, long userId) {
    }
}
