"use client";

import { ChangeEvent, FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SessionUser } from "@/lib/auth";
import type {
  Assignment,
  AssignmentMode,
  AssignmentSession,
  ClassGroup,
  HomeworkState,
  PassageTemplate,
  Student,
  Submission
} from "@/lib/homework-data";
import {
  ASSIGNMENT_MODE_LABEL,
  buildSessionDrafts,
  formatAssignedDateLabel,
  getSessionPassage,
  getSessionPrepSegments,
  getMonthEndDate,
  isStudentAssignmentTarget,
  type SessionDraft
} from "@/lib/assignment-sessions";
import { splitPassageIntoPrepSegments, type PrepSegment } from "@/lib/passage-segments";
import { getAssignmentColorKey, getPassageColorClass, getPassageColorIndex } from "@/lib/passage-colors";
import {
  getAudioFileExtension,
  getPreferredRecorderMimeType,
  isAppleMobileBrowser,
  isMobileRecordingBrowser,
  pickEnglishVoice,
  splitSpeechTextChunks,
  unlockMobileAudio,
  waitForSpeechVoices
} from "@/lib/browser-media";
import {
  copyTextToClipboard,
  detectInAppBrowser,
  getCurrentPageUrl,
  getExternalBrowserHref,
  getInAppBrowserLabel,
  probeMediaCapabilities,
  type InAppBrowserKind,
  type MediaCapabilityReport
} from "@/lib/browser-capability";
import { createWavRecorder, type WavRecorderHandle } from "@/lib/wav-recorder";

type RecordingState = "idle" | "recording" | "ready";
type AuthenticatedHomeworkState = HomeworkState & {
  currentUser: SessionUser;
};
type HomeworkStatusKey = "pending" | "submitted" | "reviewed" | "resubmit";
type AssignStep = 1 | 2 | 3 | 4;
type AssignTargetType = "class" | "students";
type AssignmentForm = {
  bookName: string;
  level: number;
  passageTitle: string;
  className: string;
  targetType: AssignTargetType;
  studentIds: string[];
  dueDate: string;
  passage: string;
  instructions: string;
  mode: AssignmentMode;
  sessionCount: number;
  sessionDrafts: SessionDraft[];
};
type VisibleSession = {
  assignment: Assignment;
  session: AssignmentSession;
};

const getDefaultDueDate = () => {
  const date = new Date();
  date.setDate(date.getDate() + 7);
  return date.toISOString().slice(0, 10);
};

const SPEECH_RATE = 0.88;
const MIN_SESSION_COUNT = 1;
const MAX_SESSION_COUNT = 5;
/** Adult reading estimate; students often need longer for the same passage. */
const READING_WORDS_PER_MINUTE = 135;
/** ~2.5 min estimated ≈ 3–4 min student recording — offer/allow split only above this. */
const LONG_HOMEWORK_READING_SEC = 150;
const assignmentModeOptions: Array<{ value: AssignmentMode; label: string; helper: string }> = [
  { value: "single", label: "통 배정", helper: "한 번에 전체 본문" },
  { value: "split", label: "구간 분할", helper: "긴 본문일 때 권장 · 여러 날짜에 나눠 제출" },
  { value: "repeat", label: "통 반복", helper: "전체 본문을 여러 번 반복" }
];
const calendarWeekdayLabels = ["월", "화", "수", "목", "금", "토", "일"];

const estimateReadingDurationSec = (passage: string) => {
  const words = passage.trim().split(/\s+/).filter(Boolean).length;
  return Math.max(Math.round((words / READING_WORDS_PER_MINUTE) * 60), 8);
};

const isLongHomeworkPassage = (passage: string) =>
  estimateReadingDurationSec(passage) >= LONG_HOMEWORK_READING_SEC;

const getSuggestedSplitSessionCount = (passage: string) => {
  const seconds = estimateReadingDurationSec(passage);
  return seconds >= 210 ? 3 : 2;
};

const formatReadingMinutesLabel = (seconds: number) => {
  const minutes = Math.max(1, Math.round(seconds / 60));
  return `약 ${minutes}분`;
};

const homeworkStatusLabel: Record<HomeworkStatusKey, string> = {
  pending: "미제출",
  submitted: "검토 대기",
  reviewed: "피드백 완료",
  resubmit: "재제출 필요"
};

const getHomeworkStatus = (submission?: Submission | null): HomeworkStatusKey => {
  if (!submission) {
    return "pending";
  }

  return submission.status;
};

const formatDateTime = (value: string) =>
  new Intl.DateTimeFormat("ko-KR", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  }).format(new Date(value));

const formatDuration = (seconds: number) => {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
};

const getGradeClassName = (grade: Submission["grade"] | "F") =>
  `grade-pill ${
    grade === "A+"
      ? "grade-aplus"
      : grade === "A"
        ? "grade-a"
        : grade === "B"
          ? "grade-b"
          : "grade-f"
  }`;

type CalendarDayTone = "none" | "pending" | "resubmit" | "B" | "A" | "A+";
type StudentCalendarTone = "none" | "todo" | "done" | "resubmit";

type CalendarDayBlock = {
  sessionId: string;
  item: VisibleSession;
  tone: CalendarDayTone;
  title: string;
};

const gradeRank: Record<Submission["grade"], number> = {
  B: 1,
  A: 2,
  "A+": 3
};

const MAX_CALENDAR_DAY_BLOCKS = 3;

const toStudentCalendarTone = (tone: CalendarDayTone): StudentCalendarTone => {
  if (tone === "none") {
    return "none";
  }
  if (tone === "resubmit") {
    return "resubmit";
  }
  if (tone === "pending") {
    return "todo";
  }
  return "done";
};

const studentCalendarToneLabel: Record<Exclude<StudentCalendarTone, "none">, string> = {
  todo: "할 일",
  done: "완료",
  resubmit: "재제출"
};

const getSessionCalendarTone = (
  item: VisibleSession,
  submissions: Submission[],
  studentId?: string
): CalendarDayTone => {
  if (!studentId) {
    return "none";
  }

  const submission = submissions.find(
    (entry) => entry.sessionId === item.session.id && entry.studentId === studentId
  );

  if (!submission) {
    return "pending";
  }

  if (submission.status === "resubmit") {
    return "resubmit";
  }

  if (submission.grade) {
    return submission.grade;
  }

  return "pending";
};

const getCalendarDayTone = (
  daySessions: VisibleSession[],
  submissions: Submission[],
  studentId?: string
): CalendarDayTone => {
  if (!daySessions.length || !studentId) {
    return "none";
  }

  const tones = daySessions.map((item) => getSessionCalendarTone(item, submissions, studentId));

  if (tones.some((tone) => tone === "resubmit")) {
    return "resubmit";
  }

  if (tones.some((tone) => tone === "pending" || tone === "none")) {
    return "pending";
  }

  const grades = tones.filter((tone): tone is Submission["grade"] => tone === "A+" || tone === "A" || tone === "B");
  if (!grades.length) {
    return "pending";
  }

  return grades.reduce((lowest, grade) => (gradeRank[grade] < gradeRank[lowest] ? grade : lowest), grades[0]);
};

const gradePoints: Record<Submission["grade"] | "F", number> = {
  "A+": 5,
  A: 4,
  B: 2,
  F: 0
};

const getWeekStart = (date: Date) => {
  const start = new Date(date);
  const day = start.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  start.setDate(start.getDate() + diff);
  start.setHours(0, 0, 0, 0);
  return start;
};

const getMonthStart = (date: Date) => new Date(date.getFullYear(), date.getMonth(), 1);

const toDateInputValue = (date: Date) => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
};

const isSessionWithinDeadline = (dueDate: string, today = toDateInputValue(new Date())) =>
  today <= dueDate;

const getSessionAssignedDate = (session: Pick<AssignmentSession, "assignedDate" | "dueDate">) =>
  session.assignedDate || session.dueDate;

const getDraftAssignedDate = (draft: SessionDraft) => draft.assignedDate || draft.dueDate;

const getUniqueSortedDates = (dates: string[]) =>
  Array.from(new Set(dates.filter(Boolean))).sort((left, right) => left.localeCompare(right));

const clampSessionCount = (count: number) =>
  Math.max(MIN_SESSION_COUNT, Math.min(MAX_SESSION_COUNT, Math.round(count) || MIN_SESSION_COUNT));

const getSessionCountForMode = (mode: AssignmentMode, sessionCount: number) =>
  mode === "single" ? 1 : clampSessionCount(sessionCount);

const buildDraftsForForm = (
  form: AssignmentForm,
  options: { resetDates?: boolean; resetRanges?: boolean } = {}
) =>
  buildSessionDrafts({
    mode: form.mode,
    passage: form.passage,
    startDate: form.dueDate,
    sessionCount: getSessionCountForMode(form.mode, form.sessionCount),
    sessionDates: options.resetDates ? undefined : form.sessionDrafts.map(getDraftAssignedDate),
    segmentRanges: options.resetRanges
      ? undefined
      : form.sessionDrafts.map((draft) => ({
          segmentStart: draft.segmentStart,
          segmentEnd: draft.segmentEnd
        }))
  });

const getInitialAssignmentForm = (): AssignmentForm => {
  const dueDate = getDefaultDueDate();
  const baseForm: AssignmentForm = {
    bookName: "Reading Explorer",
    level: 2,
    passageTitle: "",
    className: "CHESS Reading A",
    targetType: "class",
    studentIds: [],
    dueDate,
    passage: "",
    instructions: "본문 전체를 또렷하게 읽고, 제출 전 반드시 미리듣기로 확인하세요.",
    mode: "single",
    sessionCount: 3,
    sessionDrafts: []
  };

  return baseForm;
};

const getSessionSummary = (assignment: Pick<Assignment, "mode" | "sessions">, session: AssignmentSession) => {
  if (assignment.mode !== "split") {
    return "전체 본문";
  }

  return `${session.segmentStart + 1}-${session.segmentEnd + 1}번 구간`;
};

const getDraftSummary = (mode: AssignmentMode, draft: SessionDraft) => {
  if (mode !== "split") {
    return "전체 본문";
  }

  return `${draft.segmentStart + 1}-${draft.segmentEnd + 1}번 구간`;
};

const formatSessionScheduleLabel = (assignedDate: string, dueDate?: string) =>
  `배정 ${formatAssignedDateLabel(assignedDate)} · ~${formatAssignedDateLabel(
    dueDate || getMonthEndDate(assignedDate)
  )}까지`;

const buildFormWithAssignedDates = (
  form: AssignmentForm,
  dates: string[],
  options: { resetRanges?: boolean } = {}
): AssignmentForm => {
  const sessionDates = getUniqueSortedDates(dates).slice(
    0,
    form.mode === "single" ? 1 : MAX_SESSION_COUNT
  );

  if (!sessionDates.length) {
    return {
      ...form,
      sessionCount: 1,
      sessionDrafts: []
    };
  }

  const sessionCount = form.mode === "single" ? 1 : clampSessionCount(sessionDates.length);
  const nextForm: AssignmentForm = {
    ...form,
    dueDate: getMonthEndDate(sessionDates[sessionDates.length - 1]),
    sessionCount
  };

  return {
    ...nextForm,
    sessionDrafts: buildSessionDrafts({
      mode: nextForm.mode,
      passage: nextForm.passage,
      startDate: sessionDates[0],
      sessionCount,
      sessionDates,
      segmentRanges: options.resetRanges
        ? undefined
        : form.sessionDrafts.map((draft) => ({
            segmentStart: draft.segmentStart,
            segmentEnd: draft.segmentEnd
          }))
    })
  };
};

/** Keep speech uploads under Vercel's ~4.5MB request body limit. */
/** Direct Supabase upload bypasses the Vercel ~4.5MB body limit; keep a generous phone-safe cap. */
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
/** Speech-quality bitrate; ~5 min ≈ 1.8MB (default Chrome bitrate can hit ~4–5MB). */
const SPEECH_AUDIO_BITS_PER_SECOND = 48_000;

