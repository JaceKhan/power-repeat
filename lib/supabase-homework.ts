import { randomUUID } from "node:crypto";
import path from "node:path";
import {
  buildSessionDrafts,
  ensureAssignmentSessions,
  getSessionPassage,
  materializeSessions,
  normalizeStudentIds,
  type AssignmentMode,
  type SessionDraft
} from "@/lib/assignment-sessions";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import type {
  Assignment,
  ClassGroup,
  HomeworkState,
  PassageTemplate,
  Student,
  Submission
} from "@/lib/homework-data";
import {
  gradeFromSegmentProgress,
  normalizeSegmentRecordings,
  upsertSegmentRecordingList,
  type SegmentRecording
} from "@/lib/submission-grade";
import { createUploadTicket, verifyUploadTicket } from "@/lib/upload-ticket";

type CreateAssignmentInput = {
  title?: string;
  bookName: string;
  level: number;
  passageTitle: string;
  className: string;
  studentIds?: string[];
  passage: string;
  instructions: string;
  dueDate: string;
  teacherName?: string;
  mode?: AssignmentMode;
  sessions?: SessionDraft[];
};

type CreateSubmissionInput = {
  assignmentId: string;
  sessionId: string;
  studentId: string;
  durationSec: number;
  prepCompleted: boolean;
  completedPrepSegments: number;
  totalPrepSegments: number;
  audio: File;
};

type UpsertSegmentSubmissionInput = {
  assignmentId: string;
  sessionId: string;
  studentId: string;
  segmentIndex: number;
  segmentId: string;
  durationSec: number;
  totalSegments: number;
  /** Legacy proxy upload through the API. */
  audio?: File;
  /** Direct browser → Supabase upload path (basename only). */
  audioFileName?: string;
  audioContentType?: string;
  uploadTicket?: string;
};

export type SegmentUploadUrlResult = {
  mode: "direct";
  signedUrl: string;
  path: string;
  token: string;
  uploadTicket: string;
  contentType: string;
};

type CreateClassInput = {
  name: string;
};

type CreateStudentInput = {
  name: string;
  className: string;
  email?: string;
  password?: string;
};

type ReviewSubmissionInput = {
  status: Submission["status"];
  feedback?: string;
  score?: number;
};

const RECORDINGS_BUCKET = "recordings";

