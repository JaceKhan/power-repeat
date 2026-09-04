export type Category =
  | "이벤트/특강"
  | "학생관리"
  | "학부모소통"
  | "수업관리"
  | "홍보/성과";

export type ActionStatus = "예정" | "진행중" | "완료" | "보류";

export type DeadlineKind = "date" | "즉시" | "이번 주" | "미정" | "관찰" | "오늘";

export type TeacherRole = "원장" | "선생님" | "Native" | "전체";

export type SessionUser = {
  id: string;
  name: string;
  email: string;
  role: TeacherRole;
};

export type Student = {
  id: string;
  name: string;
  nameEn?: string;
  className: string;
  gradeLabel?: string;
  tags: string[];
  allergy?: string;
  parentNote?: string;
  active: boolean;
  createdAt: string;
};

export type Meeting = {
  id: string;
  title: string;
  heldAt: string;
  note?: string;
};

export type ActionItem = {
  id: string;
  meetingId: string;
  category: Category;
  title: string;
  assignee: string;
  deadlineKind: DeadlineKind;
  deadlineDate?: string;
  status: ActionStatus;
  note: string;
  studentIds: string[];
  createdBy: string;
  createdAt: string;
  updatedAt: string;
};

export type FlowState = {
  meetings: Meeting[];
  students: Student[];
  actions: ActionItem[];
  teachers: SessionUser[];
};

export const CATEGORIES: Category[] = [
  "이벤트/특강",
  "학생관리",
  "학부모소통",
  "수업관리",
  "홍보/성과"
];

export const STATUSES: ActionStatus[] = ["예정", "진행중", "완료", "보류"];

export const DEADLINE_KINDS: DeadlineKind[] = ["즉시", "오늘", "이번 주", "관찰", "미정", "date"];
