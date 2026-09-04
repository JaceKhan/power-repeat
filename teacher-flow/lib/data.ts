import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { listTeachers } from "@/lib/auth";
import type {
  ActionItem,
  ActionStatus,
  Category,
  DeadlineKind,
  FlowState,
  Meeting,
  Student
} from "@/lib/types";
import { CATEGORIES, DEADLINE_KINDS, STATUSES } from "@/lib/types";

const DATA_DIR = process.env.TEACHER_FLOW_DATA_DIR || path.join(process.cwd(), ".data");
const DB_FILE = path.join(DATA_DIR, "teacher-flow.json");

const seedStudents: Student[] = [
  {
    id: "st-jiwoo",
    name: "지우",
    nameEn: "Ji-woo",
    className: "A반",
    tags: ["학부모소통"],
    active: true,
    createdAt: "2024-08-01T00:00:00.000Z"
  },
  {
    id: "st-ahin",
    name: "아인",
    nameEn: "Ahin",
    className: "B반",
    tags: ["관찰", "레벨업"],
    parentNote: "어머니: 수업이 조금 쉽다고 하심",
    active: true,
    createdAt: "2024-08-01T00:00:00.000Z"
  },
  {
    id: "st-siyun",
    name: "시윤",
    nameEn: "Si-yun",
    className: "B반",
    tags: ["관찰"],
    active: true,
    createdAt: "2024-08-01T00:00:00.000Z"
  },
  {
    id: "st-jihan",
    name: "송지한",
    nameEn: "Song Ji-han",
    className: "A12",
    tags: ["알레르기", "주의"],
    allergy: "글루텐",
    parentNote: "첫 심각한 알레르기 케이스 (글루텐)",
    active: true,
    createdAt: "2024-08-01T00:00:00.000Z"
  },
  {
    id: "st-yoonjun",
    name: "윤준",
    nameEn: "Yoon-jun",
    className: "C반",
    tags: ["부정행위", "주의"],
    parentNote: "답안 통째로 외운 것 목격됨",
    active: true,
    createdAt: "2024-08-01T00:00:00.000Z"
  },
  {
    id: "st-junny",
    name: "주니",
    nameEn: "Junny",
    className: "A반",
    tags: ["행동", "관찰"],
    parentNote: "주 방해꾼 · 어머니 협조적",
    active: true,
    createdAt: "2024-08-01T00:00:00.000Z"
  },
  {
    id: "st-joan",
    name: "조안",
    nameEn: "Joan",
    className: "A반",
    tags: ["관찰"],
    active: true,
    createdAt: "2024-08-01T00:00:00.000Z"
  },
  {
    id: "st-yuchan",
    name: "김유찬",
    nameEn: "Kim Yu-chan",
    className: "B반",
    tags: ["휴대폰"],
    active: true,
    createdAt: "2024-08-01T00:00:00.000Z"
  },
  {
    id: "st-dayeon",
    name: "유다연",
    nameEn: "Yoo Da-yeon",
    className: "신입",
    tags: ["신입", "레벨업"],
    active: true,
    createdAt: "2024-08-01T00:00:00.000Z"
  }
];

const seedMeetings: Meeting[] = [
  {
    id: "M001",
    title: "주간 운영 회의",
    heldAt: "2024-08-05",
    note: "여름특강·학생관리·수업 운영"
  },
  {
    id: "N001",
    title: "교무 후속 회의",
    heldAt: "2024-08-12",
    note: "Bridge 교재·레벨 분반·학부모 VIP"
  }
];