const assertText = (value: unknown, fieldName: string) => {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${fieldName} is required`);
  }

  return value.trim();
};

const toError = (error: unknown, fallback = "Supabase request failed") => {
  if (error instanceof Error) {
    return error;
  }

  if (error && typeof error === "object") {
    const record = error as { message?: unknown; details?: unknown; hint?: unknown; code?: unknown };
    const parts = [record.message, record.details, record.hint, record.code]
      .map((part) => (typeof part === "string" ? part.trim() : ""))
      .filter(Boolean);
    if (parts.length) {
      return new Error(parts.join(" | "));
    }
  }

  return new Error(fallback);
};

const isMissingColumnError = (error: unknown) => {
  const normalized = toError(error);
  const message = normalized.message.toLowerCase();
  const code =
    error && typeof error === "object" && "code" in error
      ? String((error as { code?: unknown }).code ?? "")
      : "";

  return (
    code === "PGRST204" ||
    message.includes("schema cache") ||
    message.includes("could not find") ||
    (message.includes("column") && message.includes("does not exist"))
  );
};

const isUniqueViolationError = (error: unknown) => {
  const normalized = toError(error);
  const message = normalized.message.toLowerCase();
  const code =
    error && typeof error === "object" && "code" in error
      ? String((error as { code?: unknown }).code ?? "")
      : "";

  return (
    code === "23505" ||
    message.includes("duplicate key") ||
    message.includes("unique constraint") ||
    message.includes("already exists")
  );
};

const isSafeAudioFileName = (fileName: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(webm|wav|mp3|m4a|ogg|aac|flac)$/i.test(
    fileName
  );

const buildAssignmentTitle = ({
  bookName,
  level,
  passageTitle
}: {
  bookName: string;
  level: number;
  passageTitle: string;
}) => `${bookName} / Level ${level} / ${passageTitle}`;

const estimateReadingDurationSec = (passage: string) => {
  const words = passage.trim().split(/\s+/).filter(Boolean).length;
  return Math.max(Math.round((words / 135) * 60), 8);
};

const calculateSubmissionGrade = ({
  passage,
  durationSec,
  prepCompleted
}: {
  passage: string;
  durationSec: number;
  prepCompleted: boolean;
}): Submission["grade"] => {
  const expectedDurationSec = estimateReadingDurationSec(passage);

  if (durationSec < expectedDurationSec * 0.5) {
    return "B";
  }

  return prepCompleted ? "A+" : "A";
};

const contentTypeToExtension: Record<string, string> = {
  "audio/aac": "aac",
  "audio/flac": "flac",
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "audio/ogg": "ogg",
  "audio/wav": "wav",
  "audio/webm": "webm",
  "audio/x-m4a": "m4a"
};

const getAudioExtension = (audio: File) => {
  const normalizedType = audio.type.split(";")[0]?.trim().toLowerCase();
  if (normalizedType && contentTypeToExtension[normalizedType]) {
    return contentTypeToExtension[normalizedType];
  }

  const extension = path.extname(audio.name).replace(".", "").toLowerCase();
  return extension || "webm";
};

type DbRow = Record<string, unknown>;

const asRow = (value: unknown): DbRow => (value && typeof value === "object" ? (value as DbRow) : {});

/** Prefer latest row; avoid maybeSingle failures when duplicates exist. */
const findPreviousSubmissionRow = async ({
  assignmentId,
  sessionId,
  studentId
}: {
  assignmentId: string;
  sessionId: string;
  studentId: string;
}): Promise<DbRow | null> => {
  const supabase = getSupabaseAdmin();

  const bySession = await supabase
    .from("submissions")
    .select("*")
    .eq("session_id", sessionId)
    .eq("student_id", studentId)
    .order("submitted_at", { ascending: false })
    .limit(1);

  if (bySession.error && !isMissingColumnError(bySession.error)) {
    throw toError(bySession.error);
  }

  if (!bySession.error && bySession.data?.[0]) {
    return asRow(bySession.data[0]);
  }

  const byAssignment = await supabase
    .from("submissions")
    .select("*")
    .eq("assignment_id", assignmentId)
    .eq("student_id", studentId)
    .order("submitted_at", { ascending: false })
    .limit(1);

  if (byAssignment.error) {
    throw toError(byAssignment.error);
  }

  return byAssignment.data?.[0] ? asRow(byAssignment.data[0]) : null;
};

const assertUploadedAudioExists = async (audioFileName: string) => {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase.storage.from(RECORDINGS_BUCKET).download(audioFileName);
  if (error || !data) {
    throw toError(error, "업로드된 녹음 파일을 찾지 못했습니다. 다시 제출해 주세요.");
  }
  const size = typeof data.size === "number" ? data.size : (await data.arrayBuffer()).byteLength;
  if (!size) {
    throw new Error("업로드된 녹음 파일이 비어 있습니다. 다시 녹음해 주세요.");
  }
};

export const createSupabaseSegmentUploadUrl = async ({
  studentId,
  contentType
}: {
  studentId: string;
  contentType: string;
}): Promise<SegmentUploadUrlResult> => {
  assertText(studentId, "studentId");
  const supabase = getSupabaseAdmin();
  const normalizedType = (contentType || "audio/webm").split(";")[0]?.trim() || "audio/webm";
  const fakeFile = {
    name: `segment.${contentTypeToExtension[normalizedType] || "webm"}`,
    type: normalizedType
  } as File;
  const extension = getAudioExtension(fakeFile);
  const audioPath = `${randomUUID()}.${extension}`;

  const { data, error } = await supabase.storage
    .from(RECORDINGS_BUCKET)
    .createSignedUploadUrl(audioPath, { upsert: true });

  if (error || !data?.signedUrl || !data.path || !data.token) {
    throw toError(
      error,
      "직접 업로드 URL을 만들지 못했습니다. Supabase recordings 버킷을 확인해 주세요."
    );
  }

  return {
    mode: "direct",
    signedUrl: data.signedUrl,
    path: data.path,
    token: data.token,
    uploadTicket: createUploadTicket(studentId, data.path),
    contentType: normalizedType
  };
};

const getString = (row: DbRow, key: string) => String(row[key] ?? "");

const getOptionalString = (row: DbRow, key: string) =>
  row[key] === null || row[key] === undefined ? undefined : String(row[key]);

const getNumber = (row: DbRow, key: string) => Number(row[key] ?? 0);

const getBoolean = (row: DbRow, key: string) => Boolean(row[key]);

const mapClass = (row: DbRow): ClassGroup => ({
  id: getString(row, "id"),
  name: getString(row, "name"),
  active: getBoolean(row, "active"),
  createdAt: getString(row, "created_at")
});

const mapStudent = (row: DbRow, classById: Map<string, ClassGroup>): Student => ({
  id: getString(row, "id"),
  name: getString(row, "name"),
  className: classById.get(getString(row, "class_id"))?.name ?? "",
  email: getOptionalString(row, "memo") ?? "",
  password: getString(row, "login_code"),
  loginCode: getString(row, "login_code"),
  active: getBoolean(row, "active"),
  createdAt: getString(row, "created_at")
});

const mapTemplate = (row: DbRow): PassageTemplate => ({
  id: getString(row, "id"),
  bookName: getString(row, "book_name"),
  level: getNumber(row, "level"),
  passageTitle: getString(row, "passage_title"),
  passage: getString(row, "passage"),
  instructions: getOptionalString(row, "instructions") ?? "",
  createdAt: getString(row, "created_at"),
  updatedAt: getString(row, "updated_at")
});

const parseStudentIdsField = (value: unknown): string[] | undefined => {
  if (Array.isArray(value)) {
    return normalizeStudentIds(value);
  }

  if (typeof value === "string" && value.trim()) {
    try {
      return normalizeStudentIds(JSON.parse(value));
    } catch {
      return undefined;
    }
  }

  return undefined;
};

type ParsedSessionsField = {
  sessions?: Assignment["sessions"];
  studentIds?: string[];
};

/**
 * sessions column may be:
 * - AssignmentSession[] (legacy / class-wide)
 * - { studentIds?: string[], items: AssignmentSession[] } when student_ids column is unavailable
 */
const parseSessionsField = (value: unknown): ParsedSessionsField => {
  const parseObject = (parsed: unknown): ParsedSessionsField => {
    if (Array.isArray(parsed)) {
      return { sessions: parsed as Assignment["sessions"] };
    }

    if (parsed && typeof parsed === "object") {
      const record = parsed as { items?: unknown; sessions?: unknown; studentIds?: unknown };
      const items = Array.isArray(record.items)
        ? (record.items as Assignment["sessions"])
        : Array.isArray(record.sessions)
          ? (record.sessions as Assignment["sessions"])
          : undefined;
      return {
        sessions: items,
        studentIds: parseStudentIdsField(record.studentIds)
      };
    }

    return {};
  };

  if (Array.isArray(value) || (value && typeof value === "object")) {
    return parseObject(value);
  }

  if (typeof value === "string" && value.trim()) {
    try {
      return parseObject(JSON.parse(value));
    } catch {
      return {};
    }
  }

  return {};
};

const packSessionsField = (
  sessions: Assignment["sessions"],
  studentIds?: string[]
) => (studentIds?.length ? { studentIds, items: sessions } : sessions);

const mapAssignment = (row: DbRow, classById: Map<string, ClassGroup>, profileById: Map<string, DbRow>): Assignment => {
  const packedSessions = parseSessionsField(row.sessions);
  const studentIds =
    parseStudentIdsField(row.student_ids) ?? packedSessions.studentIds;

  const base = {
    id: getString(row, "id"),
    title: getString(row, "title"),
    bookName: getString(row, "book_name"),
    level: getNumber(row, "level"),
    passageTitle: getString(row, "passage_title"),
    className: classById.get(getString(row, "class_id"))?.name ?? "",
    studentIds,
    passage: getString(row, "passage"),
    instructions: getOptionalString(row, "instructions") ?? "",
    dueDate: getString(row, "due_date"),
    createdAt: getString(row, "created_at"),
    teacherName:
      getOptionalString(profileById.get(getString(row, "teacher_id")) ?? {}, "display_name") ?? "Teacher",
    templateId: getOptionalString(row, "template_id"),
    mode: (getOptionalString(row, "mode") as AssignmentMode | undefined) ?? undefined,
    sessions: packedSessions.sessions
  };

  return ensureAssignmentSessions(base);
};

const mapSubmission = (
  row: DbRow,
  studentById: Map<string, Student>,
  assignmentById?: Map<string, Assignment>
): Submission => {
  const assignmentId = getString(row, "assignment_id");
  const fallbackSessionId =
    assignmentById?.get(assignmentId)?.sessions[0]?.id || `${assignmentId}-s1`;
  const segmentRecordings = normalizeSegmentRecordings(row.segment_recordings);
  const totalPrepSegments = getNumber(row, "total_prep_segments");
  const completedPrepSegments =
    segmentRecordings.length > 0
      ? segmentRecordings.length
      : getNumber(row, "completed_prep_segments");
  const segmentGrade =
    segmentRecordings.length > 0
      ? gradeFromSegmentProgress(
          segmentRecordings.length,
          totalPrepSegments || segmentRecordings.length
        )
      : null;

  return {
    id: getString(row, "id"),
    assignmentId,
    sessionId: getOptionalString(row, "session_id") || fallbackSessionId,
    studentId: getString(row, "student_id"),
    studentName: studentById.get(getString(row, "student_id"))?.name ?? "Unknown Student",
    grade: (segmentGrade ?? getString(row, "grade")) as Submission["grade"],
    prepCompleted: getBoolean(row, "prep_completed"),
    completedPrepSegments,
    totalPrepSegments,
    segmentRecordings: segmentRecordings.length ? segmentRecordings : undefined,
    audioUrl: `/api/audio/${getString(row, "audio_path")}`,
    audioFileName: getString(row, "audio_path"),
    audioContentType: getOptionalString(row, "audio_content_type") ?? "audio/webm",
    durationSec: getNumber(row, "duration_sec"),
    submittedAt: getString(row, "submitted_at"),
    status: getString(row, "status") as Submission["status"],
    feedback: getOptionalString(row, "feedback"),
    score: row.score === null || row.score === undefined ? undefined : getNumber(row, "score")
  };
};

const generateLoginCode = async () => {
  const supabase = getSupabaseAdmin();

  for (let attempt = 0; attempt < 9000; attempt += 1) {
    const code = String(1000 + Math.floor(Math.random() * 9000));
    const { data, error } = await supabase
      .from("students")
      .select("id")
      .eq("login_code", code)
      .maybeSingle();

    if (error) {
      throw error;
    }

    if (!data) {
      return code;
    }
  }

  throw new Error("no available login code");
};

export const getSupabaseHomeworkState = async (): Promise<HomeworkState> => {
  const supabase = getSupabaseAdmin();
  const [classesResult, studentsResult, templatesResult, assignmentsResult, submissionsResult, profilesResult] =
    await Promise.all([
      supabase.from("classes").select("*").order("created_at", { ascending: false }),
      supabase.from("students").select("*").order("created_at", { ascending: false }),
      supabase.from("passage_templates").select("*").order("updated_at", { ascending: false }),
      supabase.from("assignments").select("*").order("created_at", { ascending: false }),
      supabase.from("submissions").select("*").order("submitted_at", { ascending: false }),
      supabase.from("profiles").select("*")
    ]);

  for (const result of [classesResult, studentsResult, templatesResult, assignmentsResult, submissionsResult, profilesResult]) {
    if (result.error) {
      throw result.error;
    }
  }

  const classes = (classesResult.data ?? []).map((classGroup) => mapClass(asRow(classGroup)));
  const classById = new Map(classes.map((classGroup) => [classGroup.id, classGroup]));
  const profiles = profilesResult.data ?? [];
  const profileById = new Map(profiles.map((profile) => [getString(asRow(profile), "id"), asRow(profile)]));
  const students = (studentsResult.data ?? []).map((student) => mapStudent(asRow(student), classById));
  const studentById = new Map(students.map((student) => [student.id, student]));
  const templates = (templatesResult.data ?? []).map((template) => mapTemplate(asRow(template)));
  const assignments = (assignmentsResult.data ?? []).map((assignment) =>
    mapAssignment(asRow(assignment), classById, profileById)
  );
  const assignmentById = new Map(assignments.map((assignment) => [assignment.id, assignment]));
  const submissions = (submissionsResult.data ?? []).map((submission) =>
    mapSubmission(asRow(submission), studentById, assignmentById)
  );

  return {
    assignments,
    submissions,
    classes,
    students,
    templates
  };
};

export const createSupabaseAssignment = async (input: CreateAssignmentInput) => {
  const supabase = getSupabaseAdmin();
  const bookName = assertText(input.bookName, "bookName");
  const level = Math.min(Math.max(Math.round(Number(input.level)), 1), 6);
  const passageTitle = assertText(input.passageTitle, "passageTitle");
  const className = assertText(input.className, "className");
  const passage = assertText(input.passage, "passage");
  const dueDate = assertText(input.dueDate, "dueDate");
  const mode: AssignmentMode = input.mode ?? "single";
  const title = input.title?.trim() || buildAssignmentTitle({ bookName, level, passageTitle });
  const instructions = input.instructions?.trim() ?? "";

  const { data: classRow, error: classError } = await supabase
    .from("classes")
    .select("*")
    .eq("name", className)
    .eq("active", true)
    .single();

  if (classError) {
    throw toError(classError, "class not found");
  }

  const studentIds = normalizeStudentIds(input.studentIds);
  if (studentIds) {
    const { data: classStudents, error: classStudentsError } = await supabase
      .from("students")
      .select("id")
      .eq("class_id", classRow.id)
      .eq("active", true)
      .in("id", studentIds);

    if (classStudentsError) {
      throw toError(classStudentsError, "Unable to verify selected students");
    }

    if ((classStudents ?? []).length !== studentIds.length) {
      throw new Error("selected students are not in this class");
    }
  }

  const { data: templateRow, error: templateError } = await supabase
    .from("passage_templates")
    .upsert(
      {
        book_name: bookName,
        level,
        passage_title: passageTitle,
        passage,
        instructions,
        updated_at: new Date().toISOString()
      },
      { onConflict: "book_name,level,passage_title" }
    )
    .select()
    .single();

  if (templateError) {
    throw toError(templateError, "Unable to save passage template");
  }

  const tempId = `a-${randomUUID()}`;
  const sessionDrafts =
    input.sessions?.length && input.sessions.every((session) => session.dueDate)
      ? input.sessions
      : buildSessionDrafts({
          mode,
          passage,
          startDate: dueDate,
          sessionCount: mode === "single" ? 1 : Math.max(input.sessions?.length ?? 3, 1)
        });
  const sessions = materializeSessions(sessionDrafts, tempId);
  const lastDueDate = sessions[sessions.length - 1]?.dueDate || dueDate;

  const basePayload = {
    template_id: templateRow.id,
    class_id: classRow.id,
    title,
    book_name: bookName,
    level,
    passage_title: passageTitle,
    passage,
    instructions,
    due_date: lastDueDate
  };

  let assignmentRow: unknown = null;
  let persistStudentIdsInSessions = Boolean(studentIds);

  const insertAssignment = async (payload: Record<string, unknown>) =>
    supabase.from("assignments").insert(payload).select().single();

  // Prefer native student_ids column when available; otherwise embed in sessions JSON.
  let scheduledInsert = await insertAssignment({
    ...basePayload,
    mode,
    sessions: packSessionsField(sessions, undefined),
    ...(studentIds ? { student_ids: studentIds } : {})
  });

  if (scheduledInsert.error && isMissingColumnError(scheduledInsert.error) && studentIds) {
    persistStudentIdsInSessions = true;
    scheduledInsert = await insertAssignment({
      ...basePayload,
      mode,
      sessions: packSessionsField(sessions, studentIds)
    });
  }

  if (scheduledInsert.error) {
    if (!isMissingColumnError(scheduledInsert.error)) {
      throw toError(scheduledInsert.error, "Unable to create assignment");
    }

    if (mode !== "single" || sessions.length > 1 || studentIds) {
      throw new Error(
        "회차/개인 배정을 쓰려면 Supabase assignments 테이블에 mode, sessions 컬럼이 필요합니다. DEPLOYMENT.md의 SQL을 실행해 주세요."
      );
    }

    const fallbackInsert = await insertAssignment(basePayload);
    if (fallbackInsert.error) {
      throw toError(fallbackInsert.error, "Unable to create assignment");
    }
    assignmentRow = fallbackInsert.data;
    persistStudentIdsInSessions = false;
  } else {
    assignmentRow = scheduledInsert.data;
    const saved = asRow(assignmentRow);
    // Embed in sessions JSON only when the native student_ids column was not stored.
    persistStudentIdsInSessions = Boolean(
      studentIds && !parseStudentIdsField(saved.student_ids)?.length
    );
  }

  const classData = asRow(classRow);
  const mapped = mapAssignment(
    asRow(assignmentRow),
    new Map([[getString(classData, "id"), mapClass(classData)]]),
    new Map()
  );
  mapped.studentIds = studentIds ?? mapped.studentIds;

  // Keep session ids stable against the real assignment id.
  if (mapped.id !== tempId) {
    mapped.sessions = materializeSessions(
      mapped.sessions.map((session) => ({
        assignedDate: session.assignedDate,
        dueDate: session.dueDate,
        segmentStart: session.segmentStart,
        segmentEnd: session.segmentEnd
      })),
      mapped.id
    );
    const sessionsPayload = persistStudentIdsInSessions
      ? packSessionsField(mapped.sessions, mapped.studentIds)
      : mapped.sessions;
    const { error: sessionUpdateError } = await supabase
      .from("assignments")
      .update({ sessions: sessionsPayload, mode: mapped.mode })
      .eq("id", mapped.id);

    if (sessionUpdateError && !isMissingColumnError(sessionUpdateError)) {
      throw toError(sessionUpdateError, "Unable to save assignment sessions");
    }
  }

  return mapped;
};

export const deleteSupabaseAssignment = async (assignmentId: string) => {
  const supabase = getSupabaseAdmin();
  const { data: submissions, error: submissionsError } = await supabase
    .from("submissions")
    .select("audio_path, segment_recordings")
    .eq("assignment_id", assignmentId);

  if (submissionsError && !isMissingColumnError(submissionsError)) {
    throw submissionsError;
  }

  let submissionRows: DbRow[] = (submissions ?? []).map((item) => asRow(item));
  if (submissionsError && isMissingColumnError(submissionsError)) {
    const fallback = await supabase
      .from("submissions")
      .select("audio_path")
      .eq("assignment_id", assignmentId);
    if (fallback.error) {
      throw fallback.error;
    }
    submissionRows = (fallback.data ?? []).map((item) => asRow(item));
  }

  const audioPaths = submissionRows.flatMap((row) => {
    const primary = getOptionalString(row, "audio_path");
    const segments = normalizeSegmentRecordings(row.segment_recordings).map(
      (item) => item.audioFileName
    );
    return [primary, ...segments].filter((audioPath): audioPath is string => Boolean(audioPath));
  });

  if (audioPaths.length) {
    await supabase.storage.from(RECORDINGS_BUCKET).remove([...new Set(audioPaths)]);
  }

  const { error: deleteSubmissionsError } = await supabase
    .from("submissions")
    .delete()
    .eq("assignment_id", assignmentId);

  if (deleteSubmissionsError) {
    throw deleteSubmissionsError;
  }

  const { error } = await supabase.from("assignments").delete().eq("id", assignmentId);

  if (error) {
    throw error;
  }

  return { ok: true };
};

export const createSupabaseClassGroup = async (input: CreateClassInput) => {
  const supabase = getSupabaseAdmin();
  const name = assertText(input.name, "name");
  const { data, error } = await supabase
    .from("classes")
    .insert({ name })
    .select()
    .single();

  if (error) {
    throw error;
  }

  return mapClass(asRow(data));
};

export const createSupabaseStudent = async (input: CreateStudentInput) => {
  const supabase = getSupabaseAdmin();
  const name = assertText(input.name, "name");
  const className = assertText(input.className, "className");
  const loginCode = await generateLoginCode();

  const { data: classRow, error: classError } = await supabase
    .from("classes")
    .select("*")
    .eq("name", className)
    .eq("active", true)
    .single();

  if (classError) {
    throw classError;
  }

  const { data, error } = await supabase
    .from("students")
    .insert({
      name,
      class_id: classRow.id,
      login_code: loginCode,
      memo: input.email?.trim() || null
    })
    .select()
    .single();

  if (error) {
    throw error;
  }

  const classData = asRow(classRow);
  return mapStudent(asRow(data), new Map([[getString(classData, "id"), mapClass(classData)]]));
};

export const findSupabaseStudentByCredentials = async (email: string, password: string) => {
  void email;
  void password;
  return null;
};

export const findSupabaseStudentByNameAndCode = async (name: string, loginCode: string) => {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from("students")
    .select("*, classes(*)")
    .ilike("name", name.trim())
    .eq("login_code", loginCode.trim())
    .eq("active", true)
    .maybeSingle();

  if (error) {
    throw error;
  }

  if (!data) {
    return null;
  }

  const studentRow = asRow(data);
  const classRow = asRow(studentRow.classes);
  return mapStudent(studentRow, new Map([[getString(studentRow, "class_id"), mapClass(classRow)]]));
};

export const createSupabaseSubmission = async (input: CreateSubmissionInput) => {
  const supabase = getSupabaseAdmin();
  const assignmentId = assertText(input.assignmentId, "assignmentId");
  const sessionId = assertText(input.sessionId, "sessionId");
  const studentId = assertText(input.studentId, "studentId");

  if (!input.audio || input.audio.size === 0) {
    throw new Error("audio is required");
  }

  const [{ data: assignmentRow, error: assignmentError }, { data: studentRow, error: studentError }] =
    await Promise.all([
      supabase.from("assignments").select("*").eq("id", assignmentId).single(),
      supabase.from("students").select("*, classes(*)").eq("id", studentId).eq("active", true).single()
    ]);

  if (assignmentError) throw toError(assignmentError);
  if (studentError) throw toError(studentError);

  if (studentRow.class_id !== assignmentRow.class_id) {
    throw new Error("student is not assigned to this class");
  }

  const assignment = mapAssignment(asRow(assignmentRow), new Map(), new Map());

  if (assignment.studentIds?.length && !assignment.studentIds.includes(studentId)) {
    throw new Error("student is not assigned to this homework");
  }
  const session =
    assignment.sessions.find((item) => item.id === sessionId) ||
    (assignment.sessions.length === 1 ? assignment.sessions[0] : undefined);
  if (!session) {
    throw new Error(
      `session not found (${sessionId}). 과제 회차 정보가 없거나 오래되었을 수 있습니다. 새로고침 후 다시 시도해 주세요.`
    );
  }

  let previousSubmission: Record<string, unknown> | null = null;
  const previousBySession = await supabase
    .from("submissions")
    .select("*")
    .eq("session_id", sessionId)
    .eq("student_id", studentId)
    .maybeSingle();

  if (previousBySession.error && !isMissingColumnError(previousBySession.error)) {
    throw toError(previousBySession.error);
  }

  if (previousBySession.error && isMissingColumnError(previousBySession.error)) {
    const previousByAssignment = await supabase
      .from("submissions")
      .select("*")
      .eq("assignment_id", assignmentId)
      .eq("student_id", studentId)
      .maybeSingle();
    if (previousByAssignment.error) {
      throw toError(previousByAssignment.error);
    }
    previousSubmission = previousByAssignment.data ? asRow(previousByAssignment.data) : null;
  } else {
    previousSubmission = previousBySession.data ? asRow(previousBySession.data) : null;
  }

  const previousSegments = normalizeSegmentRecordings(previousSubmission?.segment_recordings);
  const filesToRemove = [
    previousSubmission?.audio_path ? String(previousSubmission.audio_path) : "",
    ...previousSegments.map((item) => item.audioFileName)
  ].filter(Boolean);
  if (filesToRemove.length) {
    await supabase.storage.from(RECORDINGS_BUCKET).remove(filesToRemove);
  }

  const extension = getAudioExtension(input.audio);
  const audioPath = `${randomUUID()}.${extension}`;
  const audioBuffer = Buffer.from(await input.audio.arrayBuffer());
  const contentType = (input.audio.type || "audio/webm").split(";")[0]?.trim() || "audio/webm";
  const { error: uploadError } = await supabase.storage
    .from(RECORDINGS_BUCKET)
    .upload(audioPath, audioBuffer, {
      contentType,
      upsert: true
    });

  if (uploadError) {
    throw toError(
      uploadError,
      "녹음 파일 업로드에 실패했습니다. Supabase recordings 버킷과 정책을 확인해 주세요."
    );
  }

  const durationSec = Math.max(Math.round(input.durationSec), 1);
  const totalPrepSegments = Math.max(Math.round(input.totalPrepSegments), 0);
  const completedPrepSegments = Math.min(
    Math.max(Math.round(input.completedPrepSegments), 0),
    totalPrepSegments || Number.MAX_SAFE_INTEGER
  );
  const prepCompleted =
    typeof input.prepCompleted === "boolean"
      ? input.prepCompleted
      : totalPrepSegments > 0 && completedPrepSegments >= totalPrepSegments;
  const grade = calculateSubmissionGrade({
    passage: getSessionPassage(assignment.passage, session),
    durationSec,
    prepCompleted
  });
  const baseSubmissionPayload = {
    assignment_id: assignmentId,
    student_id: studentId,
    audio_path: audioPath,
    audio_content_type: input.audio.type || "audio/webm",
    duration_sec: durationSec,
    grade,
    prep_completed: prepCompleted,
    completed_prep_segments: completedPrepSegments,
    total_prep_segments: totalPrepSegments,
    segment_recordings: [],
    status: "submitted",
    submitted_at: new Date().toISOString(),
    feedback: null,
    score: null
  };

  const saveSubmission = async (payload: Record<string, unknown>) => {
    if (previousSubmission?.id) {
      return supabase.from("submissions").update(payload).eq("id", String(previousSubmission.id)).select().single();
    }
    return supabase.from("submissions").insert(payload).select().single();
  };

  const withSession = {
    ...baseSubmissionPayload,
    session_id: session.id
  };
  let saved = await saveSubmission(withSession);

  if (saved.error && isMissingColumnError(saved.error)) {
    const message = toError(saved.error).message.toLowerCase();
    if (message.includes("segment_recordings")) {
      const { segment_recordings: unusedSegments, ...withoutSegments } = withSession;
      void unusedSegments;
      saved = await saveSubmission(withoutSegments);
      if (saved.error && isMissingColumnError(saved.error) && assignment.sessions.length > 1) {
        throw new Error(
          "회차별 제출을 쓰려면 Supabase submissions 테이블에 session_id 컬럼이 필요합니다. DEPLOYMENT.md의 SQL을 실행해 주세요."
        );
      }
      if (saved.error && isMissingColumnError(saved.error)) {
        const { session_id: unusedSession, ...legacyPayload } = withoutSegments;
        void unusedSession;
        saved = await saveSubmission(legacyPayload);
      }
    } else if (assignment.sessions.length > 1) {
      throw new Error(
        "회차별 제출을 쓰려면 Supabase submissions 테이블에 session_id 컬럼이 필요합니다. DEPLOYMENT.md의 SQL을 실행해 주세요."
      );
    } else {
      const {
        session_id: unusedSession,
        segment_recordings: unusedSegments,
        ...legacyPayload
      } = withSession;
      void unusedSession;
      void unusedSegments;
      saved = await saveSubmission(legacyPayload);
    }
  }

  if (saved.error) {
    throw toError(saved.error);
  }

  const studentData = asRow(studentRow);
  const classGroup = mapClass(asRow(studentData.classes));
  const student = mapStudent(studentData, new Map([[classGroup.id, classGroup]]));

  return mapSubmission(asRow(saved.data), new Map([[student.id, student]]), new Map([[assignment.id, assignment]]));
};

export const upsertSupabaseSegmentSubmission = async (input: UpsertSegmentSubmissionInput) => {
  const supabase = getSupabaseAdmin();
  const assignmentId = assertText(input.assignmentId, "assignmentId");
  const sessionId = assertText(input.sessionId, "sessionId");
  const studentId = assertText(input.studentId, "studentId");
  const segmentId = assertText(input.segmentId, "segmentId");

  const hasDirectUpload = Boolean(input.audioFileName?.trim());
  const hasProxyUpload = Boolean(input.audio && input.audio.size > 0);
  if (!hasDirectUpload && !hasProxyUpload) {
    throw new Error("audio is required");
  }

  const segmentIndex = Math.max(Math.round(input.segmentIndex), 0);
  const totalSegments = Math.max(Math.round(input.totalSegments), 1);
  if (segmentIndex >= totalSegments) {
    throw new Error("segmentIndex is out of range");
  }

  const [{ data: assignmentRow, error: assignmentError }, { data: studentRow, error: studentError }] =
    await Promise.all([
      supabase.from("assignments").select("*").eq("id", assignmentId).single(),
      supabase.from("students").select("*, classes(*)").eq("id", studentId).eq("active", true).single()
    ]);

  if (assignmentError) throw toError(assignmentError);
  if (studentError) throw toError(studentError);

  if (studentRow.class_id !== assignmentRow.class_id) {
    throw new Error("student is not assigned to this class");
  }

  const assignment = mapAssignment(asRow(assignmentRow), new Map(), new Map());
  if (assignment.studentIds?.length && !assignment.studentIds.includes(studentId)) {
    throw new Error("student is not assigned to this homework");
  }

  const session =
    assignment.sessions.find((item) => item.id === sessionId) ||
    (assignment.sessions.length === 1 ? assignment.sessions[0] : undefined);
  if (!session) {
    throw new Error(
      `session not found (${sessionId}). 과제 회차 정보가 없거나 오래되었을 수 있습니다. 새로고침 후 다시 시도해 주세요.`
    );
  }

  let previousSubmission = await findPreviousSubmissionRow({
    assignmentId,
    sessionId: session.id,
    studentId
  });

  const previousSegments = normalizeSegmentRecordings(previousSubmission?.segment_recordings);
  const replaced = previousSegments.find(
    (item) => item.segmentId === segmentId || item.segmentIndex === segmentIndex
  );
  if (replaced?.audioFileName) {
    await supabase.storage.from(RECORDINGS_BUCKET).remove([replaced.audioFileName]);
  }

  let audioPath = "";
  let contentType = "audio/webm";

  if (hasDirectUpload) {
    audioPath = path.basename(String(input.audioFileName).trim());
    if (!isSafeAudioFileName(audioPath)) {
      throw new Error("invalid audio file name");
    }
    if (!input.uploadTicket || !verifyUploadTicket(input.uploadTicket, studentId, audioPath)) {
      throw new Error("업로드 권한이 만료되었거나 올바르지 않습니다. 다시 제출해 주세요.");
    }
    contentType =
      (input.audioContentType || "audio/webm").split(";")[0]?.trim() || "audio/webm";
    await assertUploadedAudioExists(audioPath);
  } else {
    const audio = input.audio as File;
    const extension = getAudioExtension(audio);
    audioPath = `${randomUUID()}.${extension}`;
    const audioBuffer = Buffer.from(await audio.arrayBuffer());
    contentType = (audio.type || "audio/webm").split(";")[0]?.trim() || "audio/webm";
    const { error: uploadError } = await supabase.storage
      .from(RECORDINGS_BUCKET)
      .upload(audioPath, audioBuffer, {
        contentType,
        upsert: true
      });

    if (uploadError) {
      throw toError(
        uploadError,
        "녹음 파일 업로드에 실패했습니다. Supabase recordings 버킷과 정책을 확인해 주세요."
      );
    }
  }

  const durationSec = Math.max(Math.round(input.durationSec), 1);
  const now = new Date().toISOString();
  const nextSegment: SegmentRecording = {
    segmentIndex,
    segmentId,
    audioFileName: audioPath,
    audioUrl: `/api/audio/${audioPath}`,
    audioContentType: contentType,
    durationSec,
    submittedAt: now
  };
  const segmentRecordings = upsertSegmentRecordingList(previousSegments, nextSegment);
  const grade = gradeFromSegmentProgress(segmentRecordings.length, totalSegments);
  if (!grade) {
    throw new Error("unable to grade segment submission");
  }

  const primary = segmentRecordings[segmentRecordings.length - 1] ?? nextSegment;
  const baseSubmissionPayload = {
    assignment_id: assignmentId,
    student_id: studentId,
    audio_path: primary.audioFileName,
    audio_content_type: primary.audioContentType,
    duration_sec: segmentRecordings.reduce((sum, item) => sum + item.durationSec, 0),
    grade,
    prep_completed: segmentRecordings.length >= totalSegments,
    completed_prep_segments: segmentRecordings.length,
    total_prep_segments: totalSegments,
    segment_recordings: segmentRecordings,
    status: "submitted",
    submitted_at: now,
    feedback: previousSubmission?.status === "resubmit" ? null : (previousSubmission?.feedback ?? null),
    score: previousSubmission?.status === "resubmit" ? null : (previousSubmission?.score ?? null)
  };

  const saveSubmission = async (payload: Record<string, unknown>) => {
    if (previousSubmission?.id) {
      return supabase.from("submissions").update(payload).eq("id", String(previousSubmission.id)).select().single();
    }
    return supabase.from("submissions").insert(payload).select().single();
  };

  let saved = await saveSubmission({
    ...baseSubmissionPayload,
    session_id: session.id
  });

  if (saved.error && isUniqueViolationError(saved.error) && !previousSubmission?.id) {
    previousSubmission = await findPreviousSubmissionRow({
      assignmentId,
      sessionId: session.id,
      studentId
    });
    if (previousSubmission?.id) {
      saved = await saveSubmission({
        ...baseSubmissionPayload,
        session_id: session.id
      });
    }
  }

  if (saved.error && isMissingColumnError(saved.error)) {
    const message = toError(saved.error).message.toLowerCase();
    if (message.includes("segment_recordings")) {
      throw new Error(
        "구간별 제출을 쓰려면 Supabase submissions 테이블에 segment_recordings 컬럼이 필요합니다. DEPLOYMENT.md의 SQL을 실행해 주세요."
      );
    }
    if (assignment.sessions.length > 1) {
      throw new Error(
        "회차별 제출을 쓰려면 Supabase submissions 테이블에 session_id 컬럼이 필요합니다. DEPLOYMENT.md의 SQL을 실행해 주세요."
      );
    }
    saved = await saveSubmission(baseSubmissionPayload);
  }

  if (saved.error) {
    throw toError(saved.error, "구간 제출 저장에 실패했습니다. 다시 시도해 주세요.");
  }

  const studentData = asRow(studentRow);
  const classGroup = mapClass(asRow(studentData.classes));
  const student = mapStudent(studentData, new Map([[classGroup.id, classGroup]]));

  return mapSubmission(asRow(saved.data), new Map([[student.id, student]]), new Map([[assignment.id, assignment]]));
};

export const reviewSupabaseSubmission = async (submissionId: string, input: ReviewSubmissionInput) => {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from("submissions")
    .update({
      status: input.status,
      feedback: input.feedback?.trim() || null,
      score: typeof input.score === "number" && Number.isFinite(input.score) ? input.score : null,
      reviewed_at: new Date().toISOString()
    })
    .eq("id", submissionId)
    .select("*, students(*, classes(*)), assignments(*)")
    .single();

  if (error) {
    throw error;
  }

  const submissionData = asRow(data);
  const studentData = asRow(submissionData.students);
  const classGroup = mapClass(asRow(studentData.classes));
  const student = mapStudent(studentData, new Map([[classGroup.id, classGroup]]));

  return mapSubmission(submissionData, new Map([[student.id, student]]));
};

export const readSupabaseAudio = async (fileName: string) => {
  const supabase = getSupabaseAdmin();
  const safeFileName = path.basename(fileName);
  if (safeFileName !== fileName) {
    throw new Error("invalid file name");
  }

  const primaryLookup = await supabase
    .from("submissions")
    .select("*")
    .eq("audio_path", safeFileName)
    .maybeSingle();

  if (primaryLookup.error && !isMissingColumnError(primaryLookup.error)) {
    throw primaryLookup.error;
  }

  let submissionRow = primaryLookup.data ? asRow(primaryLookup.data) : null;
  let segmentMatch: SegmentRecording | undefined;

  if (!submissionRow) {
    const withSegments = await supabase
      .from("submissions")
      .select("*")
      .not("segment_recordings", "is", null)
      .limit(500);

    if (withSegments.error && !isMissingColumnError(withSegments.error)) {
      throw withSegments.error;
    }

    for (const row of withSegments.data ?? []) {
      const mapped = asRow(row);
      const match = normalizeSegmentRecordings(mapped.segment_recordings).find(
        (item) => item.audioFileName === safeFileName
      );
      if (match) {
        submissionRow = mapped;
        segmentMatch = match;
        break;
      }
    }
  }

  if (!submissionRow) {
    throw new Error("audio not found");
  }

  const { data, error } = await supabase.storage.from(RECORDINGS_BUCKET).download(safeFileName);
  if (error) {
    throw error;
  }

  return {
    buffer: Buffer.from(await data.arrayBuffer()),
    contentType:
      segmentMatch?.audioContentType ||
      getOptionalString(submissionRow, "audio_content_type") ||
      "audio/webm",
    submission: {
      studentId: getString(submissionRow, "student_id")
    }
  };
};
