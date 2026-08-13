import { createHmac, timingSafeEqual } from "node:crypto";

const AUTH_SECRET = process.env.AUTH_SECRET || "power-repeat-development-secret";
const TICKET_TTL_MS = 15 * 60 * 1000;

type UploadTicketPayload = {
  studentId: string;
  audioFileName: string;
  expiresAt: number;
};

const sign = (value: string) => createHmac("sha256", AUTH_SECRET).update(value).digest("base64url");

const safeEqual = (left: string, right: string) => {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
};

export const createUploadTicket = (studentId: string, audioFileName: string) => {
  const payload: UploadTicketPayload = {
    studentId,
    audioFileName,
    expiresAt: Date.now() + TICKET_TTL_MS
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${encoded}.${sign(encoded)}`;
};

export const verifyUploadTicket = (ticket: string, studentId: string, audioFileName: string) => {
  const [encoded, signature] = ticket.split(".");
  if (!encoded || !signature || !safeEqual(sign(encoded), signature)) {
    return false;
  }

  try {
    const payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as UploadTicketPayload;
    if (payload.expiresAt < Date.now()) {
      return false;
    }
    return payload.studentId === studentId && payload.audioFileName === audioFileName;
  } catch {
    return false;
  }
};
