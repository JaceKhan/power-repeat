"use client";

import { FormEvent, useEffect, useMemo, useState } from "react";
import type {
  ActionItem,
  ActionStatus,
  Category,
  DeadlineKind,
  FlowState,
  Meeting,
  SessionUser,
  Student
} from "@/lib/types";
import { CATEGORIES, DEADLINE_KINDS, STATUSES } from "@/lib/types";
import { categoryClass, formatDeadline, statusClass } from "@/lib/data-client";

type AppState = FlowState & { currentUser: SessionUser };

type ActionForm = {
  meetingId: string;
  category: Category;
  title: string;
  assignee: string;
  deadlineKind: DeadlineKind;
  deadlineDate: string;
  note: string;
  studentIds: string[];
};

type StudentForm = {
  name: string;
  nameEn: string;
  className: string;
  allergy: string;
  parentNote: string;
  tags: string;
};

const defaultActionForm = (meetings: Meeting[]): ActionForm => ({
  meetingId: meetings[0]?.id ?? "",
  category: "학생관리",
  title: "",
  assignee: "담당 선생님",
  deadlineKind: "이번 주",
  deadlineDate: "",
  note: "",
  studentIds: []
});

const defaultStudentForm = (): StudentForm => ({
  name: "",
  nameEn: "",
  className: "",
  allergy: "",
  parentNote: "",
  tags: ""
});

