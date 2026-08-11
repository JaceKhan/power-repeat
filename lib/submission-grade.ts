/** Segment-homework grading: all done → A, partial → B, none → 미제출 (no row). */

export type SegmentRecording = {
  segmentIndex: number;
  segmentId: string;
  audioFileName: string;
  audioUrl: string;
  audioContentType: string;
  durationSec: number;
  submittedAt: string;
};

export const gradeFromSegmentProgress = (
  completedCount: number,
  totalCount: number
): "A" | "B" | null => {
  const total = Math.max(0, Math.round(totalCount));
  const completed = Math.max(0, Math.round(completedCount));
  if (total <= 0 || completed <= 0) {
    return null;
  }
  if (completed >= total) {
    return "A";
  }
  return "B";
};

export const normalizeSegmentRecordings = (value: unknown): SegmentRecording[] => {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .map((item) => {
      if (!item || typeof item !== "object") {
        return null;
      }
      const row = item as Record<string, unknown>;
      const audioFileName = typeof row.audioFileName === "string" ? row.audioFileName : "";
      const audioUrl =
        typeof row.audioUrl === "string" && row.audioUrl
          ? row.audioUrl
          : audioFileName
            ? `/api/audio/${audioFileName}`
            : "";
      if (!audioFileName || !audioUrl) {
        return null;
      }
      return {
        segmentIndex: Number(row.segmentIndex) || 0,
        segmentId: typeof row.segmentId === "string" ? row.segmentId : `segment-${row.segmentIndex}`,
        audioFileName,
        audioUrl,
        audioContentType:
          typeof row.audioContentType === "string" && row.audioContentType
            ? row.audioContentType
            : "audio/webm",
        durationSec: Math.max(Number(row.durationSec) || 1, 1),
        submittedAt:
          typeof row.submittedAt === "string" && row.submittedAt
            ? row.submittedAt
            : new Date().toISOString()
      } satisfies SegmentRecording;
    })
    .filter((item): item is SegmentRecording => Boolean(item))
    .sort((left, right) => left.segmentIndex - right.segmentIndex);
};

export const upsertSegmentRecordingList = (
  current: SegmentRecording[],
  next: SegmentRecording
) => {
  const without = current.filter(
    (item) => item.segmentId !== next.segmentId && item.segmentIndex !== next.segmentIndex
  );
  return [...without, next].sort((left, right) => left.segmentIndex - right.segmentIndex);
};