const seedActions: ActionItem[] = [
  {
    id: "A001",
    meetingId: "M001",
    category: "이벤트/특강",
    title: "여름 특강 포스터·안내문 게시",
    assignee: "원장",
    deadlineKind: "이번 주",
    status: "진행중",
    note: "로비·카톡 채널 동시 게시",
    studentIds: [],
    createdBy: "원장",
    createdAt: "2024-08-05T09:00:00.000Z",
    updatedAt: "2024-08-05T09:00:00.000Z"
  },
  {
    id: "A002",
    meetingId: "M001",
    category: "이벤트/특강",
    title: "학부모에게 여름 특강 신청 메시지 발송",
    assignee: "담당 선생님",
    deadlineKind: "date",
    deadlineDate: "2024-08-08",
    status: "예정",
    note: "신청 저조 반 우선",
    studentIds: [],
    createdBy: "원장",
    createdAt: "2024-08-05T09:05:00.000Z",
    updatedAt: "2024-08-05T09:05:00.000Z"
  },
  {
    id: "A003",
    meetingId: "M001",
    category: "이벤트/특강",
    title: "대회 일정 캘린더 공유 및 신청 마감 안내",
    assignee: "담당 선생님",
    deadlineKind: "이번 주",
    status: "예정",
    note: "신청 저조한 반 여러 곳",
    studentIds: [],
    createdBy: "원장",
    createdAt: "2024-08-05T09:10:00.000Z",
    updatedAt: "2024-08-05T09:10:00.000Z"
  },
  {
    id: "A004",
    meetingId: "M001",
    category: "홍보/성과",
    title: "우수 학생 시상·성과 게시",
    assignee: "원장",
    deadlineKind: "이번 주",
    status: "예정",
    note: "로비 보드 + 학부모 톡",
    studentIds: [],
    createdBy: "원장",
    createdAt: "2024-08-05T09:15:00.000Z",
    updatedAt: "2024-08-05T09:15:00.000Z"
  },
  {
    id: "A005",
    meetingId: "M001",
    category: "학생관리",
    title: "지우 어머니 핫라인/통화 관련 연락",
    assignee: "담당 선생님",
    deadlineKind: "즉시",
    status: "진행중",
    note: "",
    studentIds: ["st-jiwoo"],
    createdBy: "Jamie",
    createdAt: "2024-08-05T09:20:00.000Z",
    updatedAt: "2024-08-05T09:20:00.000Z"
  },
  {
    id: "A006",
    meetingId: "M001",
    category: "학생관리",
    title: "아인·시윤 수업 난이도 관찰 후 레벨 조정 검토",
    assignee: "Native teacher",
    deadlineKind: "관찰",
    status: "진행중",
    note: "어머니: 수업이 조금 쉽다고 하심",
    studentIds: ["st-ahin", "st-siyun"],
    createdBy: "Jessica",
    createdAt: "2024-08-05T09:25:00.000Z",
    updatedAt: "2024-08-05T09:25:00.000Z"
  },
  {
    id: "A007",
    meetingId: "M001",
    category: "학생관리",
    title: "송지한(A12) 글루텐 간식 금지 · 대체 간식 제공",
    assignee: "전체 선생님",
    deadlineKind: "즉시",
    status: "진행중",
    note: "첫 심각한 알레르기 케이스 (글루텐)",
    studentIds: ["st-jihan"],
    createdBy: "원장",
    createdAt: "2024-08-05T09:30:00.000Z",
    updatedAt: "2024-08-05T09:30:00.000Z"
  },
  {
    id: "A008",
    meetingId: "M001",
    category: "학생관리",
    title: "윤준에게 직접 안내: 답 외우기 재발 시 0점",
    assignee: "Native teacher",
    deadlineKind: "즉시",
    status: "진행중",
    note: "답안지 통째로 외운 것 목격",
    studentIds: ["st-yoonjun"],
    createdBy: "Jessica",
    createdAt: "2024-08-05T09:35:00.000Z",
    updatedAt: "2024-08-05T09:35:00.000Z"
  },
  {
    id: "A009",
    meetingId: "M001",
    category: "학부모소통",
    title: "주니 어머니 VIP 상담 일정 잡기",
    assignee: "원장",
    deadlineKind: "이번 주",
    status: "예정",
    note: "주 방해꾼 · 어머니 협조적",
    studentIds: ["st-junny"],
    createdBy: "원장",
    createdAt: "2024-08-05T09:40:00.000Z",
    updatedAt: "2024-08-05T09:40:00.000Z"
  },
  {
    id: "A010",
    meetingId: "M001",
    category: "학생관리",
    title: "주니·조안 수업 중 행동 관찰 기록 공유",
    assignee: "담당 선생님",
    deadlineKind: "관찰",
    status: "진행중",
    note: "",
    studentIds: ["st-junny", "st-joan"],
    createdBy: "Jamie",
    createdAt: "2024-08-05T09:45:00.000Z",
    updatedAt: "2024-08-05T09:45:00.000Z"
  },
  {
    id: "A011",
    meetingId: "N001",
    category: "수업관리",
    title: "Bridge 새 교재 한국어 선생님과 리뷰",
    assignee: "한국어 선생님",
    deadlineKind: "date",
    deadlineDate: "2024-08-15",
    status: "예정",
    note: "Speaking confidence tool, 3 levels",
    studentIds: [],
    createdBy: "원장",
    createdAt: "2024-08-12T10:00:00.000Z",
    updatedAt: "2024-08-12T10:00:00.000Z"
  },
  {
    id: "A012",
    meetingId: "N001",
    category: "수업관리",
    title: "교재 주문 및 수업 자료 업로드",
    assignee: "송구",
    deadlineKind: "이번 주",
    status: "진행중",
    note: "",
    studentIds: [],
    createdBy: "송구",
    createdAt: "2024-08-12T10:05:00.000Z",
    updatedAt: "2024-08-12T10:05:00.000Z"
  },
  {
    id: "A013",
    meetingId: "N001",
    category: "수업관리",
    title: "보드에는 재구성 표현만 · 정답 문구 그대로 쓰지 않기",
    assignee: "전체 선생님",
    deadlineKind: "즉시",
    status: "진행중",
    note: "부정행위 예방 공통 규칙",
    studentIds: [],
    createdBy: "원장",
    createdAt: "2024-08-12T10:10:00.000Z",
    updatedAt: "2024-08-12T10:10:00.000Z"
  },
  {
    id: "A014",
    meetingId: "N001",
    category: "학생관리",
    title: "김유찬 휴대폰 녹음 억제 조치 지속",
    assignee: "담당 선생님",
    deadlineKind: "관찰",
    status: "진행중",
    note: "",
    studentIds: ["st-yuchan"],
    createdBy: "Jamie",
    createdAt: "2024-08-12T10:15:00.000Z",
    updatedAt: "2024-08-12T10:15:00.000Z"
  },
  {
    id: "A015",
    meetingId: "N001",
    category: "학생관리",
    title: "신입 유다연 상위 반 이동 가능성 관찰",
    assignee: "Native teacher",
    deadlineKind: "관찰",
    status: "예정",
    note: "",
    studentIds: ["st-dayeon"],
    createdBy: "Jessica",
    createdAt: "2024-08-12T10:20:00.000Z",
    updatedAt: "2024-08-12T10:20:00.000Z"
  },
  {
    id: "A016",
    meetingId: "N001",
    category: "수업관리",
    title: "레벨별 분반 초안 작성",
    assignee: "원장",
    deadlineKind: "date",
    deadlineDate: "2024-09-19",
    status: "예정",
    note: "",
    studentIds: [],
    createdBy: "원장",
    createdAt: "2024-08-12T10:25:00.000Z",
    updatedAt: "2024-08-12T10:25:00.000Z"
  },
  {
    id: "A017",
    meetingId: "N001",
    category: "학부모소통",
    title: "VIP 학부모 상담 주간 일정표 공유",
    assignee: "원장",
    deadlineKind: "미정",
    status: "예정",
    note: "",
    studentIds: [],
    createdBy: "원장",
    createdAt: "2024-08-12T10:30:00.000Z",
    updatedAt: "2024-08-12T10:30:00.000Z"
  }
];

