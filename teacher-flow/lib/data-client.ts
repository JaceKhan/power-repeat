import type { ActionItem, ActionStatus, Category } from "@/lib/types";

/** Client-safe helper (no node:fs). Mirrors server formatDeadline. */
export const formatDeadline = (action: ActionItem) => {
  if (action.deadlineKind === "date") {
    return action.deadlineDate || "날짜 미정";
  }
  return action.deadlineKind;
};

export const categoryClass = (category: Category) => {
  switch (category) {
    case "이벤트/특강":
      return "cat-event";
    case "학생관리":
      return "cat-student";
    case "학부모소통":
      return "cat-parent";
    case "수업관리":
      return "cat-class";
    case "홍보/성과":
      return "cat-promo";
    default:
      return "cat-student";
  }
};

export const statusClass = (status: ActionStatus) => {
  switch (status) {
    case "진행중":
      return "st-doing";
    case "예정":
      return "st-plan";
    case "완료":
      return "st-done";
    case "보류":
      return "st-hold";
    default:
      return "st-plan";
  }
};
