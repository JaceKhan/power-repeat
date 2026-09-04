# 교무 Flow

선생님들이 공유하는 **학생 관리 중심** 업무 프로그램입니다.  
Power Repeat(리딩 숙제 녹음)과 **완전히 별개**입니다.

## 엑셀 업무판을 Flow로

기존 스프레드시트 컬럼을 그대로 옮겼습니다.

| 컬럼 | 설명 |
| --- | --- |
| 액션ID | `A001` 형식 자동 발급 |
| 회의ID | 회의/안건 묶음 (`M001`, `N001` …) |
| 카테고리 | 이벤트/특강 · 학생관리 · 학부모소통 · 수업관리 · 홍보/성과 |
| 할 일 | 공유 업무 본문 |
| 담당자 | 원장 / Native / 담당 선생님 등 |
| 마감일 | 즉시 · 오늘 · 이번 주 · 관찰 · 미정 · 날짜 |
| 상태 | 예정 · 진행중 · 완료 · 보류 |
| 비고 | 관찰 메모, 학부모 의견 등 |

주 화면은 **학생 허브**입니다. 학생을 고르면 연결된 할 일만 모입니다.

## 실행

Power Repeat와 포트를 분리합니다 (`3001`).

```bash
cd teacher-flow
npm run dev
```

브라우저: `http://localhost:3001`

## 데모 계정

| 이름 | 아이디 | 비밀번호 |
| --- | --- | --- |
| Jamie | `jamie` | `flow1234` |
| 원장 | `director` | `flow1234` |
| Jessica | `jessica` | `flow1234` |
| 송구 | `songgu` | `flow1234` |

## 저장

로컬 JSON: `teacher-flow/.data/teacher-flow.json`  
(데모/시연용. Git에 포함하지 않습니다.)

## 검증

```bash
cd teacher-flow
npm run typecheck
npm run build
```