const initialState = (): FlowState => ({
  meetings: seedMeetings,
  students: seedStudents,
  actions: seedActions,
  teachers: listTeachers()
});

const assertText = (value: unknown, field: string) => {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${field} is required`);
  }
  return value.trim();
};

const isCategory = (value: unknown): value is Category =>
  typeof value === "string" && (CATEGORIES as string[]).includes(value);

const isStatus = (value: unknown): value is ActionStatus =>
  typeof value === "string" && (STATUSES as string[]).includes(value);

const isDeadlineKind = (value: unknown): value is DeadlineKind =>
  typeof value === "string" && (DEADLINE_KINDS as string[]).includes(value);

const ensureStorage = async () => {
  await fs.mkdir(DATA_DIR, { recursive: true });
  try {
    await fs.access(DB_FILE);
  } catch {
    await fs.writeFile(DB_FILE, JSON.stringify(initialState(), null, 2));
  }
};

const readState = async (): Promise<FlowState> => {
  await ensureStorage();
  const raw = await fs.readFile(DB_FILE, "utf8");
  const parsed = JSON.parse(raw) as Partial<FlowState>;
  return {
    meetings: Array.isArray(parsed.meetings) ? parsed.meetings : seedMeetings,
    students: Array.isArray(parsed.students) ? parsed.students : seedStudents,
    actions: Array.isArray(parsed.actions) ? parsed.actions : seedActions,
    teachers: listTeachers()
  };
};

const writeState = async (state: FlowState) => {
  await fs.mkdir(DATA_DIR, { recursive: true });
  const { teachers: _teachers, ...persisted } = state;
  await fs.writeFile(DB_FILE, JSON.stringify(persisted, null, 2));
};

const nextActionId = (actions: ActionItem[]) => {
  const max = actions.reduce((current, action) => {
    const match = /^A(\d+)$/i.exec(action.id);
    if (!match) return current;
    return Math.max(current, Number(match[1]));
  }, 0);
  return `A${String(max + 1).padStart(3, "0")}`;
};

export const getFlowState = async () => readState();

export type CreateActionInput = {
  meetingId: string;
  category: Category;
  title: string;
  assignee: string;
  deadlineKind: DeadlineKind;
  deadlineDate?: string;
  status?: ActionStatus;
  note?: string;
  studentIds?: string[];
  createdBy: string;
};

export const createAction = async (input: CreateActionInput) => {
  const state = await readState();
  const meetingId = assertText(input.meetingId, "meetingId");
  if (!state.meetings.some((meeting) => meeting.id === meetingId)) {
    throw new Error("meeting not found");
  }
  if (!isCategory(input.category)) {
    throw new Error("invalid category");
  }
  const deadlineKind = isDeadlineKind(input.deadlineKind) ? input.deadlineKind : "미정";
  const status = input.status && isStatus(input.status) ? input.status : "예정";
  const studentIds = Array.isArray(input.studentIds)
    ? input.studentIds.filter((id) => state.students.some((student) => student.id === id))
    : [];

  const now = new Date().toISOString();
  const action: ActionItem = {
    id: nextActionId(state.actions),
    meetingId,
    category: input.category,
    title: assertText(input.title, "title"),
    assignee: assertText(input.assignee, "assignee"),
    deadlineKind,
    deadlineDate: deadlineKind === "date" ? assertText(input.deadlineDate, "deadlineDate") : undefined,
    status,
    note: input.note?.trim() ?? "",
    studentIds,
    createdBy: assertText(input.createdBy, "createdBy"),
    createdAt: now,
    updatedAt: now
  };

  state.actions = [action, ...state.actions];
  await writeState(state);
  return action;
};

export type UpdateActionInput = {
  category?: Category;
  title?: string;
  assignee?: string;
  deadlineKind?: DeadlineKind;
  deadlineDate?: string | null;
  status?: ActionStatus;
  note?: string;
  studentIds?: string[];
};

export const updateAction = async (actionId: string, input: UpdateActionInput) => {
  const state = await readState();
  const existing = state.actions.find((action) => action.id === actionId);
  if (!existing) {
    throw new Error("action not found");
  }

  const next: ActionItem = {
    ...existing,
    category: input.category && isCategory(input.category) ? input.category : existing.category,
    title: input.title !== undefined ? assertText(input.title, "title") : existing.title,
    assignee: input.assignee !== undefined ? assertText(input.assignee, "assignee") : existing.assignee,
    deadlineKind:
      input.deadlineKind && isDeadlineKind(input.deadlineKind) ? input.deadlineKind : existing.deadlineKind,
    status: input.status && isStatus(input.status) ? input.status : existing.status,
    note: input.note !== undefined ? input.note.trim() : existing.note,
    studentIds: Array.isArray(input.studentIds)
      ? input.studentIds.filter((id) => state.students.some((student) => student.id === id))
      : existing.studentIds,
    updatedAt: new Date().toISOString()
  };

  if (input.deadlineKind === "date" || (next.deadlineKind === "date" && input.deadlineDate)) {
    next.deadlineDate = assertText(input.deadlineDate ?? existing.deadlineDate, "deadlineDate");
  } else if (input.deadlineKind) {
    next.deadlineDate = undefined;
  } else if (input.deadlineDate === null) {
    next.deadlineDate = undefined;
  }

  state.actions = state.actions.map((action) => (action.id === actionId ? next : action));
  await writeState(state);
  return next;
};

export type CreateStudentInput = {
  name: string;
  nameEn?: string;
  className: string;
  gradeLabel?: string;
  tags?: string[];
  allergy?: string;
  parentNote?: string;
};

export const createStudent = async (input: CreateStudentInput) => {
  const state = await readState();
  const student: Student = {
    id: `st-${randomUUID().slice(0, 8)}`,
    name: assertText(input.name, "name"),
    nameEn: input.nameEn?.trim() || undefined,
    className: assertText(input.className, "className"),
    gradeLabel: input.gradeLabel?.trim() || undefined,
    tags: Array.isArray(input.tags) ? input.tags.map((tag) => tag.trim()).filter(Boolean) : [],
    allergy: input.allergy?.trim() || undefined,
    parentNote: input.parentNote?.trim() || undefined,
    active: true,
    createdAt: new Date().toISOString()
  };
  state.students = [student, ...state.students];
  await writeState(state);
  return student;
};

export type UpdateStudentInput = {
  name?: string;
  nameEn?: string;
  className?: string;
  gradeLabel?: string;
  tags?: string[];
  allergy?: string;
  parentNote?: string;
  active?: boolean;
};

export const updateStudent = async (studentId: string, input: UpdateStudentInput) => {
  const state = await readState();
  const existing = state.students.find((student) => student.id === studentId);
  if (!existing) {
    throw new Error("student not found");
  }

  const next: Student = {
    ...existing,
    name: input.name !== undefined ? assertText(input.name, "name") : existing.name,
    nameEn: input.nameEn !== undefined ? input.nameEn.trim() || undefined : existing.nameEn,
    className: input.className !== undefined ? assertText(input.className, "className") : existing.className,
    gradeLabel:
      input.gradeLabel !== undefined ? input.gradeLabel.trim() || undefined : existing.gradeLabel,
    tags: Array.isArray(input.tags)
      ? input.tags.map((tag) => tag.trim()).filter(Boolean)
      : existing.tags,
    allergy: input.allergy !== undefined ? input.allergy.trim() || undefined : existing.allergy,
    parentNote:
      input.parentNote !== undefined ? input.parentNote.trim() || undefined : existing.parentNote,
    active: typeof input.active === "boolean" ? input.active : existing.active
  };

  state.students = state.students.map((student) => (student.id === studentId ? next : student));
  await writeState(state);
  return next;
};

export type CreateMeetingInput = {
  title: string;
  heldAt: string;
  note?: string;
};

export const createMeeting = async (input: CreateMeetingInput) => {
  const state = await readState();
  const seq = state.meetings.length + 1;
  const meeting: Meeting = {
    id: `M${String(seq).padStart(3, "0")}`,
    title: assertText(input.title, "title"),
    heldAt: assertText(input.heldAt, "heldAt"),
    note: input.note?.trim() || undefined
  };
  state.meetings = [meeting, ...state.meetings];
  await writeState(state);
  return meeting;
};

export const formatDeadline = (action: ActionItem) => {
  if (action.deadlineKind === "date") {
    return action.deadlineDate || "날짜 미정";
  }
  return action.deadlineKind;
};