const formatFileSize = (bytes: number) => {
  if (bytes < 1024) {
    return `${bytes}B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)}KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
};

export default function Home() {
  const [activeRole, setActiveRole] = useState<"teacher" | "student">("teacher");
  const [teacherCategory, setTeacherCategory] = useState<"content" | "roster">("content");
  const [currentUser, setCurrentUser] = useState<SessionUser | null>(null);
  const [assignments, setAssignments] = useState<Assignment[]>([]);
  const [submissions, setSubmissions] = useState<Submission[]>([]);
  const [classes, setClasses] = useState<ClassGroup[]>([]);
  const [templates, setTemplates] = useState<PassageTemplate[]>([]);
  const [students, setStudents] = useState<Student[]>([]);
  const [templateSearch, setTemplateSearch] = useState("");
  const [templateBookFilter, setTemplateBookFilter] = useState("all");
  const [templateLevelFilter, setTemplateLevelFilter] = useState<number | "all">("all");
  const [selectedAchievementClassName, setSelectedAchievementClassName] = useState("");
  const [selectedStudentId, setSelectedStudentId] = useState("");
  const [selectedAssignmentId, setSelectedAssignmentId] = useState("");
  const [selectedSessionId, setSelectedSessionId] = useState("");
  const [calendarMonth, setCalendarMonth] = useState(() => getMonthStart(new Date()));
  const [teacherCalendarMonth, setTeacherCalendarMonth] = useState(() => getMonthStart(new Date()));
  const [selectedCalendarDate, setSelectedCalendarDate] = useState("");
  const [studentView, setStudentView] = useState<"calendar" | "record">("calendar");
  const [recordingState, setRecordingState] = useState<RecordingState>("idle");
  const [recordingSec, setRecordingSec] = useState(0);
  const [audioPreviewUrl, setAudioPreviewUrl] = useState("");
  const [audioBlob, setAudioBlob] = useState<Blob | null>(null);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [speakingSegmentId, setSpeakingSegmentId] = useState<string | null>(null);
  const [completedPrepSegments, setCompletedPrepSegments] = useState<Record<string, string[]>>({});
  const [activeSegmentIndex, setActiveSegmentIndex] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [assignStep, setAssignStep] = useState<AssignStep>(1);
  const [assignSuccessTitle, setAssignSuccessTitle] = useState("");
  const [splitPromptOpen, setSplitPromptOpen] = useState(false);
  const [isStudentPreview, setIsStudentPreview] = useState(false);
  const [previewReturnStep, setPreviewReturnStep] = useState<AssignStep | null>(null);
  const [previewReturnCategory, setPreviewReturnCategory] = useState<"content" | "roster">("content");
  const [previewReturnAnchor, setPreviewReturnAnchor] = useState("assignment-create");
  const [previewPickerAssignment, setPreviewPickerAssignment] = useState<Assignment | null>(null);
  const [statusClassFilter, setStatusClassFilter] = useState("all");
  const [form, setForm] = useState<AssignmentForm>(() => getInitialAssignmentForm());
  const [classForm, setClassForm] = useState({
    name: ""
  });
  const [studentForm, setStudentForm] = useState({
    name: "",
    className: "CHESS Reading A",
    email: ""
  });
  const [loginForm, setLoginForm] = useState({
    email: "jacekhanteachers",
    password: "teacher123"
  });
  const [studentLoginForm, setStudentLoginForm] = useState({
    studentName: "",
    loginCode: ""
  });
  const [feedbackDraft, setFeedbackDraft] = useState<Record<string, string>>({});
  const [scoreDraft, setScoreDraft] = useState<Record<string, number>>({});
  const [notice, setNotice] = useState("");
  const [inAppBrowser, setInAppBrowser] = useState<InAppBrowserKind>(null);
  const [mediaCapabilities, setMediaCapabilities] = useState<MediaCapabilityReport | null>(null);
  const [allowInAppContinue, setAllowInAppContinue] = useState(false);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const wavRecorderRef = useRef<WavRecorderHandle | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const timerRef = useRef<number | null>(null);
  const stopFinalizeTimerRef = useRef<number | null>(null);
  const recordingFinalizedRef = useRef(false);
  const recordingSecRef = useRef(0);
  const submitAfterStopRef = useRef(false);
  const speechTokenRef = useRef(0);
  const speechKeepaliveRef = useRef<number | null>(null);
  const speechEndFallbackRef = useRef<number | null>(null);
  const audioUnlockedRef = useRef(false);
  const audioPreviewUrlRef = useRef("");
  const ttsAudioRef = useRef<HTMLAudioElement | null>(null);
  const ttsObjectUrlRef = useRef("");
  const recordedMimeTypeRef = useRef("audio/webm");

  const revokeAudioPreview = () => {
    if (audioPreviewUrlRef.current) {
      URL.revokeObjectURL(audioPreviewUrlRef.current);
      audioPreviewUrlRef.current = "";
    }
    setAudioPreviewUrl("");
  };

  const setAudioPreviewFromBlob = (blob: Blob) => {
    revokeAudioPreview();
    const nextUrl = URL.createObjectURL(blob);
    audioPreviewUrlRef.current = nextUrl;
    setAudioPreviewUrl(nextUrl);
  };

  const selectedStudent = useMemo(
    () => students.find((student) => student.id === selectedStudentId) ?? students[0],
    [selectedStudentId, students]
  );

  const visibleAssignments = useMemo(
    () =>
      selectedStudent
        ? assignments.filter((assignment) => isStudentAssignmentTarget(assignment, selectedStudent))
        : [],
    [assignments, selectedStudent]
  );

  const visibleSessions = useMemo<VisibleSession[]>(
    () =>
      visibleAssignments
        .flatMap((assignment) =>
          assignment.sessions.map((session) => ({
            assignment,
            session
          }))
        )
        .sort(
          (left, right) =>
            getSessionAssignedDate(left.session).localeCompare(getSessionAssignedDate(right.session)) ||
            left.session.dueDate.localeCompare(right.session.dueDate) ||
            left.assignment.passageTitle.localeCompare(right.assignment.passageTitle) ||
            left.session.index - right.session.index
        ),
    [visibleAssignments]
  );

  const selectedSessionItem = useMemo(
    () =>
      visibleSessions.find((item) => item.session.id === selectedSessionId) ??
      visibleSessions.find((item) => item.assignment.id === selectedAssignmentId) ??
      visibleSessions[0],
    [selectedAssignmentId, selectedSessionId, visibleSessions]
  );

  const selectedAssignment =
    selectedSessionItem?.assignment ??
    visibleAssignments.find((assignment) => assignment.id === selectedAssignmentId) ??
    visibleAssignments[0] ??
    assignments[0];
  const selectedSession = selectedSessionItem?.session ?? selectedAssignment?.sessions[0];

  const currentSubmission = useMemo(
    () =>
      submissions.find(
        (submission) =>
          submission.sessionId === selectedSession?.id &&
          submission.studentId === selectedStudent?.id
      ),
    [selectedSession?.id, selectedStudent?.id, submissions]
  );

  const prepSegments = useMemo(
    () =>
      selectedAssignment && selectedSession
        ? getSessionPrepSegments(selectedAssignment.passage, selectedSession)
        : [],
    [selectedAssignment, selectedSession]
  );

  const selectedSessionPassage = useMemo(
    () =>
      selectedAssignment && selectedSession
        ? getSessionPassage(selectedAssignment.passage, selectedSession)
        : "",
    [selectedAssignment, selectedSession]
  );

  const completedSegmentIds = useMemo(() => {
    if (!selectedSession) {
      return [];
    }

    return completedPrepSegments[selectedSession.id] ?? [];
  }, [completedPrepSegments, selectedSession]);

  const submittedSegmentRecordings = currentSubmission?.segmentRecordings ?? [];
  const submittedSegmentCount = submittedSegmentRecordings.length;
  const totalSegmentCount = prepSegments.length;
  const allSegmentsSubmitted =
    totalSegmentCount > 0 && submittedSegmentCount >= totalSegmentCount;
  const activeSegment =
    prepSegments[Math.min(Math.max(activeSegmentIndex, 0), Math.max(prepSegments.length - 1, 0))] ??
    null;
  const activeSegmentListened = Boolean(
    activeSegment && completedSegmentIds.includes(activeSegment.id)
  );
  const activeSegmentSubmitted = Boolean(
    activeSegment &&
      submittedSegmentRecordings.some(
        (item) =>
          item.segmentId === activeSegment.id || item.segmentIndex === activeSegmentIndex
      )
  );

  const isStudentFacing = activeRole === "student" || currentUser?.role === "student";

  const canImproveCurrentSubmission = Boolean(
    selectedSession &&
      currentSubmission &&
      currentSubmission.grade !== "A" &&
      isSessionWithinDeadline(selectedSession.dueDate)
  );

  useEffect(() => {
    if (!selectedSession || !prepSegments.length) {
      setActiveSegmentIndex(0);
      return;
    }

    const recordings = currentSubmission?.segmentRecordings ?? [];
    const firstIncomplete = prepSegments.findIndex(
      (segment, index) =>
        !recordings.some(
          (item) => item.segmentId === segment.id || item.segmentIndex === index
        )
    );
    setActiveSegmentIndex(firstIncomplete >= 0 ? firstIncomplete : 0);
    // Intentionally keyed by session/submission progress, not the whole objects.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedSession?.id, currentSubmission?.id, currentSubmission?.segmentRecordings?.length, prepSegments.length]);

  const canRecordCurrentSession = Boolean(
    !isStudentPreview &&
      selectedSession &&
      (!currentSubmission || isSessionWithinDeadline(selectedSession.dueDate))
  );

  const formPrepSegments = useMemo<PrepSegment[]>(
    () => splitPassageIntoPrepSegments(form.passage),
    [form.passage]
  );

  const formClassStudents = useMemo(
    () => students.filter((student) => student.className === form.className && student.active),
    [form.className, students]
  );

  const formTargetStudentNames = useMemo(
    () =>
      form.studentIds
        .map((studentId) => students.find((student) => student.id === studentId)?.name)
        .filter((name): name is string => Boolean(name)),
    [form.studentIds, students]
  );

  const sessionsByDate = useMemo(() => {
    const byDate = new Map<string, VisibleSession[]>();
    visibleSessions.forEach((item) => {
      const assignedDate = getSessionAssignedDate(item.session);
      const items = byDate.get(assignedDate) ?? [];
      items.push(item);
      byDate.set(assignedDate, items);
    });
    return byDate;
  }, [visibleSessions]);

  const sameDaySessions = useMemo(() => {
    if (!selectedSession) {
      return [] as VisibleSession[];
    }
    const assignedDate = getSessionAssignedDate(selectedSession);
    return sessionsByDate.get(assignedDate) ?? [];
  }, [selectedSession, sessionsByDate]);

  const classScheduledSessions = useMemo(() => {
    return assignments
      .filter((assignment) => assignment.className === form.className)
      .flatMap((assignment) =>
        assignment.sessions.map((session) => ({
          assignment,
          session,
          assignedDate: getSessionAssignedDate(session),
          colorIndex: getPassageColorIndex(getAssignmentColorKey(assignment))
        }))
      );
  }, [assignments, form.className]);

  const classScheduleByDate = useMemo(() => {
    const byDate = new Map<string, typeof classScheduledSessions>();
    classScheduledSessions.forEach((item) => {
      const items = byDate.get(item.assignedDate) ?? [];
      items.push(item);
      byDate.set(item.assignedDate, items);
    });
    return byDate;
  }, [classScheduledSessions]);

  const classPassageLegend = useMemo(() => {
    const seen = new Map<string, { title: string; colorClass: string }>();
    classScheduledSessions.forEach(({ assignment }) => {
      const key = getAssignmentColorKey(assignment);
      if (!seen.has(key)) {
        seen.set(key, {
          title: assignment.passageTitle,
          colorClass: getPassageColorClass(key)
        });
      }
    });
    return Array.from(seen.values());
  }, [classScheduledSessions]);

  const classAssignedHomework = useMemo(() => {
    return assignments
      .filter((assignment) => assignment.className === form.className)
      .slice()
      .sort((left, right) => {
        const leftDate = getSessionAssignedDate(left.sessions[0] ?? { assignedDate: left.dueDate, dueDate: left.dueDate });
        const rightDate = getSessionAssignedDate(
          right.sessions[0] ?? { assignedDate: right.dueDate, dueDate: right.dueDate }
        );
        return rightDate.localeCompare(leftDate) || right.createdAt.localeCompare(left.createdAt);
      });
  }, [assignments, form.className]);

  const statusBoardAssignments = useMemo(() => {
    const filtered =
      statusClassFilter === "all"
        ? assignments
        : assignments.filter((assignment) => assignment.className === statusClassFilter);

    return filtered.slice().sort((left, right) => {
      const leftDate = getSessionAssignedDate(left.sessions[0] ?? { assignedDate: left.dueDate, dueDate: left.dueDate });
      const rightDate = getSessionAssignedDate(
        right.sessions[0] ?? { assignedDate: right.dueDate, dueDate: right.dueDate }
      );
      return rightDate.localeCompare(leftDate) || right.createdAt.localeCompare(left.createdAt);
    });
  }, [assignments, statusClassFilter]);

  const statusBoardClassSummaries = useMemo(() => {
    return classes.map((classGroup) => {
      const classStudents = students.filter(
        (student) => student.active && student.className === classGroup.name
      );
      const classAssignments = assignments.filter(
        (assignment) => assignment.className === classGroup.name
      );
      let totalSlots = 0;
      let submittedSlots = 0;
      let resubmitSlots = 0;
      let reviewWaitingSlots = 0;

      classAssignments.forEach((assignment) => {
        const assignedStudents = classStudents.filter((student) =>
          isStudentAssignmentTarget(assignment, student)
        );
        assignedStudents.forEach((student) => {
          assignment.sessions.forEach((session) => {
            totalSlots += 1;
            const submission = submissions.find(
              (item) => item.sessionId === session.id && item.studentId === student.id
            );
            if (!submission) {
              return;
            }
            if (submission.status === "resubmit") {
              resubmitSlots += 1;
              return;
            }
            if (submission.status === "submitted") {
              reviewWaitingSlots += 1;
            }
            submittedSlots += 1;
          });
        });
      });

      const pendingSlots = Math.max(totalSlots - submittedSlots - resubmitSlots, 0);

      return {
        id: classGroup.id,
        name: classGroup.name,
        studentCount: classStudents.length,
        assignmentCount: classAssignments.length,
        totalSlots,
        submittedSlots,
        pendingSlots,
        resubmitSlots,
        reviewWaitingSlots
      };
    });
  }, [assignments, classes, students, submissions]);

  const statusBoardSubmissions = useMemo(() => {
    if (statusClassFilter === "all") {
      return [];
    }

    const reviewStatusRank: Record<Submission["status"], number> = {
      submitted: 0,
      resubmit: 1,
      reviewed: 2
    };

    return submissions
      .filter((submission) => {
        const assignment = assignments.find((item) => item.id === submission.assignmentId);
        return assignment?.className === statusClassFilter;
      })
      .slice()
      .sort(
        (left, right) =>
          reviewStatusRank[left.status] - reviewStatusRank[right.status] ||
          right.submittedAt.localeCompare(left.submittedAt)
      );
  }, [assignments, statusClassFilter, submissions]);

  const draftColorClass = useMemo(
    () =>
      getPassageColorClass(
        getAssignmentColorKey({
          bookName: form.bookName,
          level: form.level,
          passageTitle: form.passageTitle || "새 본문"
        })
      ),
    [form.bookName, form.level, form.passageTitle]
  );

  const calendarDays = useMemo(() => {
    const monthStartDate = getMonthStart(calendarMonth);
    const gridStart = getWeekStart(monthStartDate);

    return Array.from({ length: 42 }, (_, index) => {
      const date = new Date(gridStart);
      date.setDate(gridStart.getDate() + index);
      const dateString = toDateInputValue(date);
      const daySessions = sessionsByDate.get(dateString) ?? [];
      const blocks: CalendarDayBlock[] = daySessions.slice(0, MAX_CALENDAR_DAY_BLOCKS).map((item) => ({
        sessionId: item.session.id,
        item,
        tone: getSessionCalendarTone(item, submissions, selectedStudent?.id),
        title: item.assignment.passageTitle
      }));
      const colorIndexes = Array.from(
        new Set(
          daySessions.map((item) => getPassageColorIndex(getAssignmentColorKey(item.assignment)))
        )
      ).slice(0, 4);
      return {
        date,
        dateString,
        isCurrentMonth: date.getMonth() === monthStartDate.getMonth(),
        sessionCount: daySessions.length,
        blocks,
        colorIndexes,
        tone: getCalendarDayTone(daySessions, submissions, selectedStudent?.id)
      };
    });
  }, [calendarMonth, selectedStudent?.id, sessionsByDate, submissions]);

  const calendarTitle = useMemo(
    () => new Intl.DateTimeFormat("ko-KR", { year: "numeric", month: "long" }).format(calendarMonth),
    [calendarMonth]
  );
  const todayDateString = useMemo(() => toDateInputValue(new Date()), []);
  const selectedTeacherDates = useMemo(
    () => getUniqueSortedDates(form.sessionDrafts.map(getDraftAssignedDate)),
    [form.sessionDrafts]
  );
  const teacherSelectedDateSet = useMemo(() => new Set(selectedTeacherDates), [selectedTeacherDates]);
  const teacherCalendarDays = useMemo(() => {
    const monthStartDate = getMonthStart(teacherCalendarMonth);
    const gridStart = getWeekStart(monthStartDate);

    return Array.from({ length: 42 }, (_, index) => {
      const date = new Date(gridStart);
      date.setDate(gridStart.getDate() + index);
      const dateString = toDateInputValue(date);
      const existing = classScheduleByDate.get(dateString) ?? [];
      const colorIndexes = Array.from(new Set(existing.map((item) => item.colorIndex))).slice(0, 4);
      return {
        date,
        dateString,
        isAssigned: teacherSelectedDateSet.has(dateString),
        isCurrentMonth: date.getMonth() === monthStartDate.getMonth(),
        existingCount: existing.length,
        colorIndexes
      };
    });
  }, [classScheduleByDate, teacherCalendarMonth, teacherSelectedDateSet]);
  const teacherCalendarTitle = useMemo(
    () =>
      new Intl.DateTimeFormat("ko-KR", { year: "numeric", month: "long" }).format(teacherCalendarMonth),
    [teacherCalendarMonth]
  );

  const homeworkListSessions = useMemo(
    () =>
      selectedCalendarDate
        ? visibleSessions.filter((item) => getSessionAssignedDate(item.session) === selectedCalendarDate)
        : visibleSessions,
    [selectedCalendarDate, visibleSessions]
  );

  const homeworkSummary = useMemo(() => {
    let remaining = 0;
    let cleared = 0;

    visibleSessions.forEach((item) => {
      const submission = submissions.find(
        (submissionItem) =>
          submissionItem.sessionId === item.session.id && submissionItem.studentId === selectedStudent?.id
      );
      const status = getHomeworkStatus(submission);
      if (status === "submitted" || status === "reviewed") {
        cleared += 1;
      } else {
        remaining += 1;
      }
    });

    return { remaining, cleared };
  }, [selectedStudent?.id, submissions, visibleSessions]);

  const templateBookNames = useMemo(
    () => Array.from(new Set(templates.map((template) => template.bookName))).sort(),
    [templates]
  );

  const filteredTemplates = useMemo(() => {
    const query = templateSearch.trim().toLowerCase();

    return templates.filter((template) => {
      const matchesSearch =
        !query ||
        template.bookName.toLowerCase().includes(query) ||
        template.passageTitle.toLowerCase().includes(query);
      const matchesBook = templateBookFilter === "all" || template.bookName === templateBookFilter;
      const matchesLevel = templateLevelFilter === "all" || template.level === templateLevelFilter;

      return matchesSearch && matchesBook && matchesLevel;
    });
  }, [templateBookFilter, templateLevelFilter, templateSearch, templates]);

  const submittedCount = submissions.filter((submission) => submission.status !== "resubmit").length;
  const assignedSubmissionSlots = assignments.reduce(
    (count, assignment) =>
      count +
      students.filter((student) => isStudentAssignmentTarget(assignment, student)).length *
        assignment.sessions.length,
    0
  );
  const completionRate =
    assignedSubmissionSlots === 0 ? 0 : Math.round((submittedCount / assignedSubmissionSlots) * 100);

  const calculateStudentAchievement = useCallback(
    (student: Student, periodStart?: Date) => {
      const now = new Date();
      const classAssignments = assignments.filter((assignment) =>
        isStudentAssignmentTarget(assignment, student)
      );
      const relevantSessions = classAssignments
        .flatMap((assignment) =>
          assignment.sessions.map((session) => ({
            assignment,
            session
          }))
        )
        .filter(
          ({ session }) => !periodStart || new Date(`${session.dueDate}T23:59:59`) >= periodStart
        );
      const stats = {
        student,
        score: 0,
        submitted: 0,
        total: relevantSessions.length,
        completionRate: 0,
        aplus: 0,
        a: 0,
        b: 0,
        f: 0
      };

      relevantSessions.forEach(({ session }) => {
        const submission = submissions.find(
          (item) => item.sessionId === session.id && item.studentId === student.id
        );
        const submittedInPeriod =
          !periodStart || (submission && new Date(submission.submittedAt) >= periodStart);
        const duePassed = new Date(`${session.dueDate}T23:59:59`) <= now;

        if (submission && submittedInPeriod) {
          stats.submitted += 1;
          stats.score += gradePoints[submission.grade];
          if (submission.grade === "A+") stats.aplus += 1;
          if (submission.grade === "A") stats.a += 1;
          if (submission.grade === "B") stats.b += 1;
          return;
        }

        if (!periodStart || duePassed) {
          stats.f += 1;
        }
      });

      stats.completionRate = stats.total ? Math.round((stats.submitted / stats.total) * 100) : 0;
      return stats;
    },
    [assignments, submissions]
  );

  const selectedClassStudents = useMemo(
    () => students.filter((student) => student.className === selectedAchievementClassName),
    [selectedAchievementClassName, students]
  );

  const selectedClassAchievements = useMemo(
    () =>
      selectedClassStudents
        .map((student) => calculateStudentAchievement(student))
        .sort((left, right) => right.score - left.score || right.aplus - left.aplus),
    [calculateStudentAchievement, selectedClassStudents]
  );

  const weekStart = useMemo(() => getWeekStart(new Date()), []);
  const monthStart = useMemo(() => getMonthStart(new Date()), []);

  const weeklyRankings = useMemo(
    () =>
      students
        .map((student) => calculateStudentAchievement(student, weekStart))
        .filter((stats) => stats.total > 0)
        .sort((left, right) => right.score - left.score || right.completionRate - left.completionRate)
        .slice(0, 10),
    [calculateStudentAchievement, students, weekStart]
  );

  const monthlyRankings = useMemo(
    () =>
      students
        .map((student) => calculateStudentAchievement(student, monthStart))
        .filter((stats) => stats.total > 0)
        .sort((left, right) => right.score - left.score || right.completionRate - left.completionRate)
        .slice(0, 10),
    [calculateStudentAchievement, monthStart, students]
  );

  const monthlyMvp = monthlyRankings[0];

  const loadState = useCallback(async () => {
    setIsLoading(true);
    try {
      const response = await fetch("/api/state");
      if (response.status === 401) {
        const authResponse = await fetch("/api/auth/me");
        const authState = (await authResponse.json()) as {
          user: SessionUser | null;
        };
        setCurrentUser(authState.user);
        setAssignments([]);
        setSubmissions([]);
        setClasses([]);
        setTemplates([]);
        setStudents([]);
        return;
      }
      if (!response.ok) {
        throw new Error("state request failed");
      }

      const state = (await response.json()) as AuthenticatedHomeworkState;
      setCurrentUser(state.currentUser);
      setActiveRole(state.currentUser.role === "student" ? "student" : "teacher");
      if (state.currentUser.role === "student") {
        setStudentView("calendar");
      }
      setAssignments(state.assignments);
      setSubmissions(state.submissions);
      setClasses(state.classes);
      setTemplates(state.templates);
      setStudents(state.students);
      setForm((current) => ({
        ...current,
        className: state.classes.some((classGroup) => classGroup.name === current.className)
          ? current.className
          : (state.classes[0]?.name ?? current.className)
      }));
      setStudentForm((current) => ({
        ...current,
        className: state.classes.some((classGroup) => classGroup.name === current.className)
          ? current.className
          : (state.classes[0]?.name ?? current.className)
      }));
      setSelectedAchievementClassName((current) =>
        current && state.classes.some((classGroup) => classGroup.name === current)
          ? current
          : (state.classes[0]?.name ?? "")
      );
      setSelectedStudentId((current) =>
        state.currentUser.studentId &&
        state.students.some((student) => student.id === state.currentUser.studentId)
          ? state.currentUser.studentId
          : current && state.students.some((student) => student.id === current)
          ? current
          : (state.students[0]?.id ?? "")
      );
      setSelectedAssignmentId((current) =>
        current && state.assignments.some((assignment) => assignment.id === current)
          ? current
          : (state.assignments[0]?.id ?? "")
      );
      setSelectedSessionId((current) => {
        const allSessions = state.assignments.flatMap((assignment) => assignment.sessions);
        return current && allSessions.some((session) => session.id === current)
          ? current
          : (allSessions[0]?.id ?? "");
      });
    } catch {
      setNotice("서버 학습 데이터를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.");
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    const rememberedStudentName = window.localStorage.getItem("power-repeat-student-name");
    if (rememberedStudentName) {
      setStudentLoginForm((current) => ({ ...current, studentName: rememberedStudentName }));
    }

    void loadState();
  }, [loadState]);

  useEffect(() => {
    if (!visibleSessions.length) {
      if (selectedSessionId) {
        setSelectedSessionId("");
      }
      return;
    }

    const sessionStillVisible = visibleSessions.some((item) => item.session.id === selectedSessionId);
    const nextItem = sessionStillVisible
      ? visibleSessions.find((item) => item.session.id === selectedSessionId)
      : visibleSessions[0];

    if (nextItem && nextItem.session.id !== selectedSessionId) {
      setSelectedSessionId(nextItem.session.id);
    }
    if (nextItem && nextItem.assignment.id !== selectedAssignmentId) {
      setSelectedAssignmentId(nextItem.assignment.id);
    }
  }, [selectedAssignmentId, selectedSessionId, visibleSessions]);

  useEffect(() => {
    const kind = detectInAppBrowser();
    setInAppBrowser(kind);
    setMediaCapabilities(probeMediaCapabilities());
    if (kind && typeof window !== "undefined") {
      const bypass = window.sessionStorage.getItem("power-repeat-allow-inapp") === "1";
      setAllowInAppContinue(bypass);
    }

    if (!("speechSynthesis" in window)) {
      return;
    }
    // Warm voice list early; Android often returns [] until voiceschanged.
    void waitForSpeechVoices();
    const warmVoices = () => {
      window.speechSynthesis.getVoices();
    };
    warmVoices();
    window.speechSynthesis.addEventListener("voiceschanged", warmVoices);
    return () => {
      window.speechSynthesis.removeEventListener("voiceschanged", warmVoices);
      if (speechKeepaliveRef.current) {
        window.clearInterval(speechKeepaliveRef.current);
        speechKeepaliveRef.current = null;
      }
      if (speechEndFallbackRef.current) {
        window.clearTimeout(speechEndFallbackRef.current);
        speechEndFallbackRef.current = null;
      }
      window.speechSynthesis.cancel();
      if (audioPreviewUrlRef.current) {
        URL.revokeObjectURL(audioPreviewUrlRef.current);
        audioPreviewUrlRef.current = "";
      }
    };
  }, []);

  const stopTimer = () => {
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  };

  const clearStopFinalizeTimer = () => {
    if (stopFinalizeTimerRef.current) {
      window.clearTimeout(stopFinalizeTimerRef.current);
      stopFinalizeTimerRef.current = null;
    }
  };

  const releaseMediaStream = () => {
    mediaStreamRef.current?.getTracks().forEach((track) => track.stop());
    mediaStreamRef.current = null;
  };

  const clearSpeechKeepalive = () => {
    if (speechKeepaliveRef.current) {
      window.clearInterval(speechKeepaliveRef.current);
      speechKeepaliveRef.current = null;
    }
  };

  const clearSpeechEndFallback = () => {
    if (speechEndFallbackRef.current) {
      window.clearTimeout(speechEndFallbackRef.current);
      speechEndFallbackRef.current = null;
    }
  };

  const ensureMobileAudioUnlocked = () => {
    if (audioUnlockedRef.current) {
      return;
    }
    audioUnlockedRef.current = true;
    void unlockMobileAudio();
  };

  const markPrepComplete = (sessionId: string, segmentId?: string) => {
    if (segmentId) {
      setCompletedPrepSegments((current) => {
        const currentSegments = current[sessionId] ?? [];
        if (currentSegments.includes(segmentId)) {
          return current;
        }

        return {
          ...current,
          [sessionId]: [...currentSegments, segmentId]
        };
      });
      return;
    }

    if (prepSegments.length) {
      setCompletedPrepSegments((current) => ({
        ...current,
        [sessionId]: prepSegments.map((segment) => segment.id)
      }));
    }
  };

  const clearTtsAudio = () => {
    if (ttsAudioRef.current) {
      try {
        ttsAudioRef.current.pause();
        ttsAudioRef.current.removeAttribute("src");
        ttsAudioRef.current.load();
      } catch {
        // ignore
      }
      ttsAudioRef.current = null;
    }
    if (ttsObjectUrlRef.current) {
      URL.revokeObjectURL(ttsObjectUrlRef.current);
      ttsObjectUrlRef.current = "";
    }
  };

  const prepareMicAfterTts = async () => {
    stopNativePronunciation();
    clearTtsAudio();
    ensureMobileAudioUnlocked();
    // Give the browser a beat to release the speaker route before opening the mic.
    await new Promise<void>((resolve) => {
      window.setTimeout(resolve, 180);
    });
  };

  const setRecordingSeconds = (value: number | ((current: number) => number)) => {
    setRecordingSec((current) => {
      const next = typeof value === "function" ? value(current) : value;
      recordingSecRef.current = next;
      return next;
    });
  };

  const resetRecording = () => {
    recordingFinalizedRef.current = true;
    submitAfterStopRef.current = false;
    clearStopFinalizeTimer();
    if (wavRecorderRef.current) {
      try {
        wavRecorderRef.current.discard();
      } catch {
        // ignore
      }
      wavRecorderRef.current = null;
    }
    if (recorderRef.current && (recorderRef.current.state === "recording" || recorderRef.current.state === "paused")) {
      try {
        recorderRef.current.stop();
      } catch {
        // ignore
      }
    }
    recorderRef.current = null;
    releaseMediaStream();
    setRecordingState("idle");
    setRecordingSeconds(0);
    revokeAudioPreview();
    setAudioBlob(null);
    stopNativePronunciation();
    chunksRef.current = [];
    recordedMimeTypeRef.current = "audio/webm";
  };

  const finalizeRecordingBlob = (resolvedType: string) => {
    if (recordingFinalizedRef.current) {
      return;
    }
    recordingFinalizedRef.current = true;
    clearStopFinalizeTimer();
    stopTimer();
    releaseMediaStream();
    recorderRef.current = null;

    const typedChunk = chunksRef.current.find(
      (part): part is Blob => part instanceof Blob && Boolean(part.type)
    );
    const chunkType = typedChunk?.type || resolvedType;
    const blob = new Blob(chunksRef.current, { type: chunkType || resolvedType });
    recordedMimeTypeRef.current = blob.type || resolvedType;
    const shouldSubmit = submitAfterStopRef.current;
    submitAfterStopRef.current = false;

    if (!blob.size) {
      setRecordingState("idle");
      setNotice(
        "녹음 파일이 비어 있습니다. 녹음 시작 후 2초 이상 읽고, 다시 녹음해 주세요. 계속 안 되면 아래 ‘파일로 제출’을 사용하세요."
      );
      return;
    }

    setAudioBlob(blob);
    setAudioPreviewFromBlob(blob);
    setRecordingState("ready");
    if (blob.size > MAX_UPLOAD_BYTES) {
      setNotice(
        `녹음 파일이 큽니다(${formatFileSize(blob.size)}). 제출 한도는 약 ${formatFileSize(MAX_UPLOAD_BYTES)}입니다. 다시 녹음하거나 더 짧은 파일로 제출해 주세요.`
      );
      return;
    }
    if (shouldSubmit) {
      void submitRecording({ blob, durationSec: Math.max(recordingSecRef.current, 1) });
      return;
    }
    setNotice("녹음이 준비되었습니다. 미리듣기로 확인한 뒤 제출하세요.");
  };

  const startRecording = async () => {
    if (isStudentPreview) {
      setNotice("선생님 미리보기에서는 녹음할 수 없습니다.");
      return;
    }
    if (!activeSegment) {
      setNotice("녹음할 구간을 먼저 선택해 주세요.");
      return;
    }
    if (!activeSegmentListened) {
      setNotice("이 구간을 끝까지 들은 뒤 녹음해 주세요.");
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setNotice(
        isAppleMobileBrowser()
          ? "이 브라우저는 녹음을 지원하지 않습니다. Safari에서 다시 열어 주세요."
          : "이 브라우저는 녹음을 지원하지 않습니다. Chrome 앱으로 열어 주세요."
      );
      return;
    }

    try {
      if (recorderRef.current || wavRecorderRef.current) {
        submitAfterStopRef.current = false;
        stopRecording();
      }
      await prepareMicAfterTts();
      clearStopFinalizeTimer();
      recordingFinalizedRef.current = false;
      submitAfterStopRef.current = false;
      setRecordingState("idle");
      setRecordingSeconds(0);
      revokeAudioPreview();
      setAudioBlob(null);
      chunksRef.current = [];

      // Phones: Web Audio WAV is far more reliable than MediaRecorder on Galaxy Chrome.
      if (isMobileRecordingBrowser()) {
        const wavRecorder = await createWavRecorder();
        wavRecorderRef.current = wavRecorder;
        recordedMimeTypeRef.current = "audio/wav";
        wavRecorder.start();
        setRecordingState("recording");
        setNotice("녹음 중입니다. 다 읽은 뒤 ‘녹음 끝내고 제출’을 눌러 주세요.");
        timerRef.current = window.setInterval(() => {
          setRecordingSeconds((seconds) => seconds + 1);
        }, 1000);
        return;
      }

      if (typeof MediaRecorder === "undefined") {
        setNotice("이 브라우저는 녹음을 지원하지 않습니다. 최신 Chrome을 사용해 주세요.");
        return;
      }

      recordedMimeTypeRef.current = "audio/webm";
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          channelCount: 1
        }
      });
      mediaStreamRef.current = stream;
      const mimeType = getPreferredRecorderMimeType();
      const recorderOptions: MediaRecorderOptions = {
        audioBitsPerSecond: SPEECH_AUDIO_BITS_PER_SECOND
      };
      if (mimeType) {
        recorderOptions.mimeType = mimeType;
      }
      let recorder: MediaRecorder;
      try {
        recorder = new MediaRecorder(stream, recorderOptions);
      } catch {
        try {
          recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
        } catch {
          recorder = new MediaRecorder(stream);
        }
      }
      const resolvedType = recorder.mimeType || mimeType || "audio/webm";
      recordedMimeTypeRef.current = resolvedType;

      chunksRef.current = [];
      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          chunksRef.current.push(event.data);
        }
      };
      recorder.onerror = () => {
        clearStopFinalizeTimer();
        stopTimer();
        releaseMediaStream();
        recorderRef.current = null;
        submitAfterStopRef.current = false;
        setRecordingState("idle");
        setNotice("녹음 중 오류가 났습니다. Chrome에서 마이크 권한을 확인한 뒤 다시 시도해 주세요.");
      };
      recorder.onstop = () => {
        finalizeRecordingBlob(resolvedType);
      };

      recorderRef.current = recorder;
      recorder.start(250);
      setRecordingState("recording");
      setNotice("녹음 중입니다. 다 읽은 뒤 ‘녹음 끝내고 제출’을 눌러 주세요.");
      timerRef.current = window.setInterval(() => {
        setRecordingSeconds((seconds) => seconds + 1);
      }, 1000);
    } catch {
      stopTimer();
      releaseMediaStream();
      submitAfterStopRef.current = false;
      if (wavRecorderRef.current) {
        try {
          wavRecorderRef.current.discard();
        } catch {
          // ignore
        }
        wavRecorderRef.current = null;
      }
      setRecordingState("idle");
      setNotice("마이크 권한을 확인해 주세요. 권한을 허용한 뒤 다시 녹음할 수 있습니다.");
    }
  };

  const stopRecording = () => {
    const wavRecorder = wavRecorderRef.current;
    if (wavRecorder) {
      wavRecorderRef.current = null;
      void (async () => {
        try {
          const blob = await wavRecorder.stop();
          stopTimer();
          recordingFinalizedRef.current = true;
          recordedMimeTypeRef.current = "audio/wav";
          const elapsed = Math.max(recordingSecRef.current, wavRecorder.getElapsedSec(), 1);
          setRecordingSeconds(elapsed);
          const shouldSubmit = submitAfterStopRef.current;
          submitAfterStopRef.current = false;
          if (!blob.size) {
            setRecordingState("idle");
            setNotice("녹음 파일이 비어 있습니다. 다시 녹음해 주세요.");
            return;
          }
          setAudioBlob(blob);
          setAudioPreviewFromBlob(blob);
          setRecordingState("ready");
          if (blob.size > MAX_UPLOAD_BYTES) {
            setNotice(
              `녹음 파일이 큽니다(${formatFileSize(blob.size)}). 제출 한도는 약 ${formatFileSize(MAX_UPLOAD_BYTES)}입니다. 더 짧게 녹음해 주세요.`
            );
            return;
          }
          if (shouldSubmit) {
            void submitRecording({ blob, durationSec: elapsed });
            return;
          }
          setNotice("녹음이 준비되었습니다. 미리듣기로 확인한 뒤 제출하세요.");
        } catch {
          stopTimer();
          submitAfterStopRef.current = false;
          setRecordingState("idle");
          setNotice("녹음을 끝내지 못했습니다. 다시 녹음해 주세요.");
        }
      })();
      return;
    }

    const recorder = recorderRef.current;
    if (!recorder) {
      return;
    }
    if (recorder.state !== "recording" && recorder.state !== "paused") {
      return;
    }

    const resolvedType = recordedMimeTypeRef.current || "audio/webm";
    clearStopFinalizeTimer();
    stopFinalizeTimerRef.current = window.setTimeout(() => {
      finalizeRecordingBlob(resolvedType);
    }, 2000);

    try {
      recorder.requestData();
    } catch {
      // ignore
    }
    try {
      recorder.stop();
    } catch {
      finalizeRecordingBlob(resolvedType);
    }
  };

  const stopRecordingAndSubmit = () => {
    if (recordingState !== "recording") {
      return;
    }
    submitAfterStopRef.current = true;
    setNotice("녹음을 저장하고 제출하는 중...");
    stopRecording();
  };

  const playNativePronunciation = (text?: string, segmentId?: string) => {
    if (!selectedAssignment || !selectedSession) {
      return;
    }

    const nextSpeakingSegmentId = segmentId ?? "full";
    if (isSpeaking && speakingSegmentId === nextSpeakingSegmentId) {
      stopNativePronunciation();
      return;
    }

    if (segmentId) {
      const segmentIndex = prepSegments.findIndex((segment) => segment.id === segmentId);
      if (segmentIndex >= 0) {
        setActiveSegmentIndex(segmentIndex);
      }
    }

    const speechText = (text ?? selectedSessionPassage).trim();
    if (!speechText) {
      setNotice("들을 본문이 없습니다.");
      return;
    }

    ensureMobileAudioUnlocked();
    const speechToken = speechTokenRef.current + 1;
    speechTokenRef.current = speechToken;
    const sessionId = selectedSession.id;
    const appleMobile = isAppleMobileBrowser();
    clearSpeechKeepalive();
    clearSpeechEndFallback();
    clearTtsAudio();
    try {
      window.speechSynthesis?.cancel();
    } catch {
      // ignore
    }

    const finishSpeechSuccess = () => {
      if (speechTokenRef.current !== speechToken) {
        return;
      }
      clearSpeechKeepalive();
      clearSpeechEndFallback();
      clearTtsAudio();
      setIsSpeaking(false);
      setSpeakingSegmentId(null);
      markPrepComplete(sessionId, segmentId);
    };

    const playBrowserSpeechFallback = () => {
      if (!("speechSynthesis" in window) || !("SpeechSynthesisUtterance" in window)) {
        setIsSpeaking(false);
        setSpeakingSegmentId(null);
        setNotice(
          appleMobile
            ? "본문 듣기를 준비하지 못했습니다. Safari에서 다시 시도해 주세요."
            : "본문 듣기를 준비하지 못했습니다. Chrome에서 다시 시도해 주세요."
        );
        return;
      }

      const synth = window.speechSynthesis;
      const chunks = splitSpeechTextChunks(speechText, 140);
      const voices = synth.getVoices();

      const speakChunk = (index: number) => {
        if (speechTokenRef.current !== speechToken) {
          return;
        }
        const chunkText = chunks[index];
        if (!chunkText) {
          finishSpeechSuccess();
          return;
        }
        const utterance = new SpeechSynthesisUtterance(chunkText);
        const preferredVoice = pickEnglishVoice(voices);
        utterance.lang = preferredVoice?.lang || "en-US";
        utterance.rate = Math.min(Math.max(SPEECH_RATE, 0.75), 1);
        utterance.volume = 1;
        if (preferredVoice) {
          utterance.voice = preferredVoice;
        }
        utterance.onend = () => {
          if (index < chunks.length - 1) {
            window.setTimeout(() => speakChunk(index + 1), 40);
            return;
          }
          finishSpeechSuccess();
        };
        utterance.onerror = () => {
          if (index < chunks.length - 1) {
            window.setTimeout(() => speakChunk(index + 1), 60);
            return;
          }
          setIsSpeaking(false);
          setSpeakingSegmentId(null);
          setNotice("본문 듣기 재생에 실패했습니다. 다시 눌러 주세요.");
        };
        synth.speak(utterance);
      };

      speakChunk(0);
    };

    setIsSpeaking(true);
    setSpeakingSegmentId(nextSpeakingSegmentId);
    setNotice("발음 음성을 준비하는 중...");

    // Phone-reliable path: server MP3 + HTMLAudioElement (not device speechSynthesis).
    void (async () => {
      try {
        const response = await fetch("/api/tts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({ text: speechText, slow: true })
        });
        if (!response.ok) {
          const payload = (await response.json().catch(() => null)) as { error?: string } | null;
          throw new Error(payload?.error || `TTS 실패 (${response.status})`);
        }
        const blob = await response.blob();
        if (speechTokenRef.current !== speechToken) {
          return;
        }
        if (!blob.size) {
          throw new Error("empty audio");
        }

        const objectUrl = URL.createObjectURL(blob);
        ttsObjectUrlRef.current = objectUrl;
        const audio = new Audio();
        audio.preload = "auto";
        audio.setAttribute("playsinline", "true");
        audio.src = objectUrl;
        ttsAudioRef.current = audio;

        audio.onended = () => {
          finishSpeechSuccess();
          setNotice("듣기 완료. 이제 녹음할 수 있어요.");
        };
        audio.ontimeupdate = () => {
          if (speechTokenRef.current !== speechToken || !segmentId) {
            return;
          }
          const duration = audio.duration;
          if (!Number.isFinite(duration) || duration <= 0) {
            return;
          }
          // Some phones skip onended; mark listen complete near the end.
          if (audio.currentTime / duration >= 0.85) {
            markPrepComplete(sessionId, segmentId);
          }
        };
        audio.onerror = () => {
          if (speechTokenRef.current !== speechToken) {
            return;
          }
          clearTtsAudio();
          setNotice("음성 재생에 실패해 브라우저 음성으로 다시 시도합니다.");
          playBrowserSpeechFallback();
        };

        await audio.play();
        if (speechTokenRef.current === speechToken) {
          setNotice("발음을 듣고 있습니다. 끝까지 들으면 녹음할 수 있어요.");
        }
      } catch {
        if (speechTokenRef.current !== speechToken) {
          return;
        }
        setNotice("서버 음성을 쓰지 못해 브라우저 음성으로 재생합니다.");
        playBrowserSpeechFallback();
      }
    })();
  };

  const stopNativePronunciation = () => {
    speechTokenRef.current += 1;
    clearSpeechKeepalive();
    clearSpeechEndFallback();
    clearTtsAudio();
    try {
      window.speechSynthesis?.cancel();
    } catch {
      // ignore
    }
    setIsSpeaking(false);
    setSpeakingSegmentId(null);
  };

  const login = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const email = loginForm.email.trim();
    const password = loginForm.password;
    if (!email || !password) {
      setNotice("선생님 아이디와 비밀번호를 입력해 주세요.");
      return;
    }

    setIsSaving(true);
    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ email, password })
      });

      if (!response.ok) {
        throw new Error("login failed");
      }

      await loadState();
      setNotice("로그인되었습니다.");
    } catch {
      setNotice("로그인에 실패했습니다. 아이디와 비밀번호를 확인해 주세요.");
    } finally {
      setIsSaving(false);
    }
  };

  const studentQuickLogin = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!studentLoginForm.studentName.trim() || !/^\d{4}$/.test(studentLoginForm.loginCode)) {
      setNotice("학생 이름과 4자리 코드를 입력해 주세요.");
      return;
    }

    setIsSaving(true);
    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify(studentLoginForm)
      });

      if (!response.ok) {
        throw new Error("student login failed");
      }

      window.localStorage.setItem("power-repeat-student-name", studentLoginForm.studentName.trim());
      await loadState();
      setNotice("학생으로 로그인되었습니다.");
    } catch {
      setNotice("학생 로그인에 실패했습니다. 이름과 4자리 코드를 확인해 주세요.");
    } finally {
      setIsSaving(false);
    }
  };

  const logout = async () => {
    await fetch("/api/auth/logout", { method: "POST" });
    setCurrentUser(null);
    setAssignments([]);
    setSubmissions([]);
    setClasses([]);
    setTemplates([]);
    setStudents([]);
    setSelectedStudentId("");
    setSelectedAssignmentId("");
    setSelectedSessionId("");
    setIsStudentPreview(false);
    setActiveRole("teacher");
    setStudentView("calendar");
    resetRecording();
    await loadState();
    setNotice("로그아웃되었습니다.");
  };

  const submitRecording = async (options?: { blob?: Blob; durationSec?: number }) => {
    if (isStudentPreview) {
      setNotice("선생님 미리보기에서는 제출할 수 없습니다.");
      return;
    }
    const blobForSubmit = options?.blob ?? audioBlob;
    if (!selectedAssignment || !selectedSession || !selectedStudent || !blobForSubmit || !activeSegment) {
      setNotice("제출할 녹음이 없습니다. 먼저 녹음하거나 파일을 선택해 주세요.");
      return;
    }

    if (!activeSegmentListened) {
      setNotice("이 구간을 끝까지 들은 뒤 녹음·제출해 주세요.");
      return;
    }

    if (blobForSubmit.size < 64) {
      setNotice("녹음 파일이 비어 있습니다. 다시 녹음한 뒤 미리듣기로 확인해 주세요.");
      return;
    }

    if (blobForSubmit.size > MAX_UPLOAD_BYTES) {
      setNotice(
        `녹음 파일이 너무 큽니다(${formatFileSize(blobForSubmit.size)}). 제출 한도는 약 ${formatFileSize(MAX_UPLOAD_BYTES)}입니다. 앱에서 다시 녹음하거나 압축된 오디오로 제출해 주세요.`
      );
      return;
    }

    const previousSubmission = submissions.find(
      (item) => item.sessionId === selectedSession.id && item.studentId === selectedStudent.id
    );
    if (previousSubmission && !isSessionWithinDeadline(selectedSession.dueDate)) {
      setNotice("제출 기간이 끝나 등급을 더 이상 올릴 수 없습니다.");
      return;
    }

    setIsSaving(true);
    setNotice("녹음을 올리는 중...");
    try {
      const normalizedType =
        (blobForSubmit.type || recordedMimeTypeRef.current || "audio/webm").split(";")[0]?.trim() ||
        "audio/webm";
      const extension = getAudioFileExtension(normalizedType);
      const fileName = `segment-${selectedSession.id}-${activeSegmentIndex + 1}.${extension}`;
      // Rebuild blob with an explicit type — some Galaxy recordings have empty blob.type.
      const uploadBlob =
        blobForSubmit.type && blobForSubmit.type === normalizedType
          ? blobForSubmit
          : new Blob([blobForSubmit], { type: normalizedType });
      let audioPart: Blob = uploadBlob;
      try {
        if (typeof File !== "undefined") {
          audioPart = new File([uploadBlob], fileName, { type: normalizedType });
        }
      } catch {
        audioPart = uploadBlob;
      }

      const durationForSubmit = Math.max(
        options?.durationSec ?? 0,
        recordingSecRef.current,
        recordingSec,
        1
      );

      const parseSubmissionResponse = async (response: Response) => {
        const payload = (await response.json().catch(() => null)) as
          | (Submission & { error?: string })
          | { error?: string }
          | null;
        if (!response.ok) {
          if (response.status === 413) {
            throw new Error(
              `녹음 파일이 서버 업로드 한도를 초과했습니다. 앱에서 다시 녹음해 주세요. (현재 ${formatFileSize(uploadBlob.size)})`
            );
          }
          if (response.status === 401 || response.status === 403) {
            throw new Error("로그인이 만료되었습니다. 다시 로그인한 뒤 제출해 주세요.");
          }
          throw new Error(
            payload && "error" in payload && payload.error
              ? payload.error
              : `제출 실패 (${response.status}). 파일 크기 ${formatFileSize(uploadBlob.size)}, 형식 ${normalizedType}`
          );
        }
        return payload as Submission;
      };

      const uploadDirectToSignedUrl = async (signedUrl: string) => {
        // Raw body first (simple for phones), then FormData style used by supabase-js.
        let uploadResponse = await fetch(signedUrl, {
          method: "PUT",
          headers: {
            "Content-Type": normalizedType,
            "x-upsert": "true"
          },
          body: uploadBlob
        });
        if (uploadResponse.ok) {
          return;
        }
        const form = new FormData();
        form.append("cacheControl", "3600");
        form.append("", audioPart, fileName);
        uploadResponse = await fetch(signedUrl, {
          method: "PUT",
          headers: { "x-upsert": "true" },
          body: form
        });
        if (!uploadResponse.ok) {
          throw new Error(
            `스토리지 직접 업로드 실패 (${uploadResponse.status}). 네트워크를 확인한 뒤 다시 시도해 주세요.`
          );
        }
      };

      let submission: Submission | null = null;
      let preferProxy = false;

      // Preferred path: browser → Supabase Storage (skips Vercel body limit).
      const urlResponse = await fetch("/api/submissions/segments/upload-url", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ contentType: normalizedType })
      });
      const urlPayload = (await urlResponse.json().catch(() => null)) as
        | {
            mode?: "direct" | "proxy";
            signedUrl?: string;
            path?: string;
            uploadTicket?: string;
            error?: string;
          }
        | null;

      if (urlResponse.status === 401 || urlResponse.status === 403) {
        throw new Error("로그인이 만료되었습니다. 다시 로그인한 뒤 제출해 주세요.");
      }

      if (
        urlResponse.ok &&
        urlPayload?.mode === "direct" &&
        urlPayload.signedUrl &&
        urlPayload.path &&
        urlPayload.uploadTicket
      ) {
        try {
          setNotice("녹음을 클라우드에 올리는 중...");
          await uploadDirectToSignedUrl(urlPayload.signedUrl);
        } catch {
          preferProxy = true;
        }

        if (!preferProxy) {
          setNotice("제출 기록 저장 중...");
          const finalizeResponse = await fetch("/api/submissions/segments", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "same-origin",
            body: JSON.stringify({
              assignmentId: selectedAssignment.id,
              sessionId: selectedSession.id,
              segmentIndex: activeSegmentIndex,
              segmentId: activeSegment.id,
              durationSec: durationForSubmit,
              totalSegments: Math.max(prepSegments.length, 1),
              audioFileName: urlPayload.path,
              audioContentType: normalizedType,
              uploadTicket: urlPayload.uploadTicket
            })
          });
          submission = await parseSubmissionResponse(finalizeResponse);
        }
      } else {
        preferProxy = true;
      }

      if (!submission) {
        setNotice("서버로 녹음을 올리는 중...");
        const formData = new FormData();
        formData.append("assignmentId", selectedAssignment.id);
        formData.append("sessionId", selectedSession.id);
        formData.append("segmentIndex", String(activeSegmentIndex));
        formData.append("segmentId", activeSegment.id);
        formData.append("durationSec", String(durationForSubmit));
        formData.append("totalSegments", String(Math.max(prepSegments.length, 1)));
        formData.append("audio", audioPart, fileName);

        const response = await fetch("/api/submissions/segments", {
          method: "POST",
          body: formData,
          credentials: "same-origin"
        });
        submission = await parseSubmissionResponse(response);
      }
      const previousGrade = previousSubmission?.grade;
      setSubmissions((current) => [
        submission,
        ...current.filter(
          (item) => !(item.sessionId === selectedSession.id && item.studentId === selectedStudent.id)
        )
      ]);
      resetRecording();

      const nextIncomplete = prepSegments.findIndex(
        (segment, index) =>
          !(submission.segmentRecordings ?? []).some(
            (item) => item.segmentId === segment.id || item.segmentIndex === index
          )
      );
      if (nextIncomplete >= 0) {
        setActiveSegmentIndex(nextIncomplete);
      }

      const improved =
        previousGrade && gradeRank[submission.grade] > gradeRank[previousGrade]
          ? ` ${previousGrade} → ${submission.grade}로 올랐어요!`
          : "";
      const progressText = `${submission.segmentRecordings?.length ?? 0}/${prepSegments.length} 구간 제출`;
      const canImproveMore =
        submission.grade !== "A" && isSessionWithinDeadline(selectedSession.dueDate)
          ? " 남은 구간을 마저 제출하면 A가 됩니다."
          : "";
      setNotice(
        `${activeSegmentIndex + 1}번 구간 제출 완료! ${progressText} · 등급 ${submission.grade}.${improved}${canImproveMore}`
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      setNotice(
        message
          ? `녹음 제출에 실패했습니다: ${message}`
          : "녹음 제출에 실패했습니다. 네트워크 상태를 확인하고 다시 시도해 주세요."
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleUploadFallback = (event: ChangeEvent<HTMLInputElement>) => {
    if (isStudentPreview) {
      setNotice("선생님 미리보기에서는 파일을 제출할 수 없습니다.");
      event.target.value = "";
      return;
    }
    const file = event.target.files?.[0];
    if (!file) {
      return;
    }

    setAudioBlob(file);
    setAudioPreviewFromBlob(file);
    setRecordingState("ready");
    setRecordingSeconds(Math.max(1, Math.round(file.size / 16000)));
    if (file.size > MAX_UPLOAD_BYTES) {
      setNotice(
        `선택한 파일이 큽니다(${formatFileSize(file.size)}). 제출 한도는 약 ${formatFileSize(MAX_UPLOAD_BYTES)}입니다. 앱에서 다시 녹음해 주세요.`
      );
      return;
    }
    setNotice("녹음 파일을 불러왔습니다. 미리듣기 후 제출하세요.");
  };

  const updateAssignmentForm = (
    changes: Partial<AssignmentForm>,
    options: { resetDates?: boolean; resetRanges?: boolean } = {}
  ) => {
    const nextPassage = changes.passage === undefined ? form.passage : changes.passage;
    const nextMode = changes.mode ?? form.mode;
    const shouldForceSingle = nextMode === "split" && !isLongHomeworkPassage(nextPassage);

    if (shouldForceSingle && form.mode === "split") {
      setNotice("본문이 짧아져 통 배정으로 변경했습니다. 구간 분할은 긴 숙제만 사용할 수 있습니다.");
    }

    setForm((current) => {
      const mergedForm: AssignmentForm = {
        ...current,
        ...changes,
        sessionCount:
          changes.sessionCount === undefined
            ? current.sessionCount
            : clampSessionCount(changes.sessionCount)
      };
      const forceSingle = mergedForm.mode === "split" && !isLongHomeworkPassage(mergedForm.passage);
      const nextForm: AssignmentForm = forceSingle
        ? { ...mergedForm, mode: "single", sessionCount: 1 }
        : mergedForm;

      return {
        ...nextForm,
        sessionDrafts:
          current.sessionDrafts.length === 0 && !options.resetDates
            ? []
            : buildDraftsForForm(nextForm, {
                ...options,
                resetRanges: options.resetRanges || forceSingle
              })
      };
    });
  };

  const updateSessionDraft = (index: number, changes: Partial<SessionDraft>) => {
    setForm((current) => {
      const lastSegmentIndex = Math.max(formPrepSegments.length - 1, 0);
      const nextDrafts = current.sessionDrafts.map((draft, draftIndex) => {
        if (draftIndex !== index) {
          return draft;
        }

        const draftWithChanges = {
          ...draft,
          ...changes
        };
        const segmentStart = Math.max(
          0,
          Math.min(Math.round(draftWithChanges.segmentStart), lastSegmentIndex)
        );
        const segmentEnd = Math.max(
          segmentStart,
          Math.min(Math.round(draftWithChanges.segmentEnd), lastSegmentIndex)
        );

        const assignedDate = draftWithChanges.assignedDate || draftWithChanges.dueDate;

        return {
          ...draftWithChanges,
          assignedDate,
          dueDate: assignedDate ? getMonthEndDate(assignedDate) : draftWithChanges.dueDate,
          segmentStart,
          segmentEnd
        };
      });

      return {
        ...current,
        dueDate: nextDrafts[nextDrafts.length - 1]?.dueDate ?? current.dueDate,
        sessionDrafts: nextDrafts
      };
    });
  };

  const changeAssignTargetType = (targetType: AssignTargetType) => {
    setForm((current) => ({
      ...current,
      targetType,
      studentIds: targetType === "class" ? [] : current.studentIds
    }));
  };

  const toggleTargetStudent = (studentId: string) => {
    setForm((current) => ({
      ...current,
      studentIds: current.studentIds.includes(studentId)
        ? current.studentIds.filter((id) => id !== studentId)
        : [...current.studentIds, studentId]
    }));
  };

  const changeAssignmentMode = (mode: AssignmentMode, options?: { sessionCount?: number }) => {
    setForm((current) => {
      if (mode === "split" && !isLongHomeworkPassage(current.passage)) {
        return current;
      }

      const dates = getUniqueSortedDates(current.sessionDrafts.map(getDraftAssignedDate));
      const fallbackCount = options?.sessionCount ?? current.sessionCount;
      const nextForm: AssignmentForm = {
        ...current,
        mode,
        sessionCount: mode === "single" ? 1 : clampSessionCount(dates.length || fallbackCount)
      };

      return buildFormWithAssignedDates(nextForm, mode === "single" ? dates.slice(0, 1) : dates, {
        resetRanges: true
      });
    });
  };

  const selectAssignmentMode = (mode: AssignmentMode) => {
    if (mode === "split" && form.passage.trim() && !isLongHomeworkPassage(form.passage)) {
      setNotice("구간 분할은 긴 숙제만 사용할 수 있습니다. 짧은 본문은 통 배정을 사용해 주세요.");
      return;
    }

    changeAssignmentMode(mode);
  };

  const confirmSplitHomework = () => {
    const suggestedCount = getSuggestedSplitSessionCount(form.passage);
    changeAssignmentMode("split", { sessionCount: suggestedCount });
    setSplitPromptOpen(false);
    setAssignStep(4);
    setNotice(
      `구간 분할로 설정했습니다. 배정일이 ${suggestedCount}개보다 적으면 2단계에서 날짜를 더 골라 주세요.`
    );
  };

  const declineSplitHomework = () => {
    if (form.mode === "split") {
      changeAssignmentMode("single");
    }
    setSplitPromptOpen(false);
    setAssignStep(4);
  };

  const selectTeacherCalendarDate = (dateString: string) => {
    if (
      form.mode !== "single" &&
      !teacherSelectedDateSet.has(dateString) &&
      selectedTeacherDates.length >= MAX_SESSION_COUNT
    ) {
      setNotice("배정일은 최대 5개까지 선택할 수 있습니다.");
      return;
    }

    setForm((current) => {
      const currentDates = getUniqueSortedDates(current.sessionDrafts.map(getDraftAssignedDate));
      const nextDates =
        current.mode === "single"
          ? [dateString]
          : currentDates.includes(dateString)
            ? currentDates.filter((selectedDate) => selectedDate !== dateString)
            : [...currentDates, dateString];

      return buildFormWithAssignedDates(current, nextDates);
    });
  };

  const selectHomeworkSession = (item: VisibleSession) => {
    setSelectedSessionId(item.session.id);
    setSelectedAssignmentId(item.assignment.id);
    resetRecording();
  };

  const openHomeworkRecord = (item: VisibleSession) => {
    selectHomeworkSession(item);
    setSelectedCalendarDate(getSessionAssignedDate(item.session));
    setStudentView("record");
  };

  const backToHomeworkCalendar = () => {
    setStudentView("calendar");
    // In teacher preview, show the student's full homework list rather than one pinned day.
    if (isStudentPreview) {
      setSelectedCalendarDate("");
    }
    resetRecording();
  };

  const selectCalendarDate = (dateString: string) => {
    const daySessions = sessionsByDate.get(dateString) ?? [];
    if (!daySessions.length) {
      setSelectedCalendarDate((current) => (current === dateString ? "" : dateString));
      return;
    }

    if (daySessions.length > 1) {
      setSelectedCalendarDate((current) => (current === dateString ? "" : dateString));
      return;
    }

    setSelectedCalendarDate(dateString);
    openHomeworkRecord(daySessions[0]);
  };

  const openCalendarHomeworkBlock = (dateString: string, item: VisibleSession) => {
    setSelectedCalendarDate(dateString);
    openHomeworkRecord(item);
  };

  const moveCalendarMonth = (monthOffset: number) => {
    setCalendarMonth((current) => new Date(current.getFullYear(), current.getMonth() + monthOffset, 1));
  };

  const moveTeacherCalendarMonth = (monthOffset: number) => {
    setTeacherCalendarMonth(
      (current) => new Date(current.getFullYear(), current.getMonth() + monthOffset, 1)
    );
  };

  const createAssignment = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (assignStep !== 4) {
      return;
    }
    if (!form.className.trim()) {
      setNotice("배정할 반을 선택해 주세요.");
      setAssignStep(1);
      return;
    }
    if (form.targetType === "students" && !form.studentIds.length) {
      setNotice("개별 학생 배정을 선택했다면 학생을 한 명 이상 선택해 주세요.");
      setAssignStep(1);
      return;
    }
    if (!form.sessionDrafts.length || form.sessionDrafts.some((session) => !session.assignedDate)) {
      setNotice("달력에서 배정할 요일을 하나 이상 선택해 주세요.");
      setAssignStep(2);
      return;
    }
    if (!form.bookName.trim() || !form.passageTitle.trim() || !form.passage.trim()) {
      setNotice("책이름, 본문제목, 본문은 필수입니다.");
      setAssignStep(3);
      return;
    }

    const assignmentMode =
      form.mode === "split" && !isLongHomeworkPassage(form.passage) ? "single" : form.mode;
    if (assignmentMode !== form.mode) {
      changeAssignmentMode("single");
      setNotice("짧은 본문은 구간 분할할 수 없어 통 배정으로 변경했습니다. 다시 확인해 주세요.");
      setAssignStep(2);
      return;
    }

    setIsSaving(true);
    try {
      const sessionDrafts = buildDraftsForForm({ ...form, mode: assignmentMode });
      const lastDueDate = sessionDrafts[sessionDrafts.length - 1]?.dueDate ?? form.dueDate;
      const response = await fetch("/api/assignments", {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          ...form,
          studentIds: form.targetType === "students" ? form.studentIds : [],
          mode: assignmentMode,
          dueDate: lastDueDate,
          sessions: sessionDrafts
        })
      });

      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { error?: string } | null;
        throw new Error(payload?.error || "assignment request failed");
      }

      const nextAssignment = (await response.json()) as Assignment;
      setSelectedAssignmentId(nextAssignment.id);
      setSelectedSessionId(nextAssignment.sessions[0]?.id ?? "");
      setAssignSuccessTitle(nextAssignment.passageTitle);
      setForm((current) => {
        const dueDate = getDefaultDueDate();
        const nextForm: AssignmentForm = {
          ...current,
          passageTitle: "",
          passage: "",
          targetType: "class",
          studentIds: [],
          dueDate,
          mode: current.mode,
          sessionCount: current.mode === "single" ? 1 : current.sessionCount,
          sessionDrafts: []
        };
        return nextForm;
      });
      setAssignStep(1);
      await loadState();
      setNotice(
        `"${nextAssignment.passageTitle}" 배정이 완료되었습니다. 아래에서 다른 본문을 이어서 배정할 수 있습니다.`
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      setNotice(
        message
          ? `과제 배정에 실패했습니다: ${message}`
          : "과제 배정에 실패했습니다. 입력값을 확인하고 다시 시도해 주세요."
      );
    } finally {
      setIsSaving(false);
    }
  };

  const continueAssigning = () => {
    setAssignSuccessTitle("");
    setAssignStep(1);
    setNotice("다른 본문을 입력하거나 템플릿을 불러와 이어서 배정하세요. 달력에 기존 배정이 색으로 표시됩니다.");
    window.requestAnimationFrame(() => {
      document.getElementById("assignment-create")?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  };

  const openAssignmentStatus = (className?: string) => {
    const nextClass =
      typeof className === "string" && className.trim() ? className.trim() : "all";
    setStatusClassFilter(nextClass);
    if (nextClass !== "all") {
      setSelectedAchievementClassName(nextClass);
    }
    setTeacherCategory("roster");
    window.requestAnimationFrame(() => {
      document.getElementById("assignment-status")?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  };

  const openStatusClassDetail = (className: string, anchorId = "assignment-status") => {
    setStatusClassFilter(className);
    setSelectedAchievementClassName(className);
    setTeacherCategory("roster");
    window.requestAnimationFrame(() => {
      document.getElementById(anchorId)?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  };

  const openSubmissionReview = (className?: string) => {
    const nextClass =
      typeof className === "string" && className.trim()
        ? className.trim()
        : statusClassFilter !== "all"
          ? statusClassFilter
          : "all";

    if (nextClass === "all") {
      openAssignmentStatus();
      return;
    }

    openStatusClassDetail(nextClass, "submission-review");
  };

  const goToAssignStep = (step: AssignStep) => {
    if (step > 1 && !form.className.trim()) {
      setNotice("1단계에서 반을 먼저 선택해 주세요.");
      setAssignStep(1);
      return;
    }
    if (step > 1 && form.targetType === "students" && !form.studentIds.length) {
      setNotice("1단계에서 개별 배정할 학생을 한 명 이상 선택해 주세요.");
      setAssignStep(1);
      return;
    }
    if (
      step > 2 &&
      (!form.sessionDrafts.length || form.sessionDrafts.some((session) => !session.assignedDate))
    ) {
      setNotice("2단계에서 달력으로 배정일을 하나 이상 선택해 주세요.");
      setAssignStep(2);
      return;
    }
    if (step > 3 && (!form.bookName.trim() || !form.passageTitle.trim() || !form.passage.trim())) {
      setNotice("3단계에서 책이름, 본문제목, 본문을 입력해 주세요.");
      setAssignStep(3);
      return;
    }
    if (step > 3 && form.mode === "split" && !isLongHomeworkPassage(form.passage)) {
      changeAssignmentMode("single");
      setNotice("짧은 본문은 통 배정으로 진행합니다. 구간 분할은 긴 숙제만 사용할 수 있습니다.");
    }
    if (
      step === 4 &&
      assignStep === 3 &&
      isLongHomeworkPassage(form.passage) &&
      form.mode === "single"
    ) {
      setSplitPromptOpen(true);
      return;
    }
    setAssignStep(step);
  };

  const openStudentPreviewFor = (
    studentId: string,
    options: {
      assignmentId?: string;
      openRecord?: boolean;
      returnStep?: AssignStep;
      returnCategory?: "content" | "roster";
      returnAnchor?: string;
    } = {}
  ) => {
    const previewStudent = students.find((student) => student.id === studentId && student.active);
    if (!previewStudent) {
      setNotice("미리볼 학생이 없습니다. 반과 학생을 확인해 주세요.");
      return;
    }

    const targetAssignment =
      (options.assignmentId
        ? assignments.find((assignment) => assignment.id === options.assignmentId)
        : undefined) ??
      assignments.find(
        (assignment) =>
          isStudentAssignmentTarget(assignment, previewStudent) &&
          (!options.assignmentId || assignment.id === options.assignmentId)
      );
    const targetSession = options.assignmentId
      ? targetAssignment?.sessions[0]
      : undefined;
    const openRecord = Boolean(options.openRecord && targetSession);
    const focusDate = targetSession ? getSessionAssignedDate(targetSession) : "";

    setPreviewPickerAssignment(null);
    setSelectedStudentId(previewStudent.id);
    setSelectedAssignmentId(targetAssignment?.id ?? "");
    setSelectedSessionId(targetSession?.id ?? "");
    // Only pin a calendar day when opening a specific homework record.
    // Otherwise the homework list is filtered to that single day and looks "empty".
    setSelectedCalendarDate(openRecord ? focusDate : "");
    if (focusDate) {
      setCalendarMonth(getMonthStart(new Date(`${focusDate}T12:00:00`)));
    }
    resetRecording();
    setStudentView(openRecord ? "record" : "calendar");
    setPreviewReturnStep(options.returnStep ?? 1);
    setPreviewReturnCategory(options.returnCategory ?? "content");
    setPreviewReturnAnchor(options.returnAnchor ?? "assignment-create");
    setIsStudentPreview(true);
    setActiveRole("student");
    setNotice(
      `선생님 미리보기 · ${previewStudent.name} 화면입니다. 녹음/제출은 할 수 없습니다.`
    );
  };

  const openStudentPreview = () => {
    const previewStudent =
      form.targetType === "students" && form.studentIds.length
        ? students.find((student) => student.id === form.studentIds[0])
        : formClassStudents[0] ??
          students.find((student) => student.className === form.className && student.active);

    if (!previewStudent) {
      setNotice("미리볼 학생이 없습니다. 반과 학생을 확인해 주세요.");
      return;
    }

    openStudentPreviewFor(previewStudent.id, { returnStep: 4 });
  };

  const openAssignedHomeworkPreview = (assignment: Assignment) => {
    const targetStudents = assignment.studentIds?.length
      ? students.filter(
          (student) => student.active && assignment.studentIds?.includes(student.id)
        )
      : students.filter(
          (student) => student.active && student.className === assignment.className
        );

    if (!targetStudents.length) {
      setNotice("이 숙제를 미리볼 학생이 없습니다.");
      return;
    }

    if (targetStudents.length === 1) {
      openStudentPreviewFor(targetStudents[0].id, {
        assignmentId: assignment.id,
        openRecord: true,
        returnStep: 1
      });
      return;
    }

    setPreviewPickerAssignment(assignment);
  };

  const exitStudentPreview = () => {
    const returnStep = previewReturnStep ?? 1;
    const returnCategory = previewReturnCategory;
    const returnAnchor = previewReturnAnchor;
    setIsStudentPreview(false);
    setPreviewPickerAssignment(null);
    setPreviewReturnStep(null);
    setPreviewReturnCategory("content");
    setPreviewReturnAnchor("assignment-create");
    setActiveRole("teacher");
    setTeacherCategory(returnCategory);
    if (returnCategory === "content") {
      setAssignStep(returnStep);
    }
    setStudentView("calendar");
    setNotice("선생님 화면으로 돌아왔습니다.");
    window.requestAnimationFrame(() => {
      document.getElementById(returnAnchor)?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  };

  const loadTemplateIntoForm = (template: PassageTemplate) => {
    setAssignSuccessTitle("");
    setForm((current) => {
      const nextForm: AssignmentForm = {
        ...current,
        bookName: template.bookName,
        level: template.level,
        passageTitle: template.passageTitle,
        passage: template.passage,
        instructions: template.instructions
      };

      return {
        ...nextForm,
        sessionDrafts: current.sessionDrafts.length
          ? buildDraftsForForm(nextForm, { resetRanges: true })
          : []
      };
    });
    setAssignStep(3);
    setTeacherCategory("content");
    setNotice(
      template.passage.trim()
        ? `"${template.passageTitle}" 본문을 불러왔습니다. 아래에서 뺄 문장을 편집한 뒤 다음으로 진행하세요.`
        : `"${template.passageTitle}" 템플릿에 본문이 비어 있습니다. 아래에 본문을 입력해 주세요.`
    );
    window.requestAnimationFrame(() => {
      document.getElementById("assign-passage-step")?.scrollIntoView({ behavior: "smooth", block: "start" });
      window.setTimeout(() => {
        document.getElementById("assign-passage-editor")?.focus();
      }, 120);
    });
  };

  const deleteAssignmentForClass = async (assignment: Assignment) => {
    const confirmed = window.confirm(
      `"${assignment.passageTitle}" 과제를 삭제할까요?\n제출 기록과 녹음 파일도 함께 삭제됩니다. 템플릿은 유지됩니다.`
    );
    if (!confirmed) {
      return;
    }

    setIsSaving(true);
    try {
      const response = await fetch(`/api/assignments/${assignment.id}`, {
        method: "DELETE"
      });

      if (!response.ok) {
        throw new Error("delete assignment request failed");
      }

      if (selectedAssignmentId === assignment.id) {
        setSelectedAssignmentId("");
      }
      if (assignment.sessions.some((session) => session.id === selectedSessionId)) {
        setSelectedSessionId("");
      }
      await loadState();
      setNotice("과제가 삭제되었습니다. 템플릿은 보관함에 남아 있습니다.");
    } catch {
      setNotice("과제 삭제에 실패했습니다. 잠시 후 다시 시도해 주세요.");
    } finally {
      setIsSaving(false);
    }
  };

  const createClass = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!classForm.name.trim()) {
      setNotice("반 이름을 입력해 주세요.");
      return;
    }

    setIsSaving(true);
    try {
      const response = await fetch("/api/classes", {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify(classForm)
      });

      if (!response.ok) {
        throw new Error("class request failed");
      }

      setClassForm({ name: "" });
      await loadState();
      setNotice("새 반이 등록되었습니다.");
    } catch {
      setNotice("반 등록에 실패했습니다. 이미 같은 이름의 반이 있는지 확인해 주세요.");
    } finally {
      setIsSaving(false);
    }
  };

  const createStudent = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!studentForm.name.trim()) {
      setNotice("학생 이름을 입력해 주세요.");
      return;
    }

    setIsSaving(true);
    try {
      const response = await fetch("/api/students", {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify(studentForm)
      });

      if (!response.ok) {
        throw new Error("student request failed");
      }

      setStudentForm((current) => ({
        ...current,
        name: "",
        email: ""
      }));
      await loadState();
      setNotice("학생이 등록되었습니다. 자동 생성된 4자리 코드로 로그인할 수 있습니다.");
    } catch {
      setNotice("학생 등록에 실패했습니다. 이메일 중복이나 반 선택을 확인해 주세요.");
    } finally {
      setIsSaving(false);
    }
  };

  const reviewSubmission = async (submission: Submission, status: Submission["status"]) => {
    setIsSaving(true);
    try {
      const response = await fetch(`/api/submissions/${submission.id}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          status,
          feedback: feedbackDraft[submission.id]?.trim() || submission.feedback,
          score: scoreDraft[submission.id] ?? submission.score
        })
      });

      if (!response.ok) {
        throw new Error("review request failed");
      }

      const updatedSubmission = (await response.json()) as Submission;
      setSubmissions((current) =>
        current.map((item) => (item.id === updatedSubmission.id ? updatedSubmission : item))
      );
      setNotice(status === "resubmit" ? "재제출 요청을 보냈습니다." : "피드백을 저장했습니다.");
    } catch {
      setNotice("피드백 저장에 실패했습니다. 잠시 후 다시 시도해 주세요.");
    } finally {
      setIsSaving(false);
    }
  };

  const showExternalBrowserGate = Boolean(inAppBrowser) && !allowInAppContinue;
  const pageUrl = typeof window === "undefined" ? "" : getCurrentPageUrl();
  const externalBrowserHref = getExternalBrowserHref(pageUrl || getCurrentPageUrl(), inAppBrowser);
  const recordingSupported = mediaCapabilities?.canRecord !== false;
  const listeningSupported = mediaCapabilities?.canListen !== false;

  const openInExternalBrowser = () => {
    const href = getExternalBrowserHref(getCurrentPageUrl(), inAppBrowser);
    if (!href) {
      setNotice("외부 브라우저 주소를 만들지 못했습니다. 링크를 복사해 Chrome에서 열어 주세요.");
      return;
    }
    // intent:// and kakaotalk:// must use location assign, not the Next.js router.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- external app scheme
    window.location.href = href;
  };

  const copyHomeworkLink = async () => {
    const copied = await copyTextToClipboard(getCurrentPageUrl());
    setNotice(
      copied
        ? "링크를 복사했습니다. Chrome 또는 Safari 주소창에 붙여넣어 열어 주세요."
        : "링크 복사에 실패했습니다. 주소창의 주소를 길게 눌러 복사해 주세요."
    );
  };

  const continueInsideInAppBrowser = () => {
    window.sessionStorage.setItem("power-repeat-allow-inapp", "1");
    setAllowInAppContinue(true);
    setNotice(
      "앱 속 브라우저에서는 듣기/녹음이 자주 실패합니다. 문제가 있으면 Chrome 또는 Safari로 다시 열어 주세요."
    );
  };

  return (
    <main className="app-shell">
      <section className="hero">
        <div>
          <h1 className="brand-title">
            <span className="brand-ko">제이스칸</span>
            <span className="brand-en">POWER REPEAT</span>
          </h1>
          <p className="hero-copy">
            반복을 통해 최고의 실력을 만드는 리딩녹음 숙제 제출프로그램
          </p>
        </div>
        {isStudentFacing ? (
          <div className="student-hero-compact">
            <span>남은 숙제</span>
            <strong>{homeworkSummary.remaining}</strong>
          </div>
        ) : (
          <div className="hero-card">
            <span>전체 제출률</span>
            <strong>{completionRate}%</strong>
            <small>
              {submittedCount}/{assignedSubmissionSlots} 제출 완료
            </small>
          </div>
        )}
      </section>

      {isStudentPreview ? (
        <div className="student-preview-banner">
          <span>
            선생님 미리보기
            {selectedStudent ? ` · ${selectedStudent.name}` : ""} · 달력/본문/듣기는 확인 가능 ·{" "}
            <strong>녹음·제출 불가</strong>
          </span>
          <button className="primary-button" type="button" onClick={exitStudentPreview}>
            선생님 화면으로
          </button>
        </div>
      ) : null}

      {notice ? (
        <button className="notice" type="button" onClick={() => setNotice("")}>
          {notice}
        </button>
      ) : null}

      {showExternalBrowserGate ? (
        <section className="panel external-browser-gate" aria-live="polite">
          <p className="eyebrow">Phone</p>
          <h2>{getInAppBrowserLabel(inAppBrowser)} 안에서는 숙제를 할 수 없습니다</h2>
          <p>
            카카오톡·문자 같은 <strong>앱 속 브라우저</strong>에서는 발음 듣기와 녹음 제출이
            막히는 경우가 많습니다. 아래 버튼으로 <strong>Chrome</strong>(갤럭시) 또는{" "}
            <strong>Safari</strong>(아이폰)에서 다시 열어 주세요.
          </p>
          <ol className="external-browser-steps">
            <li>
              아래 <strong>외부 브라우저로 열기</strong>를 누릅니다.
            </li>
            <li>Chrome/Safari가 열리면 이름과 4자리 코드로 로그인합니다.</li>
            <li>듣기 → 녹음 → 제출 순서로 숙제를 완료합니다.</li>
          </ol>
          <div className="button-row">
            <a
              className="primary-button external-browser-link"
              href={externalBrowserHref || "#"}
              onClick={(event) => {
                event.preventDefault();
                openInExternalBrowser();
              }}
            >
              외부 브라우저로 열기
            </a>
            <button type="button" onClick={() => void copyHomeworkLink()}>
              링크 복사
            </button>
          </div>
          {isAppleMobileBrowser() ? (
            <p className="helper-note">
              아이폰: 오른쪽 아래 ··· 또는 공유 버튼 → <strong>Safari로 열기</strong>를 선택해도
              됩니다.
            </p>
          ) : (
            <p className="helper-note">
              갤럭시: 버튼이 안 되면 링크를 복사한 뒤 Chrome 앱 주소창에 붙여넣으세요.
            </p>
          )}
          <button className="ghost-button" type="button" onClick={continueInsideInAppBrowser}>
            그래도 이 화면에서 계속 시도
          </button>
        </section>
      ) : null}

      {isLoading ? <p className="empty">서버 학습 데이터를 불러오는 중입니다.</p> : null}

      {!showExternalBrowserGate && currentUser ? (
        <section className="session-bar">
          <div>
            <p className="eyebrow">
              {currentUser.role === "admin"
                ? "Super Admin"
                : currentUser.role === "teacher"
                  ? "Teacher"
                  : "Student"}{" "}
              session
            </p>
            <strong>{currentUser.name}</strong>
            <span>{currentUser.email}</span>
          </div>
          <button type="button" onClick={logout}>
            로그아웃
          </button>
        </section>
      ) : null}

      {!showExternalBrowserGate && !currentUser && !isLoading ? (
        <section className="panel auth-panel">
          <div>
            <p className="eyebrow">Login</p>
            <h2>로그인</h2>
            <p>
              학생은 이름과 4자리 코드로 간편하게 들어가고, 선생님은 아이디와 비밀번호로
              로그인합니다.
            </p>
            <p className="helper-note mobile-browser-tip">
              핸드폰에서는 카카오톡/문자 화면이 아니라 <strong>Chrome 또는 Safari</strong>로 열어
              주세요. 앱 속에서 열면 듣기·녹음이 안 될 수 있습니다.
            </p>
          </div>
          <div className="login-card-grid">
            <form className="stack login-card" onSubmit={studentQuickLogin}>
              <div>
                <p className="eyebrow">Student</p>
                <h3>학생 간편 로그인</h3>
              </div>
              <label>
                학생 이름
                <input
                  autoComplete="name"
                  value={studentLoginForm.studentName}
                  onChange={(event) =>
                    setStudentLoginForm((current) => ({ ...current, studentName: event.target.value }))
                  }
                  placeholder="예: 김민준"
                />
              </label>
              <label>
                4자리 코드
                <input
                  autoComplete="one-time-code"
                  inputMode="numeric"
                  maxLength={4}
                  value={studentLoginForm.loginCode}
                  onChange={(event) =>
                    setStudentLoginForm((current) => ({
                      ...current,
                      loginCode: event.target.value.replace(/\D/g, "").slice(0, 4)
                    }))
                  }
                  placeholder="예: 1234"
                />
              </label>
              <button className="primary-button" disabled={isSaving} type="submit">
                {isSaving ? "로그인 중..." : "학생 로그인"}
              </button>
              <small>학생 이름은 이 브라우저에 기억됩니다.</small>
            </form>
            <form className="stack login-card" onSubmit={login}>
              <div>
                <p className="eyebrow">Teacher</p>
                <h3>선생님 로그인</h3>
              </div>
              <label>
                아이디
                <input
                  autoComplete="username"
                  value={loginForm.email}
                  onChange={(event) =>
                    setLoginForm((current) => ({ ...current, email: event.target.value }))
                  }
                  placeholder="jacekhanteachers"
                />
              </label>
              <label>
                비밀번호
                <input
                  autoComplete="current-password"
                  type="password"
                  value={loginForm.password}
                  onChange={(event) =>
                    setLoginForm((current) => ({ ...current, password: event.target.value }))
                  }
                  placeholder="비밀번호"
                />
              </label>
              <button className="primary-button" disabled={isSaving} type="submit">
                {isSaving ? "로그인 중..." : "선생님 로그인"}
              </button>
              <small>
                선생님 아이디가 미리 채워져 있습니다. 바로 로그인하세요.
              </small>
            </form>
          </div>
        </section>
      ) : null}

      {!showExternalBrowserGate && currentUser && activeRole === "teacher" ? (
        <>
          <nav className="teacher-category-tabs" aria-label="선생님 관리 카테고리">
            <button
              className={teacherCategory === "content" ? "active" : ""}
              type="button"
              onClick={() => setTeacherCategory("content")}
            >
              컨텐츠 관리
            </button>
            <button
              className={teacherCategory === "roster" ? "active" : ""}
              type="button"
              onClick={() => setTeacherCategory("roster")}
            >
              반/학생 관리
            </button>
          </nav>
          <section className={`grid teacher-grid teacher-category-${teacherCategory}`}>
            <aside className="panel teacher-side-panel">
              <p className="eyebrow">{teacherCategory === "content" ? "Content" : "Roster"}</p>
              <h2>{teacherCategory === "content" ? "컨텐츠 관리" : "반/학생 관리"}</h2>
              <nav>
                {teacherCategory === "content" ? (
                  <>
                    <a href="#assignment-create">과제 배정하기</a>
                    <a href="#template-library">템플릿 불러오기</a>
                    <a
                      href="#assignment-status"
                      onClick={(event) => {
                        event.preventDefault();
                        openAssignmentStatus();
                      }}
                    >
                      숙제 배정 현황
                    </a>
                  </>
                ) : (
                  <>
                    <a
                      href="#assignment-status"
                      onClick={(event) => {
                        event.preventDefault();
                        openAssignmentStatus(statusClassFilter === "all" ? undefined : statusClassFilter);
                      }}
                    >
                      숙제 배정 현황
                    </a>
                    <a href="#class-achievements">반별 성취 현황</a>
                    <a href="#student-rankings">주간/월간 순위</a>
                    <a
                      href="#submission-review"
                      onClick={(event) => {
                        event.preventDefault();
                        openSubmissionReview();
                      }}
                    >
                      녹음 제출 검토
                    </a>
                    <a href="#roster-manage">반/학생 등록</a>
                    <a href="#roster-list">반별 학생 목록</a>
                  </>
                )}
              </nav>
            </aside>
          <article className="panel teacher-content-panel" id="assignment-create">
            <div className="panel-heading">
              <div>
                <p className="eyebrow">Teacher</p>
                <h2>리딩 과제 배정</h2>
              </div>
              <span className="badge">반→날짜→본문→확인</span>
            </div>
            <div className="assign-steps assign-steps-four" aria-label="과제 배정 단계">
              <button
                className={assignStep === 1 ? "active" : ""}
                type="button"
                onClick={() => goToAssignStep(1)}
              >
                <strong>1</strong>
                <span>반 선택</span>
              </button>
              <button
                className={assignStep === 2 ? "active" : ""}
                type="button"
                onClick={() => goToAssignStep(2)}
              >
                <strong>2</strong>
                <span>날짜 선택</span>
              </button>
              <button
                className={assignStep === 3 ? "active" : ""}
                type="button"
                onClick={() => goToAssignStep(3)}
              >
                <strong>3</strong>
                <span>본문 입력</span>
              </button>
              <button
                className={assignStep === 4 ? "active" : ""}
                type="button"
                onClick={() => goToAssignStep(4)}
              >
                <strong>4</strong>
                <span>확인·미리보기</span>
              </button>
            </div>
            <form className="stack" onSubmit={createAssignment}>
              {assignSuccessTitle ? (
                <div className="assign-success">
                  <div>
                    <strong>“{assignSuccessTitle}” 배정 완료</strong>
                    <p>같은 반에 다른 본문을 이어서 배정할 수 있습니다. 달력에는 본문별 색으로 표시됩니다.</p>
                  </div>
                  <div className="button-row">
                    <button className="primary-button" type="button" onClick={continueAssigning}>
                      이어서 다른 본문 배정
                    </button>
                    <button type="button" onClick={openStudentPreview}>
                      학생 화면으로 확인
                    </button>
                    <button type="button" onClick={() => openAssignmentStatus()}>
                      과제 배정 현황 보기
                    </button>
                  </div>
                </div>
              ) : null}
              {assignStep === 1 ? (
                <>
                  <p className="assign-step-copy">
                    먼저 반과 배정 대상을 고르세요. 날짜와 본문은 다음 단계에서 정합니다.
                  </p>
                  <label>
                    반
                    <select
                      value={form.className}
                      onChange={(event) => {
                        const nextClass = event.target.value;
                        setForm((current) => ({
                          ...current,
                          className: nextClass,
                          studentIds: nextClass === current.className ? current.studentIds : []
                        }));
                        if (nextClass) {
                          setStatusClassFilter(nextClass);
                        }
                      }}
                    >
                      {classes.map((classGroup) => (
                        <option key={classGroup.id} value={classGroup.name}>
                          {classGroup.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    배정 대상
                    <div className="mode-picker target-picker">
                      <button
                        className={form.targetType === "class" ? "active" : ""}
                        type="button"
                        onClick={() => changeAssignTargetType("class")}
                      >
                        <strong>반 전체</strong>
                        <span>{formClassStudents.length}명 모두에게 배정</span>
                      </button>
                      <button
                        className={form.targetType === "students" ? "active" : ""}
                        type="button"
                        onClick={() => changeAssignTargetType("students")}
                      >
                        <strong>개별 학생</strong>
                        <span>필요한 학생만 골라 배정</span>
                      </button>
                    </div>
                  </label>
                  {form.targetType === "students" ? (
                    <div className="student-target-panel">
                      <div className="student-target-heading">
                        <strong>개별 배정 학생 선택</strong>
                        <span>
                          {form.studentIds.length
                            ? `${form.studentIds.length}명 선택됨`
                            : "학생을 한 명 이상 선택하세요"}
                        </span>
                      </div>
                      {formClassStudents.length ? (
                        <div className="student-target-list">
                          {formClassStudents.map((student) => (
                            <button
                              aria-pressed={form.studentIds.includes(student.id)}
                              className={
                                form.studentIds.includes(student.id)
                                  ? "student-target-chip active"
                                  : "student-target-chip"
                              }
                              key={student.id}
                              type="button"
                              onClick={() => toggleTargetStudent(student.id)}
                            >
                              {student.name}
                            </button>
                          ))}
                        </div>
                      ) : (
                        <p className="empty compact-empty">이 반에 등록된 학생이 없습니다.</p>
                      )}
                      <p className="helper-note">
                        선택한 학생에게만 숙제가 보이고, 나머지 학생의 달력·제출 현황에는 나타나지
                        않습니다.
                      </p>
                    </div>
                  ) : null}
                  <div className="existing-homework-panel">
                    <div className="existing-homework-heading">
                      <strong>{form.className || "선택한 반"} 기 배정 숙제</strong>
                      <div className="button-row">
                        <span>{classAssignedHomework.length}개</span>
                        <button
                          className="ghost-button"
                          type="button"
                          onClick={() => openAssignmentStatus(form.className)}
                        >
                          전체 현황
                        </button>
                      </div>
                    </div>
                    {classAssignedHomework.length ? (
                      <div className="existing-homework-list">
                        {classAssignedHomework.map((assignment) => {
                          const firstSession = assignment.sessions[0];
                          const lastSession = assignment.sessions[assignment.sessions.length - 1];
                          const colorClass = getPassageColorClass(getAssignmentColorKey(assignment));
                          const previewStudents = assignment.studentIds?.length
                            ? students.filter(
                                (student) =>
                                  student.active && assignment.studentIds?.includes(student.id)
                              )
                            : [];
                          const previewLabel =
                            previewStudents.length === 1
                              ? `${previewStudents[0].name} 화면`
                              : previewStudents.length > 1
                                ? "학생 선택해 보기"
                                : "학생 화면으로";

                          return (
                            <div className="existing-homework-item" key={assignment.id}>
                              <span className={`passage-swatch ${colorClass}`} aria-hidden="true" />
                              <div className="existing-homework-main">
                                <strong>{assignment.passageTitle}</strong>
                                <small>
                                  {assignment.bookName} / Level {assignment.level} ·{" "}
                                  {ASSIGNMENT_MODE_LABEL[assignment.mode]} · {assignment.sessions.length}회차
                                  {assignment.studentIds?.length
                                    ? ` · 개인 배정 ${assignment.studentIds.length}명`
                                    : ""}
                                  {previewStudents.length === 1 ? ` · ${previewStudents[0].name}` : ""}
                                </small>
                                {firstSession && lastSession ? (
                                  <small>
                                    {assignment.sessions.length === 1
                                      ? formatSessionScheduleLabel(
                                          getSessionAssignedDate(firstSession),
                                          firstSession.dueDate
                                        )
                                      : `첫 배정 ${formatAssignedDateLabel(getSessionAssignedDate(firstSession))} · 최종 ~${formatAssignedDateLabel(lastSession.dueDate)}까지`}
                                  </small>
                                ) : null}
                              </div>
                              <div className="existing-homework-actions">
                                <button
                                  className="ghost-button homework-preview-button"
                                  type="button"
                                  onClick={() => openAssignedHomeworkPreview(assignment)}
                                >
                                  {previewLabel}
                                </button>
                                <button
                                  className="assignment-delete-button"
                                  disabled={isSaving}
                                  type="button"
                                  onClick={() => deleteAssignmentForClass(assignment)}
                                >
                                  삭제
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="empty compact-empty">이 반에 아직 배정된 숙제가 없습니다.</p>
                    )}
                  </div>
                  <div className="button-row">
                    <button className="primary-button" type="button" onClick={() => goToAssignStep(2)}>
                      다음: 날짜 선택
                    </button>
                  </div>
                </>
              ) : null}

              {assignStep === 2 ? (
                <>
                  <p className="assign-step-copy">
                    배정 방식과 날짜를 고르세요. 학생은 그날 하는 것이 원칙이고, 그달 말일까지
                    제출할 수 있습니다.
                  </p>
                  <div className="assign-summary">
                    <strong>{form.className || "반 미선택"}</strong>
                    <span>
                      {form.targetType === "students"
                        ? `개별 ${form.studentIds.length}명`
                        : `반 전체 ${formClassStudents.length}명`}
                    </span>
                  </div>
                  <label>
                    배정 방식
                    <div className="mode-picker">
                      {assignmentModeOptions.map((option) => (
                        <button
                          className={form.mode === option.value ? "active" : ""}
                          key={option.value}
                          type="button"
                          onClick={() => selectAssignmentMode(option.value)}
                        >
                          <strong>{option.label}</strong>
                          <span>{option.helper}</span>
                        </button>
                      ))}
                    </div>
                  </label>
                  <div className="assign-mode-summary">
                    <strong>{ASSIGNMENT_MODE_LABEL[form.mode]}</strong>
                    <span>
                      {form.mode === "single"
                        ? "하루만 선택하면 전체 본문 1회차로 배정됩니다."
                        : form.mode === "split"
                          ? "선택한 요일 수만큼 회차가 생깁니다. 긴 본문일 때 권장합니다."
                          : "선택한 각 요일에 전체 본문을 반복 제출합니다."}
                    </span>
                  </div>
                  <div className="homework-calendar assign-calendar">
                    <p className="calendar-guidance">
                      달력에서 배정할 요일을 클릭하세요. 이미 배정된 본문은 색 점으로 보입니다.
                    </p>
                    <div className="calendar-header">
                      <button type="button" onClick={() => moveTeacherCalendarMonth(-1)}>
                        이전
                      </button>
                      <strong>{teacherCalendarTitle}</strong>
                      <button type="button" onClick={() => moveTeacherCalendarMonth(1)}>
                        다음
                      </button>
                    </div>
                    <div className="calendar-grid">
                      {calendarWeekdayLabels.map((label) => (
                        <span className="calendar-weekday" key={label}>
                          {label}
                        </span>
                      ))}
                      {teacherCalendarDays.map((day) => (
                        <button
                          aria-pressed={day.isAssigned}
                          className={[
                            "calendar-day",
                            day.isAssigned ? `assigned ${draftColorClass}` : "",
                            day.existingCount ? "has-existing" : "",
                            todayDateString === day.dateString ? "today" : "",
                            day.isCurrentMonth ? "" : "muted"
                          ]
                            .filter(Boolean)
                            .join(" ")}
                          key={day.dateString}
                          type="button"
                          onClick={() => selectTeacherCalendarDate(day.dateString)}
                        >
                          <span>{day.date.getDate()}</span>
                          {day.colorIndexes.length ? (
                            <span className="color-dots" aria-hidden="true">
                              {day.colorIndexes.map((colorIndex) => (
                                <i className={`color-dot passage-color-${colorIndex}`} key={colorIndex} />
                              ))}
                            </span>
                          ) : day.isAssigned ? (
                            <small>선택</small>
                          ) : null}
                        </button>
                      ))}
                    </div>
                    {classPassageLegend.length ? (
                      <div className="passage-legend">
                        {classPassageLegend.map((item) => (
                          <span className="passage-legend-item" key={`${item.colorClass}-${item.title}`}>
                            <i className={`color-dot ${item.colorClass}`} />
                            {item.title}
                          </span>
                        ))}
                      </div>
                    ) : (
                      <p className="calendar-guidance">이 반에 아직 배정된 본문이 없습니다.</p>
                    )}
                  </div>
                  <div className="session-editor assigned-session-list">
                    {form.sessionDrafts.length ? (
                      form.sessionDrafts.map((draft, index) => {
                        const assignedDate = getDraftAssignedDate(draft);

                        return (
                          <div className="session-editor-row" key={`${form.mode}-${assignedDate}-${index}`}>
                            <strong>{index + 1}회차</strong>
                            <span>{formatSessionScheduleLabel(assignedDate, draft.dueDate)}</span>
                            {form.mode === "split" ? (
                              <>
                                <label>
                                  시작 구간
                                  <input
                                    max={Math.max(formPrepSegments.length, 1)}
                                    min={1}
                                    type="number"
                                    value={draft.segmentStart + 1}
                                    onChange={(event) =>
                                      updateSessionDraft(index, {
                                        segmentStart: Number(event.target.value) - 1
                                      })
                                    }
                                  />
                                </label>
                                <label>
                                  끝 구간
                                  <input
                                    max={Math.max(formPrepSegments.length, 1)}
                                    min={1}
                                    type="number"
                                    value={draft.segmentEnd + 1}
                                    onChange={(event) =>
                                      updateSessionDraft(index, {
                                        segmentEnd: Number(event.target.value) - 1
                                      })
                                    }
                                  />
                                </label>
                              </>
                            ) : (
                              <span>전체 본문</span>
                            )}
                          </div>
                        );
                      })
                    ) : (
                      <p className="empty">아직 선택한 배정일이 없습니다. 달력에서 요일을 클릭하세요.</p>
                    )}
                  </div>
                  <div className="button-row">
                    <button type="button" onClick={() => goToAssignStep(1)}>
                      이전
                    </button>
                    <button className="primary-button" type="button" onClick={() => goToAssignStep(3)}>
                      다음: 본문 입력
                    </button>
                  </div>
                </>
              ) : null}

              {assignStep === 3 ? (
                <div className="assign-passage-step" id="assign-passage-step">
                  <p className="assign-step-copy">
                    책·레벨·본문을 입력하거나 템플릿을 불러오세요. 필요 없는 문장은 여기서 지운 뒤
                    배정하세요.
                  </p>
                  <div className="assign-summary">
                    <strong>{form.className || "반 미선택"}</strong>
                    <span>
                      {form.sessionDrafts.length
                        ? `${ASSIGNMENT_MODE_LABEL[form.mode]} · ${form.sessionDrafts.length}회차 · ${formatSessionScheduleLabel(
                            getDraftAssignedDate(form.sessionDrafts[0]),
                            form.sessionDrafts[form.sessionDrafts.length - 1].dueDate
                          )}`
                        : "배정일 미선택"}
                    </span>
                  </div>
                  <label>
                    책이름
                    <input
                      value={form.bookName}
                      onChange={(event) => setForm((current) => ({ ...current, bookName: event.target.value }))}
                      placeholder="예: Reading Explorer"
                    />
                  </label>
                  <label>
                    Level
                    <div className="level-picker">
                      {[1, 2, 3, 4, 5, 6].map((level) => (
                        <button
                          className={form.level === level ? "active" : ""}
                          key={level}
                          type="button"
                          onClick={() => setForm((current) => ({ ...current, level }))}
                        >
                          Level {level}
                        </button>
                      ))}
                    </div>
                  </label>
                  <label>
                    본문제목
                    <input
                      value={form.passageTitle}
                      onChange={(event) =>
                        setForm((current) => ({ ...current, passageTitle: event.target.value }))
                      }
                      placeholder="예: The Great White"
                    />
                  </label>
                  <label>
                    제출 안내
                    <textarea
                      value={form.instructions}
                      onChange={(event) =>
                        setForm((current) => ({ ...current, instructions: event.target.value }))
                      }
                      rows={3}
                    />
                  </label>
                  <div className="assign-template-inline">
                    <div className="assign-passage-panel-heading">
                      <h3>템플릿에서 불러오기</h3>
                      <span>선택하면 본문 편집칸으로 이동합니다.</span>
                    </div>
                    <div className="template-list compact-template-list">
                      {filteredTemplates.length ? (
                        filteredTemplates.slice(0, 8).map((template) => (
                          <button
                            className="template-card"
                            key={template.id}
                            type="button"
                            onClick={() => loadTemplateIntoForm(template)}
                          >
                            <strong>{template.passageTitle}</strong>
                            <span>
                              {template.bookName} / Level {template.level}
                            </span>
                            <small>
                              {template.passage.trim()
                                ? `${template.passage.trim().slice(0, 80)}${
                                    template.passage.trim().length > 80 ? "…" : ""
                                  }`
                                : "본문 없음"}
                            </small>
                          </button>
                        ))
                      ) : (
                        <p className="empty compact-empty">
                          저장된 템플릿이 없습니다. 아래에서 본문을 직접 적어 주세요.
                        </p>
                      )}
                    </div>
                  </div>
                  <div className="assign-passage-panel">
                    <div className="assign-passage-panel-heading">
                      <h3>본문 편집</h3>
                      <span>
                        {form.passage.trim()
                          ? isLongHomeworkPassage(form.passage)
                            ? `긴 본문 · 예상 읽기 ${formatReadingMinutesLabel(estimateReadingDurationSec(form.passage))} · 듣기 구간 ${formPrepSegments.length}개`
                            : `아래에서 문장을 삭제·수정할 수 있습니다 · 듣기 구간 ${formPrepSegments.length}개`
                          : "본문이 비어 있습니다. 직접 입력해 주세요."}
                      </span>
                    </div>
                    <textarea
                      id="assign-passage-editor"
                      className="assign-passage-editor"
                      value={form.passage}
                      onChange={(event) =>
                        updateAssignmentForm({ passage: event.target.value }, { resetRanges: true })
                      }
                      placeholder="학생들이 녹음해야 할 영어 본문을 입력하세요."
                      rows={16}
                    />
                  </div>
                  <div className="button-row">
                    <button type="button" onClick={() => goToAssignStep(2)}>
                      이전
                    </button>
                    <button className="primary-button" type="button" onClick={() => goToAssignStep(4)}>
                      다음: 확인·미리보기
                    </button>
                  </div>
                </div>
              ) : null}

              {assignStep === 4 ? (
                <>
                  <p className="assign-step-copy">
                    아래 내용으로 반에 과제를 배정합니다. 학생 화면으로 미리 확인할 수 있습니다.
                  </p>
                  <div className="assign-confirm">
                    <div>
                      <span>본문</span>
                      <strong>
                        {form.bookName} / Level {form.level} / {form.passageTitle}
                      </strong>
                    </div>
                    <div>
                      <span>반</span>
                      <strong>{form.className}</strong>
                    </div>
                    <div>
                      <span>배정 대상</span>
                      <strong>
                        {form.targetType === "students"
                          ? `개별 학생 ${form.studentIds.length}명 (${formTargetStudentNames.join(", ")})`
                          : `반 전체 ${formClassStudents.length}명`}
                      </strong>
                    </div>
                    <div>
                      <span>최종 제출 기한</span>
                      <strong>
                        {form.sessionDrafts[form.sessionDrafts.length - 1]
                          ? formatAssignedDateLabel(
                              form.sessionDrafts[form.sessionDrafts.length - 1].dueDate
                            )
                          : "배정일 미선택"}
                      </strong>
                    </div>
                    <div>
                      <span>배정 방식</span>
                      <strong>{ASSIGNMENT_MODE_LABEL[form.mode]}</strong>
                    </div>
                    <div>
                      <span>세션</span>
                      <div className="session-editor">
                        {form.sessionDrafts.map((draft, index) => (
                          <div className="session-editor-row" key={`confirm-${index}`}>
                            <strong>{index + 1}회차</strong>
                            <span>{formatSessionScheduleLabel(getDraftAssignedDate(draft), draft.dueDate)}</span>
                            <span>{getDraftSummary(form.mode, draft)}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                    <div>
                      <span>본문 미리보기</span>
                      <textarea
                        className="assign-passage-editor assign-passage-editor--confirm"
                        value={form.passage}
                        onChange={(event) =>
                          updateAssignmentForm({ passage: event.target.value }, { resetRanges: true })
                        }
                        rows={8}
                      />
                    </div>
                  </div>
                  <div className="button-row">
                    <button type="button" onClick={() => goToAssignStep(3)}>
                      이전
                    </button>
                    <button type="button" onClick={openStudentPreview}>
                      학생 화면으로 확인
                    </button>
                    <button className="primary-button" disabled={isSaving} type="submit">
                      {isSaving ? "배정 중..." : "이 내용으로 배정하기"}
                    </button>
                  </div>
                </>
              ) : null}

            </form>
          </article>

          <article className="panel teacher-content-panel" id="template-library">
            <div className="panel-heading">
              <div>
                <p className="eyebrow">Templates</p>
                <h2>본문 템플릿 보관함</h2>
              </div>
              <span className="badge">
                {filteredTemplates.length}/{templates.length}개
              </span>
            </div>
            <div className="template-filters">
              <label>
                검색
                <input
                  value={templateSearch}
                  onChange={(event) => setTemplateSearch(event.target.value)}
                  placeholder="책이름 또는 본문제목 검색"
                />
              </label>
              <label>
                책이름
                <select
                  value={templateBookFilter}
                  onChange={(event) => setTemplateBookFilter(event.target.value)}
                >
                  <option value="all">전체 교재</option>
                  {templateBookNames.map((bookName) => (
                    <option key={bookName} value={bookName}>
                      {bookName}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Level
                <select
                  value={templateLevelFilter}
                  onChange={(event) =>
                    setTemplateLevelFilter(event.target.value === "all" ? "all" : Number(event.target.value))
                  }
                >
                  <option value="all">전체 Level</option>
                  {[1, 2, 3, 4, 5, 6].map((level) => (
                    <option key={level} value={level}>
                      Level {level}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="template-list">
              {filteredTemplates.length ? (
                filteredTemplates.map((template) => (
                  <button
                    className="template-card"
                    key={template.id}
                    type="button"
                    onClick={() => loadTemplateIntoForm(template)}
                  >
                    <strong>{template.passageTitle}</strong>
                    <span>
                      {template.bookName} / Level {template.level}
                    </span>
                    <small>
                      {template.passage.trim()
                        ? `${template.passage.trim().slice(0, 90)}${
                            template.passage.trim().length > 90 ? "…" : ""
                          }`
                        : "본문 없음 · 불러와서 직접 입력"}
                    </small>
                  </button>
                ))
              ) : (
                <p className="empty">
                  {templates.length
                    ? "검색 조건에 맞는 템플릿이 없습니다."
                    : "아직 저장된 본문 템플릿이 없습니다. 과제를 만들면 자동 저장됩니다."}
                </p>
              )}
            </div>
          </article>

          <article className="panel wide teacher-roster-panel teacher-roster-achievements" id="class-achievements">
            <div className="panel-heading">
              <div>
                <p className="eyebrow">Achievement</p>
                <h2>반별 성취 현황</h2>
              </div>
              <span className="badge">{selectedAchievementClassName || "반 선택"}</span>
            </div>
            <div className="achievement-layout">
              <div className="class-list-panel">
                <strong>반 목록</strong>
                <div className="class-list">
                  {classes.map((classGroup) => {
                    const classStudents = students.filter((student) => student.className === classGroup.name);
                    const classAssignments = assignments.filter(
                      (assignment) => assignment.className === classGroup.name
                    );
                    const classSubmissions = submissions.filter((submission) =>
                      classAssignments.some((assignment) => assignment.id === submission.assignmentId)
                    );

                    return (
                      <button
                        className={selectedAchievementClassName === classGroup.name ? "active" : ""}
                        key={classGroup.id}
                        type="button"
                        onClick={() => {
                          setSelectedAchievementClassName(classGroup.name);
                          setStatusClassFilter(classGroup.name);
                        }}
                      >
                        <span>{classGroup.name}</span>
                        <small>
                          {classStudents.length}명 · 숙제 {classAssignments.length}개 · 제출{" "}
                          {classSubmissions.length}건
                        </small>
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="achievement-table-wrap">
                <div className="achievement-summary">
                  <strong>{selectedAchievementClassName || "반을 선택하세요"}</strong>
                  <span>{selectedClassAchievements.length}명</span>
                  {selectedAchievementClassName ? (
                    <button
                      className="ghost-button"
                      type="button"
                      onClick={() => openAssignmentStatus(selectedAchievementClassName)}
                    >
                      이 반 숙제 현황
                    </button>
                  ) : null}
                </div>
                {selectedClassAchievements.length ? (
                  <div className="achievement-table">
                    <div className="achievement-row heading">
                      <span>순위</span>
                      <span>학생</span>
                      <span>제출률</span>
                      <span>A+</span>
                      <span>A</span>
                      <span>B</span>
                      <span>F</span>
                      <span>점수</span>
                    </div>
                    {selectedClassAchievements.map((stats, index) => (
                      <div className="achievement-row" key={stats.student.id}>
                        <span>{index + 1}</span>
                        <strong>{stats.student.name}</strong>
                        <span>{stats.completionRate}%</span>
                        <span>{stats.aplus}</span>
                        <span>{stats.a}</span>
                        <span>{stats.b}</span>
                        <span>{stats.f}</span>
                        <strong>{stats.score}</strong>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="empty">이 반에는 아직 학생이나 과제가 없습니다.</p>
                )}
              </div>
            </div>
          </article>

          <article className="panel wide teacher-roster-panel teacher-roster-rankings" id="student-rankings">
            <div className="panel-heading">
              <div>
                <p className="eyebrow">Rankings</p>
                <h2>주간 전체 순위 / 월간 MVP</h2>
              </div>
            </div>
            <div className="ranking-grid">
              <div className="ranking-card">
                <strong>이번 주 전체 학생 순위</strong>
                {weeklyRankings.length ? (
                  weeklyRankings.map((stats, index) => (
                    <div className="ranking-row" key={stats.student.id}>
                      <span>{index + 1}</span>
                      <strong>{stats.student.name}</strong>
                      <small>{stats.student.className}</small>
                      <b>{stats.score}점</b>
                    </div>
                  ))
                ) : (
                  <p className="empty">이번 주 집계할 제출 기록이 아직 없습니다.</p>
                )}
              </div>
              <div className="ranking-card">
                <strong>이번 달 전체 순위</strong>
                {monthlyRankings.length ? (
                  monthlyRankings.map((stats, index) => (
                    <div className="ranking-row" key={stats.student.id}>
                      <span>{index + 1}</span>
                      <strong>{stats.student.name}</strong>
                      <small>{stats.student.className}</small>
                      <b>{stats.score}점</b>
                    </div>
                  ))
                ) : (
                  <p className="empty">이번 달 집계할 제출 기록이 아직 없습니다.</p>
                )}
              </div>
              <div className="ranking-card mvp-card">
                <strong>한 달 전체 MVP</strong>
                {monthlyMvp ? (
                  <>
                    <h3>{monthlyMvp.student.name}</h3>
                    <p>{monthlyMvp.student.className}</p>
                    <span>{monthlyMvp.score}점</span>
                    <small>
                      A+ {monthlyMvp.aplus}회 · 제출률 {monthlyMvp.completionRate}%
                    </small>
                  </>
                ) : (
                  <p className="empty">이번 달 MVP 후보가 아직 없습니다.</p>
                )}
              </div>
            </div>
            <p className="helper-note">
              기본 점수 기준: A+ 5점, A 4점, B 2점, F 0점입니다. 추후 운영 기준에 따라 성실상,
              성장상, 연속 제출 보너스도 추가할 수 있습니다.
            </p>
          </article>

          <article className="panel wide teacher-roster-panel teacher-roster-manage" id="roster-manage">
            <div className="panel-heading">
              <div>
                <p className="eyebrow">Roster</p>
                <h2>반/학생 관리</h2>
              </div>
              <span className="badge">
                {classes.length}개 반 · {students.length}명
              </span>
            </div>
            <div className="roster-grid">
              <form className="stack roster-form" onSubmit={createClass}>
                <h3>반 등록</h3>
                <label>
                  반 이름
                  <input
                    value={classForm.name}
                    onChange={(event) => setClassForm({ name: event.target.value })}
                    placeholder="예: 월수금 4시 Reading A"
                  />
                </label>
                <button disabled={isSaving} type="submit">
                  반 추가
                </button>
              </form>
              <form className="stack roster-form" onSubmit={createStudent}>
                <h3>학생 등록</h3>
                <div className="two-columns">
                  <label>
                    학생 이름
                    <input
                      value={studentForm.name}
                      onChange={(event) =>
                        setStudentForm((current) => ({ ...current, name: event.target.value }))
                      }
                      placeholder="예: 홍길동"
                    />
                  </label>
                  <label>
                    반
                    <select
                      value={studentForm.className}
                      onChange={(event) =>
                        setStudentForm((current) => ({ ...current, className: event.target.value }))
                      }
                    >
                      {classes.map((classGroup) => (
                        <option key={classGroup.id} value={classGroup.name}>
                          {classGroup.name}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <label>
                  이메일 또는 메모, 선택
                  <input
                    value={studentForm.email}
                    onChange={(event) =>
                      setStudentForm((current) => ({ ...current, email: event.target.value }))
                    }
                    placeholder="선택사항: 학생/학부모 이메일"
                  />
                </label>
                <p className="helper-note">
                  학생을 추가하면 4자리 로그인 코드가 자동 생성됩니다. 학생은 이름과 코드로 로그인합니다.
                </p>
                <button disabled={isSaving} type="submit">
                  학생 추가 및 코드 생성
                </button>
              </form>
            </div>
            <div className="roster-list" id="roster-list">
              {classes.map((classGroup) => {
                const classStudents = students.filter((student) => student.className === classGroup.name);
                const classHomeworkCount = assignments.filter(
                  (assignment) => assignment.className === classGroup.name
                ).length;

                return (
                  <div className="roster-class" key={classGroup.id}>
                    <div className="roster-class-heading">
                      <div>
                        <strong>{classGroup.name}</strong>
                        <span>
                          {classStudents.length}명 · 숙제 {classHomeworkCount}개
                        </span>
                      </div>
                      <button
                        className="ghost-button"
                        type="button"
                        onClick={() => openAssignmentStatus(classGroup.name)}
                      >
                        숙제 현황 보기
                      </button>
                    </div>
                    <div>
                      {classStudents.length ? (
                        classStudents.map((student) => (
                          <small className="student-login-row" key={student.id}>
                            <span>{student.name}</span>
                            <strong>코드 {student.loginCode}</strong>
                            {student.email ? <span>{student.email}</span> : null}
                          </small>
                        ))
                      ) : (
                        <small>아직 등록된 학생이 없습니다.</small>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </article>

          <article
            className="panel wide teacher-roster-panel teacher-roster-status teacher-shared-panel"
            id="assignment-status"
          >
            <div className="panel-heading">
              <div>
                <p className="eyebrow">Homework</p>
                <h2>숙제 배정 현황</h2>
                <p className="helper-note">
                  {statusClassFilter === "all"
                    ? "반을 고르면 그 반의 숙제 배정 목록과 녹음 제출 검토가 나타납니다."
                    : `${statusClassFilter} 반의 숙제 배정·제출 검토입니다.`}
                </p>
              </div>
              {statusClassFilter === "all" ? (
                <span className="badge">{classes.length}개 반</span>
              ) : (
                <button
                  className="ghost-button"
                  type="button"
                  onClick={() => setStatusClassFilter("all")}
                >
                  ← 반 목록
                </button>
              )}
            </div>

            {statusClassFilter === "all" ? (
              <div className="status-class-block-grid">
                {statusBoardClassSummaries.length ? (
                  statusBoardClassSummaries.map((summary) => (
                    <button
                      className="status-class-block"
                      key={summary.id}
                      type="button"
                      onClick={() => openStatusClassDetail(summary.name)}
                    >
                      <strong>{summary.name}</strong>
                      <span>
                        학생 {summary.studentCount}명 · 숙제 {summary.assignmentCount}개
                      </span>
                      <div className="status-class-block-metrics">
                        <span className="tone-chip tone-todo">미제출 {summary.pendingSlots}</span>
                        <span className="tone-chip tone-done">
                          제출 {summary.submittedSlots}
                          {summary.totalSlots ? `/${summary.totalSlots}` : ""}
                        </span>
                        {summary.reviewWaitingSlots ? (
                          <span className="tone-chip tone-review">
                            검토 대기 {summary.reviewWaitingSlots}
                          </span>
                        ) : null}
                        {summary.resubmitSlots ? (
                          <span className="tone-chip tone-resubmit">재제출 {summary.resubmitSlots}</span>
                        ) : null}
                      </div>
                    </button>
                  ))
                ) : (
                  <p className="empty">등록된 반이 없습니다. 먼저 반을 만들어 주세요.</p>
                )}
              </div>
            ) : (
              <div className="status-class-detail">
                <div className="status-detail-section">
                  <div className="status-detail-heading">
                    <strong>숙제 제출 현황</strong>
                    <span>{statusBoardAssignments.length}개</span>
                  </div>
                  <div className="assignment-list status-assignment-list">
                    {statusBoardAssignments.length ? (
                      statusBoardAssignments.map((assignment) => {
                        const assignedStudents = students.filter((student) =>
                          isStudentAssignmentTarget(assignment, student)
                        );
                        const firstSession = assignment.sessions[0];
                        const lastSession = assignment.sessions[assignment.sessions.length - 1];
                        const relatedSubmissions = submissions.filter(
                          (submission) => submission.assignmentId === assignment.id
                        );
                        const submittedCount = relatedSubmissions.filter(
                          (submission) => submission.status !== "resubmit"
                        ).length;
                        const totalSlots = assignedStudents.length * assignment.sessions.length;

                        return (
                          <div className="assignment-card status-assignment-card" key={assignment.id}>
                            <div>
                              <h3>
                                <span
                                  className={`passage-swatch ${getPassageColorClass(getAssignmentColorKey(assignment))}`}
                                  aria-hidden="true"
                                />
                                {assignment.passageTitle}
                              </h3>
                              <p>
                                {assignment.bookName} / Level {assignment.level} ·{" "}
                                {ASSIGNMENT_MODE_LABEL[assignment.mode]} · {assignment.sessions.length}회차
                                {assignment.studentIds?.length
                                  ? ` · 개인 배정 ${assignedStudents.length}명`
                                  : " · 반 전체"}
                              </p>
                              {firstSession && lastSession ? (
                                <p>
                                  {assignment.sessions.length === 1
                                    ? formatSessionScheduleLabel(
                                        getSessionAssignedDate(firstSession),
                                        firstSession.dueDate
                                      )
                                    : `첫 배정 ${formatAssignedDateLabel(getSessionAssignedDate(firstSession))} · 최종 ~${formatAssignedDateLabel(lastSession.dueDate)}까지`}
                                </p>
                              ) : null}
                            </div>
                            <div className="metrics">
                              <span>제출</span>
                              <strong>
                                {submittedCount}/{totalSlots}
                              </strong>
                            </div>
                            <button
                              className="assignment-delete-button"
                              disabled={isSaving}
                              type="button"
                              onClick={() => deleteAssignmentForClass(assignment)}
                            >
                              삭제
                            </button>
                          </div>
                        );
                      })
                    ) : (
                      <p className="empty">{statusClassFilter}에 배정된 과제가 없습니다.</p>
                    )}
                  </div>
                </div>

                <div className="status-detail-section">
                  <div className="status-detail-heading">
                    <strong>학생별 성취·제출</strong>
                    <span>
                      {
                        students.filter(
                          (student) => student.active && student.className === statusClassFilter
                        ).length
                      }
                      명
                    </span>
                  </div>
                  <div className="status-student-board">
                    {students
                      .filter(
                        (student) => student.active && student.className === statusClassFilter
                      )
                      .map((student) => {
                        const studentAssignments = statusBoardAssignments.filter((assignment) =>
                          isStudentAssignmentTarget(assignment, student)
                        );
                        const sessionRows = studentAssignments.flatMap((assignment) =>
                          assignment.sessions.map((session) => {
                            const submission = submissions.find(
                              (item) =>
                                item.sessionId === session.id && item.studentId === student.id
                            );
                            return {
                              assignment,
                              session,
                              submission,
                              status: getHomeworkStatus(submission)
                            };
                          })
                        );
                        const total = sessionRows.length;
                        const done = sessionRows.filter(
                          (row) => row.status === "submitted" || row.status === "reviewed"
                        ).length;
                        const resubmit = sessionRows.filter((row) => row.status === "resubmit").length;
                        const pending = Math.max(total - done - resubmit, 0);
                        const latestSubmission = sessionRows
                          .map((row) => row.submission)
                          .filter((submission): submission is Submission => Boolean(submission))
                          .sort((left, right) => right.submittedAt.localeCompare(left.submittedAt))[0];
                        const grade: Submission["grade"] | "F" | "-" = latestSubmission
                          ? latestSubmission.grade
                          : total
                            ? "F"
                            : "-";

                        return (
                          <div className="status-student-card" key={student.id}>
                            <div className="status-student-card-top">
                              <button
                                className="status-student-name"
                                type="button"
                                onClick={() =>
                                  openStudentPreviewFor(student.id, {
                                    openRecord: false,
                                    returnCategory: "roster",
                                    returnAnchor: "assignment-status"
                                  })
                                }
                              >
                                {student.name}
                              </button>
                              {grade === "-" ? (
                                <span className="status-chip status-todo">숙제 없음</span>
                              ) : (
                                <strong className={getGradeClassName(grade)}>{grade}</strong>
                              )}
                            </div>
                            <div className="status-student-card-metrics">
                              <span>완료 {done}/{total || 0}</span>
                              <span>미제출 {pending}</span>
                              {resubmit ? <span>재제출 {resubmit}</span> : null}
                            </div>
                            {sessionRows.length ? (
                              <div className="status-student-sessions">
                                {sessionRows.map((row) => (
                                  <button
                                    className={`status-session-chip status-${row.status}`}
                                    key={`${row.assignment.id}-${row.session.id}`}
                                    type="button"
                                    onClick={() =>
                                      openStudentPreviewFor(student.id, {
                                        assignmentId: row.assignment.id,
                                        openRecord: true,
                                        returnCategory: "roster",
                                        returnAnchor: "assignment-status"
                                      })
                                    }
                                  >
                                    {row.assignment.passageTitle}
                                    {row.assignment.sessions.length > 1
                                      ? ` ${row.session.index}회`
                                      : ""}
                                    {" · "}
                                    {row.submission?.grade ?? homeworkStatusLabel[row.status]}
                                  </button>
                                ))}
                              </div>
                            ) : (
                              <p className="helper-note">이 학생에게 배정된 숙제가 없습니다.</p>
                            )}
                          </div>
                        );
                      })}
                    {!students.some(
                      (student) => student.active && student.className === statusClassFilter
                    ) ? (
                      <p className="empty">이 반에 등록된 학생이 없습니다.</p>
                    ) : null}
                  </div>
                </div>

                <div className="status-detail-section" id="submission-review">
                  <div className="status-detail-heading">
                    <strong>녹음 제출 검토</strong>
                    <span>{statusBoardSubmissions.length}건</span>
                  </div>
                  <p className="helper-note">
                    이 반에서 제출된 녹음만 보여 줍니다. 검토 대기 항목이 위에 먼저 나옵니다.
                  </p>
                  <div className="review-list">
                    {statusBoardSubmissions.length ? (
                      statusBoardSubmissions.map((submission) => {
                        const assignment = assignments.find(
                          (item) => item.id === submission.assignmentId
                        );
                        const session = assignment?.sessions.find(
                          (item) => item.id === submission.sessionId
                        );
                        return (
                          <div className="review-card" key={submission.id}>
                            <div className="review-meta">
                              <div>
                                <h3>{submission.studentName}</h3>
                                <p>
                                  {assignment
                                    ? `${assignment.bookName} / Level ${assignment.level} / ${assignment.passageTitle}${
                                        session ? ` / ${session.index}회차` : ""
                                      }`
                                    : "삭제된 과제"}
                                </p>
                              </div>
                              <span className={`status ${submission.status}`}>
                                {homeworkStatusLabel[submission.status]}
                              </span>
                              <strong className={getGradeClassName(submission.grade)}>
                                {submission.grade}
                              </strong>
                            </div>
                            {(submission.segmentRecordings?.length ?? 0) > 0 ? (
                              <div className="segment-audio-list">
                                {submission.segmentRecordings?.map((segment) => (
                                  <div className="segment-audio-item" key={segment.segmentId}>
                                    <span>
                                      {segment.segmentIndex + 1}번 구간 ·{" "}
                                      {formatDuration(segment.durationSec)}
                                    </span>
                                    <audio
                                      controls
                                      playsInline
                                      preload="metadata"
                                      src={segment.audioUrl}
                                    />
                                  </div>
                                ))}
                              </div>
                            ) : (
                              <audio controls src={submission.audioUrl} />
                            )}
                            <div className="submission-details">
                              <span>제출 {formatDateTime(submission.submittedAt)}</span>
                              <span>길이 {formatDuration(submission.durationSec)}</span>
                              <span>
                                구간 제출 {submission.segmentRecordings?.length ??
                                  submission.completedPrepSegments ??
                                  0}
                                /
                                {submission.totalPrepSegments ?? 0}
                              </span>
                            </div>
                            <div className="two-columns">
                              <label>
                                점수
                                <input
                                  type="number"
                                  min={0}
                                  max={100}
                                  value={scoreDraft[submission.id] ?? submission.score ?? ""}
                                  onChange={(event) =>
                                    setScoreDraft((current) => ({
                                      ...current,
                                      [submission.id]: Number(event.target.value)
                                    }))
                                  }
                                  placeholder="100"
                                />
                              </label>
                              <label>
                                피드백
                                <input
                                  value={feedbackDraft[submission.id] ?? submission.feedback ?? ""}
                                  onChange={(event) =>
                                    setFeedbackDraft((current) => ({
                                      ...current,
                                      [submission.id]: event.target.value
                                    }))
                                  }
                                  placeholder="발음, 속도, 억양 피드백"
                                />
                              </label>
                            </div>
                            <div className="button-row">
                              <button
                                disabled={isSaving}
                                type="button"
                                onClick={() => reviewSubmission(submission, "reviewed")}
                              >
                                피드백 저장
                              </button>
                              <button
                                className="secondary-danger"
                                disabled={isSaving}
                                type="button"
                                onClick={() => reviewSubmission(submission, "resubmit")}
                              >
                                재제출 요청
                              </button>
                            </div>
                          </div>
                        );
                      })
                    ) : (
                      <p className="empty">이 반에서 아직 제출된 녹음이 없습니다.</p>
                    )}
                  </div>
                </div>
              </div>
            )}
          </article>
        </section>
        </>
      ) : !showExternalBrowserGate && currentUser ? (
        <section className={`student-shell student-view-${studentView}`}>
          {studentView === "calendar" ? (
            <article className="panel student-calendar-panel">
              <div className="panel-heading">
                <div>
                  <p className="eyebrow">Student</p>
                  <h2>내 숙제</h2>
                  <p className="student-lead">
                    달력에서 숙제를 고르면 녹음 화면으로 이동합니다.
                  </p>
                  {!recordingSupported || !listeningSupported ? (
                    <p className="helper-note mobile-browser-tip">
                      이 브라우저에서는{" "}
                      {[
                        !listeningSupported ? "듣기" : null,
                        !recordingSupported ? "녹음" : null
                      ]
                        .filter(Boolean)
                        .join("·")}{" "}
                      기능이 제한될 수 있습니다. Chrome 또는 Safari로 다시 열어 주세요.
                    </p>
                  ) : null}
                </div>
              </div>
              <div className="student-identity">
                <span className="eyebrow">Student</span>
                <strong>
                  {selectedStudent?.name} · {selectedStudent?.className}
                </strong>
              </div>
              {students.length > 1 && !isStudentPreview && currentUser?.role !== "student" ? (
                <label className="student-picker">
                  학생 선택
                  <select
                    value={selectedStudentId}
                    onChange={(event) => {
                      setSelectedStudentId(event.target.value);
                      setSelectedSessionId("");
                      setSelectedCalendarDate("");
                      setStudentView("calendar");
                      resetRecording();
                    }}
                  >
                    {students.map((student) => (
                      <option key={student.id} value={student.id}>
                        {student.name} - {student.className}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              <div className="homework-calendar student-homework-calendar">
                <p className="calendar-guidance">
                  배정된 요일에 하는 것이 원칙이며, 그달 말일까지 완료하면 됩니다. 같은 날 숙제가
                  여러 개면 칸이 나뉘고, 블록을 누르면 해당 숙제로 이동합니다.
                </p>
                <div className="calendar-header">
                  <button type="button" onClick={() => moveCalendarMonth(-1)}>
                    이전
                  </button>
                  <strong>{calendarTitle}</strong>
                  <button type="button" onClick={() => moveCalendarMonth(1)}>
                    다음
                  </button>
                </div>
                <div className="calendar-grid student-calendar-grid">
                  {calendarWeekdayLabels.map((label) => (
                    <span className="calendar-weekday" key={label}>
                      {label}
                    </span>
                  ))}
                  {calendarDays.map((day) => {
                    const isSplitDay = day.blocks.length > 1;
                    const studentTone = toStudentCalendarTone(day.tone);
                    const dayClassName = [
                      "calendar-day",
                      day.sessionCount ? "has-homework" : "",
                      isSplitDay ? "split-homework" : "",
                      !isSplitDay && studentTone !== "none" ? `tone-${studentTone}` : "",
                      selectedCalendarDate === day.dateString ? "selected" : "",
                      todayDateString === day.dateString ? "today" : "",
                      day.isCurrentMonth ? "" : "muted"
                    ]
                      .filter(Boolean)
                      .join(" ");

                    if (isSplitDay) {
                      return (
                        <div className={dayClassName} key={day.dateString}>
                          <button
                            className="calendar-day-date"
                            type="button"
                            onClick={() => selectCalendarDate(day.dateString)}
                          >
                            {day.date.getDate()}
                          </button>
                          <div className="day-homework-blocks" data-count={day.blocks.length}>
                            {day.blocks.map((block) => {
                              const blockTone = toStudentCalendarTone(block.tone);
                              return (
                                <button
                                  className={`day-homework-block tone-${blockTone}`}
                                  key={block.sessionId}
                                  type="button"
                                  title={block.title}
                                  aria-label={`${block.title} ${
                                    blockTone === "none" ? "" : studentCalendarToneLabel[blockTone]
                                  }`}
                                  onClick={() => openCalendarHomeworkBlock(day.dateString, block.item)}
                                />
                              );
                            })}
                          </div>
                          {day.sessionCount > MAX_CALENDAR_DAY_BLOCKS ? (
                            <small className="day-homework-more">+{day.sessionCount - MAX_CALENDAR_DAY_BLOCKS}</small>
                          ) : null}
                        </div>
                      );
                    }

                    return (
                      <button
                        className={dayClassName}
                        key={day.dateString}
                        type="button"
                        onClick={() => selectCalendarDate(day.dateString)}
                      >
                        <span>{day.date.getDate()}</span>
                        {studentTone !== "none" ? (
                          <small className="day-status-label">{studentCalendarToneLabel[studentTone]}</small>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
                <div className="homework-summary">
                  <span>남은 숙제 {homeworkSummary.remaining}</span>
                  <span>클리어 {homeworkSummary.cleared}</span>
                </div>
                <div className="grade-legend">
                  <span className="tone-chip tone-todo">할 일</span>
                  <span className="tone-chip tone-done">완료</span>
                  <span className="tone-chip tone-resubmit">재제출</span>
                </div>
                {selectedCalendarDate ? (
                  <button className="calendar-clear" type="button" onClick={() => setSelectedCalendarDate("")}>
                    전체 숙제 보기
                  </button>
                ) : null}
              </div>
              <div className="assignment-list compact student-homework-list">
                {homeworkListSessions.map((item) => {
                  const { assignment, session } = item;
                  const assignedDate = getSessionAssignedDate(session);
                  const submission = submissions.find(
                    (submissionItem) =>
                      submissionItem.sessionId === session.id &&
                      submissionItem.studentId === selectedStudent?.id
                  );
                  const isMultiSession = assignment.sessions.length > 1;
                  const listStatus =
                    !submission
                      ? { label: "미제출", className: "status-chip status-todo" }
                      : submission.status === "resubmit"
                        ? { label: "재제출", className: "status-chip status-resubmit" }
                        : {
                            label: submission.grade,
                            className: getGradeClassName(submission.grade)
                          };
                  return (
                    <button
                      className="assignment-card student-homework-card"
                      key={session.id}
                      type="button"
                      onClick={() => openHomeworkRecord(item)}
                    >
                      <span className="assignment-card-main">
                        <span>
                          {assignment.passageTitle}
                          {isMultiSession ? ` ${session.index}/${assignment.sessions.length}` : ""}
                        </span>
                        <small>
                          {assignment.bookName} / Level {assignment.level}
                        </small>
                        <small>{formatSessionScheduleLabel(assignedDate, session.dueDate)}</small>
                      </span>
                      <span className={listStatus.className}>{listStatus.label}</span>
                    </button>
                  );
                })}
                {!homeworkListSessions.length ? (
                  <p className="empty">
                    {selectedCalendarDate
                      ? "선택한 날짜에는 숙제가 없습니다."
                      : "현재 배정된 숙제가 없습니다."}
                  </p>
                ) : null}
              </div>
            </article>
          ) : (
            <article className="panel wide student-record-panel">
              {selectedAssignment && selectedSession ? (
                <>
                  <div className="panel-heading student-record-heading">
                    <div>
                      <button className="back-button" type="button" onClick={backToHomeworkCalendar}>
                        ← 숙제 달력
                      </button>
                      <p className="eyebrow">{selectedAssignment.className}</p>
                      <h2>{selectedAssignment.passageTitle}</h2>
                      <p className="student-record-meta">
                        {selectedAssignment.bookName} / Level {selectedAssignment.level} ·{" "}
                        {selectedAssignment.sessions.length > 1
                          ? `${selectedSession.index}/${selectedAssignment.sessions.length}회차`
                          : "1회차"}{" "}
                        · {getSessionSummary(selectedAssignment, selectedSession)}
                      </p>
                    </div>
                    <div className="heading-status">
                      {currentSubmission?.status === "resubmit" ? (
                        <span className="status resubmit">재제출</span>
                      ) : currentSubmission ? (
                        <strong className={getGradeClassName(currentSubmission.grade)}>
                          {currentSubmission.grade}
                        </strong>
                      ) : (
                        <span className="status pending">미제출</span>
                      )}
                      <span className="badge">
                        {formatSessionScheduleLabel(
                          getSessionAssignedDate(selectedSession),
                          selectedSession.dueDate
                        )}
                      </span>
                    </div>
                  </div>

                  {sameDaySessions.length > 1 ? (
                    <div className="same-day-sessions">
                      {sameDaySessions.map((item) => {
                        const submission = submissions.find(
                          (submissionItem) =>
                            submissionItem.sessionId === item.session.id &&
                            submissionItem.studentId === selectedStudent?.id
                        );
                        return (
                          <button
                            className={
                              item.session.id === selectedSession.id
                                ? "same-day-chip active"
                                : "same-day-chip"
                            }
                            key={item.session.id}
                            type="button"
                            onClick={() => openHomeworkRecord(item)}
                          >
                            {item.assignment.passageTitle}
                            {item.assignment.sessions.length > 1
                              ? ` ${item.session.index}회`
                              : ""}
                            {submission
                              ? submission.status === "resubmit"
                                ? " · 재제출"
                                : ` · ${submission.grade}`
                              : " · 미제출"}
                          </button>
                        );
                      })}
                    </div>
                  ) : null}

                  <div className="student-workspace student-record-workspace">
                    <div className="student-reading-column">
                      <div className="passage-box student-passage-box">
                        <p>{selectedSessionPassage}</p>
                      </div>
                      <div className="prep-panel compact">
                        <div className="prep-compact-bar">
                          <div>
                            <strong>
                              구간 제출 {submittedSegmentCount}/{totalSegmentCount || 0}
                            </strong>
                            <span>
                              {allSegmentsSubmitted
                                ? "모든 구간 제출 완료 · A"
                                : submittedSegmentCount > 0
                                  ? `일부 제출 · 등급 B · 남은 ${Math.max(totalSegmentCount - submittedSegmentCount, 0)}개`
                                  : "구간마다 듣기 → 녹음 → 제출"}
                            </span>
                          </div>
                        </div>
                        {prepSegments.length ? (
                          <div className="prep-segments">
                            {prepSegments.map((segment, segmentIndex) => {
                              const isListened = completedSegmentIds.includes(segment.id);
                              const isSubmitted = submittedSegmentRecordings.some(
                                (item) =>
                                  item.segmentId === segment.id ||
                                  item.segmentIndex === segmentIndex
                              );
                              const isSegmentSpeaking = speakingSegmentId === segment.id;
                              const isWorking = activeSegmentIndex === segmentIndex;

                              return (
                                <div
                                  className={`prep-segment ${isSubmitted ? "submitted" : ""} ${
                                    isListened ? "completed" : ""
                                  } ${isWorking ? "active" : ""} ${
                                    isSegmentSpeaking ? "speaking" : ""
                                  }`}
                                  key={segment.id}
                                >
                                  <button
                                    className="prep-segment-select"
                                    type="button"
                                    onClick={() => {
                                      setActiveSegmentIndex(segmentIndex);
                                      resetRecording();
                                    }}
                                  >
                                    <span>
                                      {segmentIndex + 1}번 구간
                                      {isSubmitted ? " · 제출됨" : isListened ? " · 듣기 완료" : ""}
                                    </span>
                                    <p>{segment.text}</p>
                                    <small>
                                      {isWorking
                                        ? "지금 이 구간을 진행 중"
                                        : isSubmitted
                                          ? "다시 녹음하려면 선택"
                                          : "선택해서 듣기·녹음"}
                                    </small>
                                  </button>
                                  <div className="button-row">
                                    <button
                                      className="primary-button"
                                      type="button"
                                      onClick={() => {
                                        setActiveSegmentIndex(segmentIndex);
                                        if (isSegmentSpeaking) {
                                          stopNativePronunciation();
                                        } else {
                                          playNativePronunciation(segment.text, segment.id);
                                        }
                                      }}
                                    >
                                      {isSegmentSpeaking
                                        ? "듣기 중지"
                                        : isListened
                                          ? "다시 듣기"
                                          : "구간 듣기"}
                                    </button>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        ) : null}
                      </div>
                      <div className="instructions">
                        <strong>선생님 안내</strong>
                        <p>{selectedAssignment.instructions}</p>
                      </div>

                      {currentSubmission ? (
                        <div className={`feedback-box ${currentSubmission.status}`}>
                          {currentSubmission.status === "resubmit" ? (
                            <strong>재제출</strong>
                          ) : (
                            <strong className={getGradeClassName(currentSubmission.grade)}>
                              등급 {currentSubmission.grade}
                            </strong>
                          )}
                          <p>
                            {currentSubmission.feedback ||
                              (currentSubmission.status === "resubmit"
                                ? "선생님 요청에 맞게 다시 녹음해 주세요."
                                : allSegmentsSubmitted
                                  ? "모든 구간 제출이 완료되었습니다."
                                  : `${submittedSegmentCount}/${totalSegmentCount} 구간 제출 · 나머지를 마저 제출하면 A입니다.`)}
                          </p>
                          {currentSubmission.score ? (
                            <span>점수 {currentSubmission.score}/100</span>
                          ) : null}
                          {submittedSegmentRecordings.length ? (
                            <div className="segment-audio-list">
                              {submittedSegmentRecordings.map((segment) => (
                                <div className="segment-audio-item" key={segment.segmentId}>
                                  <span>{segment.segmentIndex + 1}번 구간</span>
                                  <audio controls playsInline preload="metadata" src={segment.audioUrl} />
                                </div>
                              ))}
                            </div>
                          ) : (
                            <audio controls src={currentSubmission.audioUrl} />
                          )}
                          {canImproveCurrentSubmission ? (
                            <p className="improve-hint">
                              지금 등급은 {currentSubmission.grade}입니다. 그달 말일(
                              {formatAssignedDateLabel(selectedSession.dueDate)})까지 남은 구간을
                              제출하면 A로 올릴 수 있어요.
                            </p>
                          ) : null}
                        </div>
                      ) : (
                        <div className="feedback-box pending">
                          <strong>미제출</strong>
                          <p>아직 제출한 구간이 없습니다. 한 구간씩 듣고 녹음해 제출하세요.</p>
                        </div>
                      )}
                    </div>

                    <aside className="student-recorder-sticky">
                      <div className="recorder">
                        <div>
                          <p className="eyebrow">
                            {activeSegment
                              ? `${activeSegmentIndex + 1} / ${totalSegmentCount || 1} 구간`
                              : "Recorder"}
                          </p>
                          <h3>
                            {recordingState === "recording"
                              ? `녹음 중 ${formatDuration(recordingSec)}`
                              : recordingState === "ready"
                                ? "이 구간 미리듣기"
                                : activeSegmentSubmitted
                                  ? "이 구간 다시 녹음"
                                  : "이 구간 녹음"}
                          </h3>
                          {activeSegment ? <p className="helper-text">{activeSegment.text}</p> : null}
                        </div>
                        {isStudentPreview ? (
                          <p className="helper-text preview-recorder-note">
                            선생님 미리보기입니다. 본문·듣기·화면 흐름은 확인할 수 있지만 녹음과
                            제출은 할 수 없습니다.
                          </p>
                        ) : !recordingSupported ? (
                          <div className="mobile-capability-warning">
                            <p>
                              이 앱 속 브라우저에서는 녹음을 할 수 없습니다. Chrome 또는 Safari에서
                              다시 열어 주세요.
                            </p>
                            <div className="button-row">
                              <button
                                className="primary-button"
                                type="button"
                                onClick={openInExternalBrowser}
                              >
                                외부 브라우저로 열기
                              </button>
                              <button type="button" onClick={() => void copyHomeworkLink()}>
                                링크 복사
                              </button>
                            </div>
                            <label className="upload-button">
                              다른 앱에서 녹음한 파일 제출
                              <input accept="audio/*" type="file" onChange={handleUploadFallback} />
                            </label>
                          </div>
                        ) : canRecordCurrentSession ? (
                          <>
                            {!activeSegmentListened ? (
                              <p className="helper-text">
                                먼저 이 구간 듣기를 끝까지 재생한 뒤 녹음할 수 있습니다.
                              </p>
                            ) : null}
                            <div className="button-row">
                              {recordingState === "recording" ? (
                                <button
                                  className="danger-button"
                                  type="button"
                                  disabled={isSaving}
                                  onClick={stopRecordingAndSubmit}
                                >
                                  녹음 끝내고 제출
                                </button>
                              ) : (
                                <button
                                  className="primary-button"
                                  type="button"
                                  disabled={!activeSegmentListened || isSaving}
                                  onClick={startRecording}
                                >
                                  녹음 시작
                                </button>
                              )}
                              <label className="upload-button">
                                파일로 제출
                                <input accept="audio/*" type="file" onChange={handleUploadFallback} />
                              </label>
                            </div>
                            {audioPreviewUrl ? (
                              <audio controls playsInline preload="metadata" src={audioPreviewUrl} />
                            ) : null}
                            <div className="button-row">
                              <button type="button" onClick={resetRecording} disabled={isSaving}>
                                다시 녹음
                              </button>
                              <button
                                className="submit-button"
                                disabled={
                                  isSaving ||
                                  !activeSegmentListened ||
                                  !audioBlob ||
                                  Boolean(audioBlob && audioBlob.size > MAX_UPLOAD_BYTES)
                                }
                                type="button"
                                onClick={() => void submitRecording()}
                              >
                                {isSaving
                                  ? "제출 중..."
                                  : activeSegmentSubmitted
                                    ? "이 구간 다시 제출"
                                    : "이 구간 제출"}
                              </button>
                            </div>
                            <p className="helper-text">
                              듣기 → 녹음 시작 → ‘녹음 끝내고 제출’ · A는 모든 구간 제출
                            </p>
                          </>
                        ) : (
                          <p className="helper-text">
                            제출 기간이 끝나 더 이상 녹음을 바꿀 수 없습니다.
                          </p>
                        )}
                        <button
                          className="ghost-button recorder-back"
                          type="button"
                          onClick={backToHomeworkCalendar}
                        >
                          달력으로 돌아가기
                        </button>
                      </div>
                    </aside>
                  </div>
                </>
              ) : (
                <div className="empty-record">
                  <p className="empty">현재 배정된 과제가 없습니다.</p>
                  <button className="back-button" type="button" onClick={backToHomeworkCalendar}>
                    ← 숙제 달력
                  </button>
                </div>
              )}
            </article>
          )}
        </section>
      ) : null}

      {previewPickerAssignment ? (
        <div
          className="confirm-modal-backdrop"
          role="presentation"
          onClick={() => setPreviewPickerAssignment(null)}
        >
          <div
            aria-labelledby="preview-picker-title"
            aria-modal="true"
            className="confirm-modal"
            role="dialog"
            onClick={(event) => event.stopPropagation()}
          >
            <h2 id="preview-picker-title">어느 학생 화면으로 볼까요?</h2>
            <p>
              “{previewPickerAssignment.passageTitle}” 숙제를 학생 화면으로 확인합니다. 녹음·제출은
              되지 않습니다.
            </p>
            <div className="preview-student-picker-list">
              {(previewPickerAssignment.studentIds?.length
                ? students.filter(
                    (student) =>
                      student.active && previewPickerAssignment.studentIds?.includes(student.id)
                  )
                : students.filter(
                    (student) =>
                      student.active && student.className === previewPickerAssignment.className
                  )
              ).map((student) => (
                <button
                  className="preview-student-picker-item"
                  key={student.id}
                  type="button"
                  onClick={() =>
                    openStudentPreviewFor(student.id, {
                      assignmentId: previewPickerAssignment.id,
                      openRecord: true,
                      returnStep: 1
                    })
                  }
                >
                  <strong>{student.name}</strong>
                  <span>{student.className}</span>
                </button>
              ))}
            </div>
            <div className="button-row confirm-modal-actions">
              <button type="button" onClick={() => setPreviewPickerAssignment(null)}>
                취소
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {splitPromptOpen ? (
        <div className="confirm-modal-backdrop" role="presentation" onClick={declineSplitHomework}>
          <div
            aria-describedby="split-prompt-copy"
            aria-labelledby="split-prompt-title"
            aria-modal="true"
            className="confirm-modal"
            role="dialog"
            onClick={(event) => event.stopPropagation()}
          >
            <h2 id="split-prompt-title">구간 분할하시겠습니까?</h2>
            <p id="split-prompt-copy">
              본문이 길어 학생 녹음이 약 3~4분 걸릴 수 있습니다. 핸드폰에서 튕김을 줄이려면 구간
              분할을 권장합니다. 분할하시겠습니까?
            </p>
            <p className="confirm-modal-meta">
              예상 읽기 {formatReadingMinutesLabel(estimateReadingDurationSec(form.passage))} · 권장{" "}
              {getSuggestedSplitSessionCount(form.passage)}회차
            </p>
            <div className="button-row confirm-modal-actions">
              <button type="button" onClick={declineSplitHomework}>
                아니요, 통으로 배정
              </button>
              <button className="primary-button" type="button" onClick={confirmSplitHomework}>
                네, 분할하기
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </main>
  );
}
