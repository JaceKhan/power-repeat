import { createHmac, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import type { NextResponse } from "next/server";
import type { SessionUser } from "@/lib/types";

export const SESSION_COOKIE_NAME = "teacher-flow-session";
const SESSION_MAX_AGE_SEC = 60 * 60 * 12;
const AUTH_SECRET = process.env.TEACHER_FLOW_AUTH_SECRET || "teacher-flow-dev-secret";

type DemoUser = SessionUser & { password: string };

type SessionPayload = {
  user: SessionUser;
  expiresAt: number;
};

const demoUsers: DemoUser[] = [
  {
    id: "t-director",
    email: "director",
    password: "flow1234",
    name: "원장",
    role: "원장"
  },
  {
    id: "t-jamie",
    email: "jamie",
    password: "flow1234",
    name: "Jamie",
    role: "선생님"
  },
  {
    id: "t-jessica",
    email: "jessica",
    password: "flow1234",
    name: "Jessica",
    role: "Native"
  },
  {
    id: "t-songgu",
    email: "songgu",
    password: "flow1234",
    name: "송구",
    role: "선생님"
  }
];

const toPublic = (user: DemoUser): SessionUser => ({
  id: user.id,
  email: user.email,
  name: user.name,
  role: user.role
});

const encode = (value: string) => Buffer.from(value).toString("base64url");
const decode = (value: string) => Buffer.from(value, "base64url").toString("utf8");
const sign = (value: string) => createHmac("sha256", AUTH_SECRET).update(value).digest("base64url");

const safeEqual = (left: string, right: string) => {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
};

export const listTeachers = (): SessionUser[] => demoUsers.map(toPublic);

export const authenticateTeacher = (email: string, password: string) => {
  const normalized = email.trim().toLowerCase();
  const user = demoUsers.find(
    (item) =>
      (item.email.toLowerCase() === normalized || item.name.toLowerCase() === normalized) &&
      item.password === password
  );
  return user ? toPublic(user) : null;
};

export const createSessionToken = (user: SessionUser) => {
  const payload: SessionPayload = {
    user,
    expiresAt: Date.now() + SESSION_MAX_AGE_SEC * 1000
  };
  const encoded = encode(JSON.stringify(payload));
  return `${encoded}.${sign(encoded)}`;
};

export const verifySessionToken = (token?: string) => {
  if (!token) return null;
  const [encoded, signature] = token.split(".");
  if (!encoded || !signature || !safeEqual(sign(encoded), signature)) return null;
  try {
    const payload = JSON.parse(decode(encoded)) as SessionPayload;
    if (payload.expiresAt < Date.now()) return null;
    return payload.user;
  } catch {
    return null;
  }
};

export const getCurrentUser = async () => {
  const store = await cookies();
  return verifySessionToken(store.get(SESSION_COOKIE_NAME)?.value);
};

export const setSessionCookie = (response: NextResponse, user: SessionUser) => {
  response.cookies.set(SESSION_COOKIE_NAME, createSessionToken(user), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_MAX_AGE_SEC
  });
};

export const clearSessionCookie = (response: NextResponse) => {
  response.cookies.set(SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0
  });
};