export default function TeacherFlowPage() {
  const [currentUser, setCurrentUser] = useState<SessionUser | null>(null);
  const [actions, setActions] = useState<ActionItem[]>([]);
  const [students, setStudents] = useState<Student[]>([]);
  const [meetings, setMeetings] = useState<Meeting[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [loginForm, setLoginForm] = useState({ email: "jamie", password: "flow1234" });
  const [view, setView] = useState<"all" | "mine" | "student-focus">("student-focus");
  const [query, setQuery] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<"all" | Category>("all");
  const [statusFilter, setStatusFilter] = useState<"all" | ActionStatus>("all");
  const [meetingFilter, setMeetingFilter] = useState<"all" | string>("all");
  const [selectedStudentId, setSelectedStudentId] = useState<string>("");
  const [studentQuery, setStudentQuery] = useState("");
  const [actionForm, setActionForm] = useState<ActionForm>(defaultActionForm([]));
  const [studentForm, setStudentForm] = useState<StudentForm>(defaultStudentForm());

  const applyState = (state: AppState) => {
    setCurrentUser(state.currentUser);
    setActions(state.actions);
    setStudents(state.students);
    setMeetings(state.meetings);
    setActionForm((current) => ({
      ...current,
      meetingId: current.meetingId || state.meetings[0]?.id || ""
    }));
    if (!selectedStudentId && state.students[0]) {
      setSelectedStudentId(state.students[0].id);
    }
  };

  const loadState = async () => {
    const response = await fetch("/api/state");
    if (!response.ok) {
      setCurrentUser(null);
      setLoading(false);
      return;
    }
    const state = (await response.json()) as AppState;
    applyState(state);
    setLoading(false);
  };

  useEffect(() => {
    void loadState();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selectedStudent = useMemo(
    () => students.find((student) => student.id === selectedStudentId) ?? null,
    [selectedStudentId, students]
  );

  const filteredStudents = useMemo(() => {
    const needle = studentQuery.trim().toLowerCase();
    return students.filter((student) => {
      if (!student.active) return false;
      if (!needle) return true;
      return (
        student.name.toLowerCase().includes(needle) ||
        student.nameEn?.toLowerCase().includes(needle) ||
        student.className.toLowerCase().includes(needle) ||
        student.tags.some((tag) => tag.toLowerCase().includes(needle))
      );
    });
  }, [studentQuery, students]);

  const filteredActions = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return actions.filter((action) => {
      if (categoryFilter !== "all" && action.category !== categoryFilter) return false;
      if (statusFilter !== "all" && action.status !== statusFilter) return false;
      if (meetingFilter !== "all" && action.meetingId !== meetingFilter) return false;
      if (view === "mine" && currentUser && !action.assignee.includes(currentUser.name)) {
        if (action.assignee !== "담당 선생님" && action.assignee !== "전체 선생님") return false;
      }
      if (view === "student-focus") {
        if (selectedStudentId) {
          if (!action.studentIds.includes(selectedStudentId)) return false;
        } else if (action.studentIds.length === 0 && action.category !== "학생관리") {
          return false;
        }
      }
      if (!needle) return true;
      const studentNames = action.studentIds
        .map((id) => students.find((student) => student.id === id)?.name ?? "")
        .join(" ");
      return (
        action.title.toLowerCase().includes(needle) ||
        action.note.toLowerCase().includes(needle) ||
        action.assignee.toLowerCase().includes(needle) ||
        action.id.toLowerCase().includes(needle) ||
        studentNames.toLowerCase().includes(needle)
      );
    });
  }, [
    actions,
    categoryFilter,
    statusFilter,
    meetingFilter,
    query,
    view,
    currentUser,
    selectedStudentId,
    students
  ]);

  const counts = useMemo(() => {
    const studentActions = actions.filter((action) => action.studentIds.length > 0 || action.category === "학생관리");
    return {
      all: actions.length,
      doing: actions.filter((action) => action.status === "진행중").length,
      urgent: actions.filter((action) => action.deadlineKind === "즉시" || action.deadlineKind === "오늘").length,
      students: students.filter((student) => student.active).length,
      studentActions: studentActions.length
    };
  }, [actions, students]);

  const login = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setNotice("");
    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(loginForm)
      });
      if (!response.ok) {
        throw new Error("login failed");
      }
      await loadState();
      setNotice("로그인되었습니다. 학생 관리 Flow를 확인하세요.");
    } catch {
      setNotice("로그인에 실패했습니다. 아이디/비밀번호를 확인해 주세요.");
    } finally {
      setSaving(false);
    }
  };

  const logout = async () => {
    await fetch("/api/auth/logout", { method: "POST" });
    setCurrentUser(null);
    setActions([]);
    setStudents([]);
    setMeetings([]);
  };

  const createAction = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setNotice("");
    try {
      const response = await fetch("/api/actions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(actionForm)
      });
      if (!response.ok) {
        const payload = (await response.json()) as { error?: string };
        throw new Error(payload.error || "create failed");
      }
      const created = (await response.json()) as ActionItem;
      setActions((current) => [created, ...current]);
      setActionForm(defaultActionForm(meetings));
      setNotice(`${created.id} 할 일이 공유되었습니다.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "할 일 등록에 실패했습니다.");
    } finally {
      setSaving(false);
    }
  };

  const patchAction = async (id: string, patch: Partial<ActionItem>) => {
    setSaving(true);
    try {
      const response = await fetch("/api/actions", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, ...patch })
      });
      if (!response.ok) {
        throw new Error("update failed");
      }
      const updated = (await response.json()) as ActionItem;
      setActions((current) => current.map((action) => (action.id === id ? updated : action)));
    } catch {
      setNotice("상태 변경에 실패했습니다.");
    } finally {
      setSaving(false);
    }
  };

  const createStudent = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setNotice("");
    try {
      const response = await fetch("/api/students", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: studentForm.name,
          nameEn: studentForm.nameEn,
          className: studentForm.className,
          allergy: studentForm.allergy,
          parentNote: studentForm.parentNote,
          tags: studentForm.tags
            .split(",")
            .map((tag) => tag.trim())
            .filter(Boolean)
        })
      });
      if (!response.ok) {
        throw new Error("create student failed");
      }
      const student = (await response.json()) as Student;
      setStudents((current) => [student, ...current]);
      setSelectedStudentId(student.id);
      setStudentForm(defaultStudentForm());
      setNotice(`${student.name} 학생이 등록되었습니다.`);
    } catch {
      setNotice("학생 등록에 실패했습니다.");
    } finally {
      setSaving(false);
    }
  };

  const toggleStudentOnAction = (studentId: string) => {
    setActionForm((current) => ({
      ...current,
      studentIds: current.studentIds.includes(studentId)
        ? current.studentIds.filter((id) => id !== studentId)
        : [...current.studentIds, studentId]
    }));
  };

  if (loading) {
    return (
      <main className="app-shell">
        <p className="empty">교무 Flow를 불러오는 중…</p>
      </main>
    );
  }

  if (!currentUser) {
    return (
      <main className="app-shell">
        <section className="login-screen">
          <div className="login-hero">
            <h1>
              교무 <span>Flow</span>
            </h1>
            <p>
              선생님들이 회의에서 나온 할 일을 공유하고, 학생 관리를 중심으로 상태를 함께
              추적하는 업무 프로그램입니다. 엑셀의 액션ID·회의ID·카테고리·담당·마감·상태를 그대로
              옮겼습니다.
            </p>
          </div>
          <form className="login-card" onSubmit={login}>
            <h2>선생님 로그인</h2>
            <label>
              아이디
              <input
                value={loginForm.email}
                onChange={(event) => setLoginForm((current) => ({ ...current, email: event.target.value }))}
                placeholder="jamie"
                autoComplete="username"
              />
            </label>
            <label>
              비밀번호
              <input
                type="password"
                value={loginForm.password}
                onChange={(event) =>
                  setLoginForm((current) => ({ ...current, password: event.target.value }))
                }
                placeholder="비밀번호"
                autoComplete="current-password"
              />
            </label>
            <button className="primary-button" disabled={saving} type="submit">
              {saving ? "로그인 중…" : "Flow 시작"}
            </button>
            <p className="login-hint">
              데모: `jamie` / `flow1234` · `director` / `flow1234` · `jessica` / `flow1234`
            </p>
            {notice ? <div className="notice">{notice}</div> : null}
          </form>
        </section>
      </main>
    );
  }

  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="brand-lockup">
          <h1 className="brand-title">
            교무 <span>Flow</span>
          </h1>
          <p className="brand-copy">
            주 업무는 학생 관리. 회의 액션을 공유하고, 담당·마감·상태를 한곳에서 이어갑니다.
          </p>
        </div>
        <div className="user-chip">
          <div>
            <strong>{currentUser.name}</strong>
            <small>
              {currentUser.role} · {currentUser.email}
            </small>
          </div>
          <button className="ghost-button" type="button" onClick={() => void logout()}>
            로그아웃
          </button>
        </div>
      </header>

      {notice ? <div className="notice">{notice}</div> : null}

      <div className="workspace">
        <aside className="side-nav">
          <h2>보기</h2>
          <p>엑셀 업무판을 Flow처럼 공유합니다.</p>
          <button
            className={`nav-button ${view === "student-focus" ? "active" : ""}`}
            type="button"
            onClick={() => setView("student-focus")}
          >
            <span>학생 관리</span>
            <small>{counts.studentActions}</small>
          </button>
          <button
            className={`nav-button ${view === "all" ? "active" : ""}`}
            type="button"
            onClick={() => setView("all")}
          >
            <span>전체 할 일</span>
            <small>{counts.all}</small>
          </button>
          <button
            className={`nav-button ${view === "mine" ? "active" : ""}`}
            type="button"
            onClick={() => setView("mine")}
          >
            <span>내 담당</span>
            <small>{currentUser.name}</small>
          </button>
          <div className="stats-stack">
            <div className="stat-pill">
              <span>진행중</span>
              <strong>{counts.doing}</strong>
            </div>
            <div className="stat-pill">
              <span>즉시/오늘</span>
              <strong>{counts.urgent}</strong>
            </div>
            <div className="stat-pill">
              <span>등록 학생</span>
              <strong>{counts.students}</strong>
            </div>
          </div>
        </aside>

        <section className="main-panel">
          <div className="panel-heading">
            <div>
              <h2>{view === "student-focus" ? "학생 관리 할 일" : "공유 할 일판"}</h2>
              <p className="section-lead">
                액션ID · 회의ID · 카테고리 · 담당자 · 마감 · 상태 · 비고
              </p>
            </div>
            <span className="chip st-doing">{filteredActions.length}건</span>
          </div>

          <div className="filters">
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="할 일·학생·담당 검색"
            />
            <select
              value={categoryFilter}
              onChange={(event) => setCategoryFilter(event.target.value as "all" | Category)}
            >
              <option value="all">카테고리 전체</option>
              {CATEGORIES.map((category) => (
                <option key={category} value={category}>
                  {category}
                </option>
              ))}
            </select>
            <select
              value={statusFilter}
              onChange={(event) => setStatusFilter(event.target.value as "all" | ActionStatus)}
            >
              <option value="all">상태 전체</option>
              {STATUSES.map((status) => (
                <option key={status} value={status}>
                  {status}
                </option>
              ))}
            </select>
            <select
              value={meetingFilter}
              onChange={(event) => setMeetingFilter(event.target.value)}
            >
              <option value="all">회의 전체</option>
              {meetings.map((meeting) => (
                <option key={meeting.id} value={meeting.id}>
                  {meeting.id} · {meeting.title}
                </option>
              ))}
            </select>
            <button className="soft-button" type="button" onClick={() => setSelectedStudentId("")}>
              학생 선택 해제
            </button>
          </div>

          <form className="composer" onSubmit={createAction}>
            <strong>새 할 일 공유</strong>
            <label>
              할 일
              <input
                value={actionForm.title}
                onChange={(event) => setActionForm((current) => ({ ...current, title: event.target.value }))}
                placeholder="예: 송지한 글루텐 간식 금지 · 대체 간식 제공"
                required
              />
            </label>
            <div className="composer-grid">
              <label>
                회의
                <select
                  value={actionForm.meetingId}
                  onChange={(event) =>
                    setActionForm((current) => ({ ...current, meetingId: event.target.value }))
                  }
                >
                  {meetings.map((meeting) => (
                    <option key={meeting.id} value={meeting.id}>
                      {meeting.id} · {meeting.title}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                카테고리
                <select
                  value={actionForm.category}
                  onChange={(event) =>
                    setActionForm((current) => ({
                      ...current,
                      category: event.target.value as Category
                    }))
                  }
                >
                  {CATEGORIES.map((category) => (
                    <option key={category} value={category}>
                      {category}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                담당자
                <input
                  value={actionForm.assignee}
                  onChange={(event) =>
                    setActionForm((current) => ({ ...current, assignee: event.target.value }))
                  }
                  placeholder="원장 / Native teacher / 송구"
                />
              </label>
              <label>
                마감 유형
                <select
                  value={actionForm.deadlineKind}
                  onChange={(event) =>
                    setActionForm((current) => ({
                      ...current,
                      deadlineKind: event.target.value as DeadlineKind
                    }))
                  }
                >
                  {DEADLINE_KINDS.map((kind) => (
                    <option key={kind} value={kind}>
                      {kind === "date" ? "날짜 지정" : kind}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                마감일
                <input
                  type="date"
                  value={actionForm.deadlineDate}
                  disabled={actionForm.deadlineKind !== "date"}
                  onChange={(event) =>
                    setActionForm((current) => ({ ...current, deadlineDate: event.target.value }))
                  }
                />
              </label>
              <label>
                비고
                <input
                  value={actionForm.note}
                  onChange={(event) => setActionForm((current) => ({ ...current, note: event.target.value }))}
                  placeholder="관찰 메모, 학부모 의견 등"
                />
              </label>
            </div>
            <div className="chip-row">
              {students
                .filter((student) => student.active)
                .map((student) => (
                  <button
                    key={student.id}
                    className={`chip student-link ${
                      actionForm.studentIds.includes(student.id) ? "st-doing" : ""
                    }`}
                    type="button"
                    onClick={() => toggleStudentOnAction(student.id)}
                  >
                    {student.name}
                  </button>
                ))}
            </div>
            <div className="composer-actions">
              <button className="primary-button" disabled={saving} type="submit">
                할 일 등록
              </button>
            </div>
          </form>

          <div className="action-table">
            <div className="action-row header">
              <span>액션ID</span>
              <span>회의ID</span>
              <span>할 일</span>
              <span>담당자</span>
              <span>마감</span>
              <span>상태</span>
            </div>
            {filteredActions.length ? (
              filteredActions.map((action) => (
                <article className="action-row" key={action.id}>
                  <strong>{action.id}</strong>
                  <span>{action.meetingId}</span>
                  <div className="action-main">
                    <div className="chip-row">
                      <span className={`chip ${categoryClass(action.category)}`}>{action.category}</span>
                      {action.studentIds.map((studentId) => {
                        const student = students.find((item) => item.id === studentId);
                        if (!student) return null;
                        return (
                          <button
                            key={studentId}
                            className="chip student-link"
                            type="button"
                            onClick={() => {
                              setSelectedStudentId(studentId);
                              setView("student-focus");
                            }}
                          >
                            {student.name}
                          </button>
                        );
                      })}
                    </div>
                    <strong>{action.title}</strong>
                    {action.note ? <p className="action-meta">{action.note}</p> : null}
                  </div>
                  <span>{action.assignee}</span>
                  <span className={`chip deadline-${action.deadlineKind}`}>{formatDeadline(action)}</span>
                  <span className={`chip ${statusClass(action.status)}`}>{action.status}</span>
                  <div className="row-actions">
                    {STATUSES.map((status) => (
                      <button
                        key={status}
                        type="button"
                        disabled={saving || action.status === status}
                        onClick={() => void patchAction(action.id, { status })}
                      >
                        {status}
                      </button>
                    ))}
                  </div>
                </article>
              ))
            ) : (
              <p className="empty">조건에 맞는 할 일이 없습니다.</p>
            )}
          </div>
        </section>

        <aside className="student-panel">
          <h2>학생 허브</h2>
          <p className="section-lead">학생을 고르면 관련 할 일만 모입니다.</p>
          <div className="student-search">
            <input
              value={studentQuery}
              onChange={(event) => setStudentQuery(event.target.value)}
              placeholder="이름·반·태그 검색"
            />
          </div>
          <div className="student-list">
            {filteredStudents.map((student) => (
              <button
                key={student.id}
                className={`student-card ${selectedStudentId === student.id ? "active" : ""}`}
                type="button"
                onClick={() => {
                  setSelectedStudentId(student.id);
                  setView("student-focus");
                }}
              >
                <strong>
                  {student.name}
                  {student.nameEn ? ` · ${student.nameEn}` : ""}
                </strong>
                <small>
                  {student.className}
                  {student.allergy ? ` · 알레르기: ${student.allergy}` : ""}
                </small>
                <div className="chip-row">
                  {student.tags.map((tag) => (
                    <span className="chip student-link" key={tag}>
                      {tag}
                    </span>
                  ))}
                </div>
              </button>
            ))}
          </div>

          {selectedStudent ? (
            <div className="student-detail">
              <h3>
                {selectedStudent.name}
                {selectedStudent.nameEn ? ` (${selectedStudent.nameEn})` : ""}
              </h3>
              <small>반: {selectedStudent.className}</small>
              {selectedStudent.allergy ? <small>알레르기: {selectedStudent.allergy}</small> : null}
              {selectedStudent.parentNote ? <small>{selectedStudent.parentNote}</small> : null}
              <small>
                연결 할 일{" "}
                {actions.filter((action) => action.studentIds.includes(selectedStudent.id)).length}건
              </small>
            </div>
          ) : null}

          <form className="student-form" onSubmit={createStudent}>
            <strong>학생 등록</strong>
            <label>
              이름
              <input
                value={studentForm.name}
                onChange={(event) => setStudentForm((current) => ({ ...current, name: event.target.value }))}
                required
              />
            </label>
            <label>
              영문/별칭
              <input
                value={studentForm.nameEn}
                onChange={(event) =>
                  setStudentForm((current) => ({ ...current, nameEn: event.target.value }))
                }
              />
            </label>
            <label>
              반
              <input
                value={studentForm.className}
                onChange={(event) =>
                  setStudentForm((current) => ({ ...current, className: event.target.value }))
                }
                required
              />
            </label>
            <label>
              알레르기
              <input
                value={studentForm.allergy}
                onChange={(event) =>
                  setStudentForm((current) => ({ ...current, allergy: event.target.value }))
                }
              />
            </label>
            <label>
              학부모/메모
              <textarea
                rows={2}
                value={studentForm.parentNote}
                onChange={(event) =>
                  setStudentForm((current) => ({ ...current, parentNote: event.target.value }))
                }
              />
            </label>
            <label>
              태그 (쉼표)
              <input
                value={studentForm.tags}
                onChange={(event) => setStudentForm((current) => ({ ...current, tags: event.target.value }))}
                placeholder="관찰, 주의"
              />
            </label>
            <button className="primary-button" disabled={saving} type="submit">
              학생 추가
            </button>
          </form>
        </aside>
      </div>
    </main>
  );
}
