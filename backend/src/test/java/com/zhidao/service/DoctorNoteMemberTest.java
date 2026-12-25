package com.zhidao.service;

import com.zhidao.dto.DoctorNoteRequest;
import com.zhidao.entity.BookingOrder;
import com.zhidao.entity.FamilyMember;
import com.zhidao.entity.MedicalRecord;
import com.zhidao.entity.SysUser;
import com.zhidao.mapper.BookingOrderMapper;
import com.zhidao.mapper.FamilyMemberMapper;
import com.zhidao.mapper.MedicalRecordMapper;
import com.zhidao.mapper.SysUserMapper;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDateTime;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

@SpringBootTest
@Transactional
@DisplayName("医生接诊记录归属：家庭成员预约的接诊记录必须继承 memberId")
class DoctorNoteMemberTest {

    @Autowired
    private DoctorPatientService doctorPatientService;

    @Autowired
    private SysUserMapper userMapper;

    @Autowired
    private FamilyMemberMapper familyMemberMapper;

    @Autowired
    private BookingOrderMapper bookingMapper;

    @Autowired
    private MedicalRecordMapper recordMapper;

    @AfterEach
    void clearSecurityContext() {
        SecurityContextHolder.clearContext();
    }

    @Test
    @DisplayName("家庭成员预约写接诊记录时，MedicalRecord.memberId 与 BookingOrder.memberId 一致")
    void writeNoteInheritsFamilyMemberId() {
        SysUser doctor = new SysUser();
        doctor.setUsername("doctor_member_test");
        doctor.setDisplayName("测试医生");
        doctor.setPasswordHash("unused");
        doctor.setRole("DOCTOR");
        doctor.setEnabled(true);
        userMapper.insert(doctor);

        SysUser patient = new SysUser();
        patient.setUsername("patient_member_test");
        patient.setDisplayName("测试主账号");
        patient.setPasswordHash("unused");
        patient.setRole("PATIENT");
        patient.setEnabled(true);
        userMapper.insert(patient);

        FamilyMember member = new FamilyMember();
        member.setOwnerUserId(patient.getId());
        member.setName("测试家人");
        member.setRelation("父母");
        member.setAllergyJson("[]");
        member.setChronicJson("[]");
        member.setMedicationJson("[]");
        familyMemberMapper.insert(member);

        BookingOrder order = new BookingOrder();
        order.setUserId(patient.getId());
        order.setMemberId(member.getId());
        order.setDoctorId(doctor.getId());
        order.setHospitalCode("Z2-JFL");
        order.setDepartment("心血管内科");
        order.setVisitTime(LocalDateTime.now().plusDays(1));
        order.setStatus(BookingOrder.STATUS_CONFIRMED);
        order.setVersion(0);
        bookingMapper.insert(order);

        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(
                        doctor.getId(),
                        null,
                        List.of(new SimpleGrantedAuthority("ROLE_DOCTOR"))));

        MedicalRecord created = doctorPatientService.writeNote(
                order.getId(),
                new DoctorNoteRequest("血压控制良好", "继续规律服药并两周后复诊"),
                "127.0.0.1");

        assertThat(created.getId()).isNotNull();
        assertThat(created.getUserId()).isEqualTo(patient.getId());
        assertThat(created.getMemberId())
                .as("接诊记录必须归属到预约单对应的家庭成员，而不是主账号")
                .isEqualTo(member.getId());

        MedicalRecord persisted = recordMapper.selectById(created.getId());
        assertThat(persisted).isNotNull();
        assertThat(persisted.getMemberId()).isEqualTo(member.getId());
        assertThat(persisted.getSource()).isEqualTo("DOCTOR");
    }

    @Test
    @DisplayName("本人预约（memberId 为空）写接诊记录时，MedicalRecord.memberId 仍为 null")
    void writeNoteKeepsNullMemberIdForSelfBooking() {
        SysUser doctor = new SysUser();
        doctor.setUsername("doctor_self_test");
        doctor.setDisplayName("测试医生2");
        doctor.setPasswordHash("unused");
        doctor.setRole("DOCTOR");
        doctor.setEnabled(true);
        userMapper.insert(doctor);

        SysUser patient = new SysUser();
        patient.setUsername("patient_self_test");
        patient.setDisplayName("测试患者");
        patient.setPasswordHash("unused");
        patient.setRole("PATIENT");
        patient.setEnabled(true);
        userMapper.insert(patient);

        BookingOrder order = new BookingOrder();
        order.setUserId(patient.getId());
        order.setMemberId(null);
        order.setDoctorId(doctor.getId());
        order.setHospitalCode("Z2-JFL");
        order.setDepartment("内分泌科");
        order.setVisitTime(LocalDateTime.now().plusDays(1));
        order.setStatus(BookingOrder.STATUS_CONFIRMED);
        order.setVersion(0);
        bookingMapper.insert(order);

        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(
                        doctor.getId(),
                        null,
                        List.of(new SimpleGrantedAuthority("ROLE_DOCTOR"))));

        MedicalRecord created = doctorPatientService.writeNote(
                order.getId(),
                new DoctorNoteRequest("空腹血糖稳定", "注意饮食控制"),
                "127.0.0.1");

        assertThat(created.getMemberId()).isNull();
        MedicalRecord persisted = recordMapper.selectById(created.getId());
        assertThat(persisted).isNotNull();
        assertThat(persisted.getMemberId()).isNull();
    }
}
