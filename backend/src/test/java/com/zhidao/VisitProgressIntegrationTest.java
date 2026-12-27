package com.zhidao;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

import java.nio.charset.StandardCharsets;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * 就诊流程进度接口测试。
 *
 * <p>锁住的回归：「撤销标记」是逻辑删除（deleted=1），而唯一索引
 * (user_id, booking_id, nav_key) 不包含 deleted。撤销后重新标记同一步，
 * 如果查询只看活跃行，就会走 insert 并撞唯一索引 → 500，
 * 界面上表现为「点了没反应」。
 */
@SpringBootTest
@AutoConfigureMockMvc
class VisitProgressIntegrationTest {

    @Autowired
    private MockMvc mvc;

    @Autowired
    private ObjectMapper json;

    private String token;
    private long bookingId;

    @BeforeEach
    void setUp() throws Exception {
        String login = mvc.perform(post("/api/auth/login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"username\":\"demo\",\"password\":\"demo1234\"}"))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        token = json.readTree(login).path("data").path("token").asText();

        String bookings = mvc.perform(get("/api/bookings").header("Authorization", "Bearer " + token))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        JsonNode list = json.readTree(bookings).path("data");
        assertThat(list.isArray()).as("种子数据里 demo 至少有一张预约单").isTrue();
        assertThat(list.size()).isGreaterThan(0);
        bookingId = list.get(0).path("id").asLong();
    }

    private JsonNode mark(String navKey, String state) throws Exception {
        String payload = json.writeValueAsString(java.util.Map.of("navKey", navKey, "state", state));
        MvcResult r = mvc.perform(post("/api/bookings/{id}/progress", bookingId)
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(payload))
                .andReturn();
        assertThat(r.getResponse().getStatus()).as("标记接口不应返回 5xx").isEqualTo(200);
        return json.readTree(r.getResponse().getContentAsString(StandardCharsets.UTF_8));
    }

    @Test
    @DisplayName("撤销后重新标记同一步应成功，而不是撞唯一索引 500")
    void remarkAfterClearSucceeds() throws Exception {
        String key = "REGISTER";
        try {
            JsonNode first = mark(key, "DONE");
            assertThat(first.path("code").asInt()).isZero();
            assertThat(first.path("data").path("progress").path(key).asText()).isEqualTo("DONE");

            JsonNode cleared = mark(key, "");
            assertThat(cleared.path("code").asInt()).isZero();
            assertThat(cleared.path("data").path("progress").has(key)).isFalse();

            // 关键回归：逻辑删除的旧行还在表里，但唯一索引不允许再插一行
            JsonNode again = mark(key, "DONE");
            assertThat(again.path("code").asInt()).isZero();
            assertThat(again.path("data").path("progress").path(key).asText()).isEqualTo("DONE");

            JsonNode skipped = mark(key, "SKIPPED");
            assertThat(skipped.path("code").asInt()).isZero();
            assertThat(skipped.path("data").path("progress").path(key).asText()).isEqualTo("SKIPPED");
        } finally {
            mark(key, "");
        }
    }

    @Test
    @DisplayName("撤销后 GET 进度不包含该步骤，重新标记后又能读到")
    void getReflectsClearAndRemark() throws Exception {
        String key = "PHARMACY";
        try {
            mark(key, "DONE");
            mark(key, "");

            String afterClear = mvc.perform(get("/api/bookings/{id}/progress", bookingId)
                            .header("Authorization", "Bearer " + token))
                    .andExpect(status().isOk())
                    .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
            assertThat(json.readTree(afterClear).path("data").has(key)).isFalse();

            mark(key, "DONE");
            String afterRemark = mvc.perform(get("/api/bookings/{id}/progress", bookingId)
                            .header("Authorization", "Bearer " + token))
                    .andExpect(status().isOk())
                    .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
            assertThat(json.readTree(afterRemark).path("data").path(key).asText()).isEqualTo("DONE");
        } finally {
            mark(key, "");
        }
    }
}
