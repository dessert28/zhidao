package com.zhidao;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.zhidao.entity.BookingOrder;
import com.zhidao.entity.MedicalRecord;
import com.zhidao.mapper.BookingOrderMapper;
import com.zhidao.mapper.MedicalRecordMapper;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;

import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@SpringBootTest
@AutoConfigureMockMvc
class DoctorWorkflowIntegrationTest {

    @Autowired
    private MockMvc mvc;

    @Autowired
    private ObjectMapper json;

    @Autowired
    private BookingOrderMapper bookingMapper;

    @Autowired
    private MedicalRecordMapper recordMapper;

    private String login(String username, String password) throws Exception {
        String body = mvc.perform(post("/api/auth/login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(Map.of(
                                "username", username, "password", password))))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        return json.readTree(body).path("data").path("token").asText();
    }

    @Test
    @DisplayName("排班配置覆盖默认号表；停诊后不再返回号源")
    void scheduleOverridesSlotsAndCanStopClinic() throws Exception {
        String adminToken = login("admin", "demo1234");
        String doctorsBody = mvc.perform(get("/api/bookings/doctors")
                        .param("hospitalCode", "Z2-JFL")
                        .param("department", "内分泌科"))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        long doctorId = json.readTree(doctorsBody).path("data").get(0).path("userId").asLong();
        LocalDate day = LocalDate.now().plusDays(15);

        String created = mvc.perform(post("/api/admin/schedules")
                        .header("Authorization", "Bearer " + adminToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(Map.of(
                                "doctorUserId", doctorId,
                                "hospitalCode", "Z2-JFL",
                                "department", "内分泌科",
                                "workDate", day.toString(),
                                "startTime", "08:30",
                                "endTime", "10:00",
                                "capacity", 1,
                                "enabled", true))))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        long scheduleId = json.readTree(created).path("data").path("id").asLong();

        try {
            String slotsBody = mvc.perform(get("/api/bookings/slots")
                            .param("hospitalCode", "Z2-JFL")
                            .param("department", "内分泌科")
                            .param("date", day.toString()))
                    .andExpect(status().isOk())
                    .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
            JsonNode slots = json.readTree(slotsBody).path("data");
            assertThat(slots.size()).as("08:30-10:00 应生成 3 个 30 分钟时段").isEqualTo(3);
            assertThat(slots.get(0).path("remaining").asInt()).isEqualTo(1);

            mvc.perform(put("/api/admin/schedules/" + scheduleId)
                            .header("Authorization", "Bearer " + adminToken)
                            .contentType(MediaType.APPLICATION_JSON)
                            .content(json.writeValueAsString(Map.of(
                                    "doctorUserId", doctorId,
                                    "hospitalCode", "Z2-JFL",
                                    "department", "内分泌科",
                                    "workDate", day.toString(),
                                    "startTime", "08:30",
                                    "endTime", "10:00",
                                    "capacity", 1,
                                    "enabled", false))))
                    .andExpect(status().isOk());

            String stoppedBody = mvc.perform(get("/api/bookings/slots")
                            .param("hospitalCode", "Z2-JFL")
                            .param("department", "内分泌科")
                            .param("date", day.toString()))
                    .andExpect(status().isOk())
                    .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
            assertThat(json.readTree(stoppedBody).path("data").size())
                    .as("停诊后该日期不再返回号源").isZero();
        } finally {
            mvc.perform(delete("/api/admin/schedules/" + scheduleId)
                    .header("Authorization", "Bearer " + adminToken));
        }
    }

    @Test
    @DisplayName("挂号页可选医生列表 + 患者改约原子换时间")
    void doctorsListAndReschedule() throws Exception {
        String patientToken = login("demo", "demo1234");
        String doctorsBody = mvc.perform(get("/api/bookings/doctors")
                        .param("hospitalCode", "Z2-JFL")
                        .param("department", "内分泌科"))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        JsonNode doctors = json.readTree(doctorsBody).path("data");
        assertThat(doctors.size()).isGreaterThan(0);
        assertThat(doctors.get(0).path("userId").asLong()).isGreaterThan(0);

        LocalDate day = LocalDate.now().plusDays(14);
        String slotsBody = mvc.perform(get("/api/bookings/slots")
                        .param("hospitalCode", "Z2-JFL")
                        .param("department", "内分泌科")
                        .param("date", day.toString()))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        JsonNode slots = json.readTree(slotsBody).path("data");
        assertThat(slots.size()).isGreaterThanOrEqualTo(2);
        String first = slots.get(0).path("visitTime").asText();
        String second = slots.get(1).path("visitTime").asText();

        String created = mvc.perform(post("/api/bookings")
                        .header("Authorization", "Bearer " + patientToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(Map.of(
                                "hospitalCode", "Z2-JFL",
                                "department", "内分泌科",
                                "visitTime", first))))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        long bookingId = json.readTree(created).path("data").path("id").asLong();
        try {
            String moved = mvc.perform(post("/api/bookings/" + bookingId + "/reschedule")
                            .header("Authorization", "Bearer " + patientToken)
                            .contentType(MediaType.APPLICATION_JSON)
                            .content(json.writeValueAsString(Map.of("visitTime", second))))
                    .andExpect(status().isOk())
                    .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
            assertThat(json.readTree(moved).path("data").path("visitTime").asText()).isEqualTo(second);
            assertThat(bookingMapper.selectById(bookingId).getVisitTime())
                    .isEqualTo(java.time.LocalDateTime.parse(second));
        } finally {
            bookingMapper.deleteById(bookingId);
        }
    }

    @Test
    @DisplayName("预约自动归属医生；医生今日队列、完成就诊、写接诊记录形成闭环")
    void bookingLinksDoctorAndWorkbenchCanWriteBack() throws Exception {
        String patientToken = login("demo", "demo1234");
        String doctorToken = login("doctor", "demo1234");

        LocalDate day = LocalDate.now().plusDays(13);
        String slotsBody = mvc.perform(get("/api/bookings/slots")
                        .param("hospitalCode", "Z2-JFL")
                        .param("department", "内分泌科")
                        .param("date", day.toString()))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        JsonNode slots = json.readTree(slotsBody).path("data");
        assertThat(slots.size()).as("前置条件：该日期应有可约号源").isGreaterThan(0);
        String visitTime = slots.get(0).path("visitTime").asText();

        String created = mvc.perform(post("/api/bookings")
                        .header("Authorization", "Bearer " + patientToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(Map.of(
                                "hospitalCode", "Z2-JFL",
                                "department", "内分泌科",
                                "visitTime", visitTime))))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        JsonNode order = json.readTree(created).path("data");
        long bookingId = order.path("id").asLong();
        long recordId = -1;

        try {
            assertThat(order.path("doctorId").isNull()).isFalse();
            assertThat(order.path("doctorId").asLong()).isGreaterThan(0);

            String queueBody = mvc.perform(get("/api/doctor/queue")
                            .param("date", day.toString())
                            .header("Authorization", "Bearer " + doctorToken))
                    .andExpect(status().isOk())
                    .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
            JsonNode queue = json.readTree(queueBody).path("data");
            boolean found = false;
            for (JsonNode it : queue) {
                if (it.path("bookingId").asLong() == bookingId) {
                    found = true;
                    assertThat(it.path("department").asText()).isEqualTo("内分泌科");
                }
            }
            assertThat(found).as("新预约必须出现在归属医生的今日队列中").isTrue();

            mvc.perform(get("/api/doctor/queue")
                            .header("Authorization", "Bearer " + patientToken))
                    .andExpect(status().isForbidden());

            mvc.perform(post("/api/doctor/queue/" + bookingId + "/complete")
                            .header("Authorization", "Bearer " + doctorToken))
                    .andExpect(status().isOk());
            assertThat(bookingMapper.selectById(bookingId).getStatus())
                    .isEqualTo(BookingOrder.STATUS_COMPLETED);

            String noteBody = mvc.perform(post("/api/doctor/queue/" + bookingId + "/notes")
                            .header("Authorization", "Bearer " + doctorToken)
                            .contentType(MediaType.APPLICATION_JSON)
                            .content(json.writeValueAsString(Map.of(
                                    "diagnosisBrief", "复诊：血糖控制可",
                                    "note", "继续饮食控制，三个月后复查糖化血红蛋白"))))
                    .andExpect(status().isOk())
                    .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
            recordId = json.readTree(noteBody).path("data").path("id").asLong();
            assertThat(recordId).isGreaterThan(0);

            String recordsBody = mvc.perform(get("/api/patient/records")
                            .header("Authorization", "Bearer " + patientToken))
                    .andExpect(status().isOk())
                    .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
            assertThat(recordsBody).contains("复诊：血糖控制可");

            String recordDetail = mvc.perform(get("/api/doctor/patients/" + 1 + "/records/" + recordId)
                            .header("Authorization", "Bearer " + doctorToken))
                    .andExpect(status().isOk())
                    .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
            assertThat(recordDetail).contains("继续饮食控制");

            long doctorId = order.path("doctorId").asLong();
            String followUp = mvc.perform(post("/api/doctor/care/1/followups")
                            .header("Authorization", "Bearer " + doctorToken)
                            .contentType(MediaType.APPLICATION_JSON)
                            .content(json.writeValueAsString(Map.of(
                                    "title", "复诊随访",
                                    "content", "三个月后复查糖化血红蛋白",
                                    "dueDate", LocalDate.now().plusDays(90).toString()))))
                    .andExpect(status().isOk())
                    .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
            long followUpId = json.readTree(followUp).path("data").path("id").asLong();
            assertThat(followUpId).isGreaterThan(0);

            mvc.perform(post("/api/doctor/care/1/messages")
                            .header("Authorization", "Bearer " + doctorToken)
                            .contentType(MediaType.APPLICATION_JSON)
                            .content(json.writeValueAsString(Map.of("content", "请按时复查"))))
                    .andExpect(status().isOk());

            String patientFollowUps = mvc.perform(get("/api/patient/care/followups")
                            .header("Authorization", "Bearer " + patientToken))
                    .andExpect(status().isOk())
                    .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
            assertThat(patientFollowUps).contains("复诊随访");
            mvc.perform(post("/api/patient/care/followups/" + followUpId + "/done")
                            .header("Authorization", "Bearer " + patientToken))
                    .andExpect(status().isOk());

            mvc.perform(post("/api/patient/care/followups/" + followUpId + "/feedback")
                            .header("Authorization", "Bearer " + patientToken)
                            .contentType(MediaType.APPLICATION_JSON)
                            .content(json.writeValueAsString(Map.of(
                                    "symptomChange", "BETTER",
                                    "symptomNote", "头晕比之前轻",
                                    "medicationAdherence", "REGULAR",
                                    "rechecked", true,
                                    "recheckedDate", LocalDate.now().toString(),
                                    "note", "已复查血糖"))))
                    .andExpect(status().isOk());

            String doctorFeedbacks = mvc.perform(get("/api/doctor/care/1/feedbacks")
                            .header("Authorization", "Bearer " + doctorToken))
                    .andExpect(status().isOk())
                    .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
            assertThat(doctorFeedbacks).contains("BETTER").contains("头晕比之前轻");

            String patientMessages = mvc.perform(get("/api/patient/care/messages")
                            .header("Authorization", "Bearer " + patientToken))
                    .andExpect(status().isOk())
                    .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
            assertThat(patientMessages).contains("请按时复查");
            mvc.perform(post("/api/patient/care/messages")
                            .header("Authorization", "Bearer " + patientToken)
                            .contentType(MediaType.APPLICATION_JSON)
                            .content(json.writeValueAsString(Map.of(
                                    "receiverId", doctorId, "content", "收到，谢谢医生"))))
                    .andExpect(status().isOk());
        } finally {
            if (recordId > 0) {
                recordMapper.deleteById(recordId);
            }
            bookingMapper.deleteById(bookingId);
        }
    }
}
