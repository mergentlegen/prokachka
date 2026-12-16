import type { AdminDataset } from "@/frontend/shared/api/admin-client";
import type { AuthUser } from "@/shared/domain/types";

export type AdminSection = "dashboard" | "tasks" | "programs" | "review" | "history" | "feedback" | "requests" | "announcements" | "stars" | "network" | "welcome-video" | "reviews";

export const sectionDatasets: Record<AdminSection, readonly AdminDataset[]> = {
  dashboard: ["users", "tasks", "submissions"],
  tasks: ["tasks", "submissions", "programs", "users"],
  programs: ["programs", "tasks"],
  review: ["users", "tasks", "submissions"],
  history: ["users", "tasks", "submissions"],
  feedback: ["submissions", "users", "tasks"],
  requests: ["users"],
  announcements: ["announcements", "users"],
  stars: ["users", "starAwards"],
  network: [],
  "welcome-video": [],
  reviews: [],
};

type SectionViewer = Pick<AuthUser, "role" | "canPublishTasks" | "canReview">;

/** Whether this mentor sees the section in the menu (and may open it from the address bar). */
export function adminSectionAllowed(section: AdminSection, viewer: SectionViewer) {
  const canPublish = viewer.role === "admin" || Boolean(viewer.canPublishTasks);
  const canReview = viewer.role === "admin" || Boolean(viewer.canReview);
  if (section === "tasks" || section === "programs" || section === "announcements" || section === "welcome-video") return canPublish;
  if (section === "review" || section === "feedback" || section === "history" || section === "stars" || section === "requests") return canReview;
  return true;
}

/** Reads a section name from the address; anything unknown or closed to this mentor is ignored. */
export function adminSectionFromPage(value: string | null, viewer: SectionViewer): AdminSection | null {
  const section = (Object.keys(sectionDatasets) as AdminSection[]).find((item) => item === value);
  return section && adminSectionAllowed(section, viewer) ? section : null;
}

/** Whether this person may open the mentor panel at all. */
export function hasMentorAccess(user?: SectionViewer | null) {
  return Boolean(user && (user.role === "admin" || user.canReview || user.canPublishTasks));
}

/** Menu order and names; «Заявки» is added after them for reviewers. */
export const ADMIN_MENU_SECTIONS: ReadonlyArray<readonly [AdminSection, string]> = [
  ["dashboard", "Обзор"], ["review", "Проверка работ"], ["feedback", "Обратная связь"], ["tasks", "Задания"], ["programs", "Программы"],
  ["announcements", "Объявления"], ["stars", "Звёзды"], ["network", "Структура сети"], ["history", "История проверок"], ["reviews", "Отзывы"], ["welcome-video", "Приветственное видео"],
];

/** The heading above the open section. */
export function adminSectionTitle(section: AdminSection, name?: string) {
  if (section === "dashboard") return `Добрый день, ${name || "наставник"}`;
  if (section === "requests") return "Заявки в команду";
  return ADMIN_MENU_SECTIONS.find(([id]) => id === section)?.[1] ?? "";
}
