import type { Announcement, StarAward, Store, Submission, Task, TaskProgram } from "@/shared/domain/types";
import type { ReadyProgramDefinition } from "@/shared/domain/ready-programs";
import type { ReadyProgramKey } from "@/shared/domain/types";
import type { StarAwardKind } from "@/shared/domain/star-awards";
import { ApiError, authFetch, mapAnnouncement, mapProgram, mapStarAward, mapSubmission, mapTask, mapUser, request } from "@/frontend/shared/api/client";
import { announceMutation } from "@/frontend/shared/api/data-cache";
import { mutationTopics } from "@/shared/domain/live-updates";
type ApiRow = Record<string, unknown>;
type ApiResponse<T> = { ok: boolean; message?: string } & T;
import { unpackProgramHistory, type PackedProgramHistory, type ProgramHistory, type PublicationHistoryItem } from "@/shared/domain/history";
export type { ProgramHistory, PublicationHistoryItem } from "@/shared/domain/history";

export type AdminDataset = Exclude<keyof Store, "programProgress" | "programModules" | "passedTasks" | "nextLevel">;
const datasetLoaders: { [K in AdminDataset]: () => Promise<Store[K]> } = {
  tasks: async () => (await request<ApiResponse<{ tasks: ApiRow[] }>>("/api/tasks")).tasks.map(mapTask),
  users: async () => (await request<ApiResponse<{ users: ApiRow[] }>>("/api/users")).users.map(mapUser),
  submissions: async () => (await request<ApiResponse<{ submissions: ApiRow[] }>>("/api/submissions")).submissions.map(mapSubmission),
  announcements: async () => (await request<ApiResponse<{ announcements: ApiRow[] }>>("/api/announcements")).announcements.map(mapAnnouncement),
  starAwards: async () => (await request<ApiResponse<{ awards: ApiRow[] }>>("/api/stars")).awards.map(mapStarAward),
  programs: async () => (await request<ApiResponse<{ programs: ApiRow[] }>>("/api/programs")).programs.map(mapProgram),
};
export async function loadAdminData(keys: readonly AdminDataset[]): Promise<Partial<Store>> {
  const entries = await Promise.all([...new Set(keys)].map(async (key) => [key, await datasetLoaders[key]()]));
  return Object.fromEntries(entries);
}
export type MentorCounts = { pending: number; accepted: number; requests: number };
export async function loadMentorCounts(): Promise<MentorCounts> {
  return (await request<ApiResponse<{ counts: MentorCounts }>>("/api/submissions?summary=1")).counts;
}
export async function loadAdminProgramHistory(): Promise<ProgramHistory[]> {
  const response = await request<ApiResponse<{ programs?: ProgramHistory[]; packed?: PackedProgramHistory }>>("/api/programs/history?packed=1");
  return response.packed ? unpackProgramHistory(response.packed) : response.programs || [];
}
export async function loadAdminPublicationHistory(): Promise<PublicationHistoryItem[]> {
  const response = await request<ApiResponse<{ history: PublicationHistoryItem[] }>>("/api/publication-history");
  return response.history || [];
}
type AdminTaskInput = Omit<Pick<Task, "title" | "description" | "maxPoints" | "deadlineAt" | "resourceUrl">, "resourceUrl"> & { resourceUrl?: string | null; level?: number; voiceAnswer?: boolean };
type AdminTaskPatch = Partial<Omit<Pick<Task, "title" | "description" | "maxPoints" | "deadlineAt" | "resourceUrl" | "isActive" | "isPinned">, "resourceUrl"> & { resourceUrl?: string | null; level?: number; voiceAnswer?: boolean }>;
export async function createAdminTask(input: AdminTaskInput): Promise<Task> {
  const response = await request<ApiResponse<{ task: ApiRow }>>("/api/tasks", { method: "POST", body: JSON.stringify(input) }); return mapTask(response.task);
}
export async function updateAdminTask(id: string, input: AdminTaskPatch): Promise<Task> {
  const response = await request<ApiResponse<{ task: ApiRow }>>("/api/tasks/" + id, { method: "PATCH", body: JSON.stringify(input) }); return mapTask(response.task);
}
export async function deleteAdminTask(id: string): Promise<boolean> { const response = await request<ApiResponse<{ storageCleanupWarning?: boolean }>>("/api/tasks/" + id, { method: "DELETE" }); return Boolean(response.storageCleanupWarning); }
export async function recordMentorCompletion(input: { taskId: string; memberId: string; points: number; comment: string }): Promise<Submission> {
  const response = await request<ApiResponse<{ submission: ApiRow }>>("/api/submissions/mentor", { method: "POST", body: JSON.stringify(input) }); return mapSubmission(response.submission);
}
export async function reviewAdminSubmission(id: string, input: { status: "accepted" | "revision"; points: number; comment: string; expectedVersion: number }): Promise<Submission> {
  const response = await request<ApiResponse<{ submission: ApiRow }>>("/api/submissions/" + id + "/review", { method: "PATCH", body: JSON.stringify(input) }); return mapSubmission(response.submission);
}
type AdminAnnouncementInput = Omit<Pick<Announcement, "title" | "content" | "resourceUrl">, "resourceUrl"> & { resourceUrl?: string | null };
type AdminAnnouncementPatch = Partial<Omit<Pick<Announcement, "title" | "content" | "resourceUrl" | "isActive" | "isPinned">, "resourceUrl"> & { resourceUrl?: string | null }>;
export async function createAdminAnnouncement(input: AdminAnnouncementInput): Promise<Announcement> { const response = await request<ApiResponse<{ announcement: ApiRow }>>("/api/announcements", { method: "POST", body: JSON.stringify(input) }); return mapAnnouncement(response.announcement); }
export async function updateAdminAnnouncement(id: string, input: AdminAnnouncementPatch): Promise<Announcement> { const response = await request<ApiResponse<{ announcement: ApiRow }>>("/api/announcements/" + id, { method: "PATCH", body: JSON.stringify(input) }); return mapAnnouncement(response.announcement); }
export async function deleteAdminAnnouncement(id: string) { await request<ApiResponse<Record<string, never>>>("/api/announcements/" + id, { method: "DELETE" }); }
// telegramQueued: messages queued for participants (-1 when queueing failed), only when notifyTelegram was asked.
export async function saveAdminAnnouncementWithPhotos(input: AdminAnnouncementInput & { files: File[]; keepPhotoIds?: string[]; id?: string; notifyTelegram?: boolean }): Promise<{ announcement: Announcement; telegramQueued?: number }> {
  const url = input.id ? `/api/announcements/${encodeURIComponent(input.id)}` : "/api/announcements";
  const form = new FormData();
  form.set("title", input.title); form.set("content", input.content); form.set("resourceUrl", input.resourceUrl || "");
  if (input.keepPhotoIds) form.set("keepPhotoIds", JSON.stringify(input.keepPhotoIds));
  if (input.notifyTelegram) form.set("notifyTelegram", "true");
  for (const file of input.files) form.append("photos", file, file.name);
  const response = await authFetch(url, { method: input.id ? "PATCH" : "POST", body: form }, 90_000);
  const body = await response.json().catch(() => ({})) as ApiResponse<{ announcement?: ApiRow; telegramQueued?: number }>;
  if (!response.ok || !body.announcement) throw new ApiError(body.message || "Не удалось сохранить объявление с фотографиями.", response.status);
  announceMutation(mutationTopics(url, input.id ? "PATCH" : "POST"));
  return { announcement: mapAnnouncement(body.announcement), telegramQueued: typeof body.telegramQueued === "number" ? body.telegramQueued : undefined };
}
export type TaskNudgeState = { reachable: number; unreachable: number; queued: number; lastSentAt: string | null; nextAllowedAt: string | null };
export async function loadTaskNudge(taskId: string): Promise<TaskNudgeState> { const response = await request<ApiResponse<{ nudge: TaskNudgeState }>>(`/api/tasks/${encodeURIComponent(taskId)}/nudge`, { cache: "no-store" }); return response.nudge; }
export async function sendTaskNudge(taskId: string): Promise<TaskNudgeState> { const response = await request<ApiResponse<{ nudge: TaskNudgeState }>>(`/api/tasks/${encodeURIComponent(taskId)}/nudge`, { method: "POST" }); return response.nudge; }
export async function createAdminStarAward(input: { userId: string; kind: StarAwardKind; comment: string }): Promise<StarAward> { const response = await request<ApiResponse<{ award: ApiRow }>>("/api/stars", { method: "POST", body: JSON.stringify(input) }); return mapStarAward(response.award); }
export async function deleteAdminStarAward(id: string) { await request<ApiResponse<Record<string, never>>>("/api/stars/" + id, { method: "DELETE" }); }
export type ProgramCreateInput = { title: string; deadlineHours: number; level?: number; tasks: Array<{ title: string; description: string; maxPoints: number; resourceUrl?: string | null }> };
export async function createAdminProgram(input: ProgramCreateInput): Promise<{ program: TaskProgram; tasks: Task[] }> {
  const response = await request<ApiResponse<{ program: ApiRow; tasks: ApiRow[] }>>("/api/programs", { method: "POST", body: JSON.stringify(input) });
  return { program: mapProgram(response.program), tasks: response.tasks.map(mapTask) };
}
export async function updateAdminProgram(id: string, input: { title?: string; deadlineHours?: number; isActive?: boolean; isPinned?: boolean; level?: number }): Promise<TaskProgram> {
  const response = await request<ApiResponse<{ program: ApiRow }>>("/api/programs/" + id, { method: "PATCH", body: JSON.stringify(input) }); return mapProgram(response.program);
}
export async function addProgramGame(programId: string, kind: string): Promise<{ task: Task; reopened: number }> {
  const response = await request<ApiResponse<{ task: ApiRow; reopened?: number }>>(`/api/programs/${encodeURIComponent(programId)}/games`, { method: "POST", body: JSON.stringify({ kind }) });
  return { task: mapTask(response.task), reopened: Number(response.reopened || 0) };
}
/** A new normal step at the end of a running program; `reopened` counts participants who get it after finishing. */
export async function addProgramStep(programId: string, input: { title: string; description: string; resourceUrl: string | null; maxPoints: number }): Promise<{ task: Task; reopened: number }> {
  const response = await request<ApiResponse<{ task: ApiRow; reopened?: number }>>(`/api/programs/${encodeURIComponent(programId)}/steps`, { method: "POST", body: JSON.stringify(input) });
  return { task: mapTask(response.task), reopened: Number(response.reopened || 0) };
}
export async function reorderProgramSteps(programId: string, taskIds: string[]) {
  await request<ApiResponse<{ saved: boolean }>>(`/api/programs/${encodeURIComponent(programId)}/order`, { method: "PUT", body: JSON.stringify({ taskIds }) });
}
/** The team leader's order: every program of the team (hidden ones and all levels), first one first. */
export async function saveProgramOrder(programIds: string[]) {
  await request<ApiResponse<{ saved: boolean }>>("/api/programs/order", { method: "PUT", body: JSON.stringify({ programIds }) });
}
export async function deleteAdminProgram(id: string): Promise<boolean> { const response = await request<ApiResponse<{ storageCleanupWarning?: boolean }>>("/api/programs/" + id, { method: "DELETE" }); return Boolean(response.storageCleanupWarning); }
export type ReadyProgramStatus = Omit<ReadyProgramDefinition, "tasks"> & { published: boolean; publishedProgramId?: string; publishedActive?: boolean; publishedPinned?: boolean; publishedPinnedAt?: string; publishedCreatedAt?: string; canManage?: boolean };
export async function loadReadyPrograms(): Promise<ReadyProgramStatus[]> {
  const response = await request<ApiResponse<{ readyPrograms: ReadyProgramStatus[] }>>("/api/ready-programs");
  return response.readyPrograms || [];
}
export async function publishReadyProgram(key: ReadyProgramKey): Promise<{ program: TaskProgram; tasks: Task[]; alreadyPublished: boolean }> {
  const response = await request<ApiResponse<{ program: ApiRow; tasks: ApiRow[]; alreadyPublished?: boolean }>>("/api/ready-programs", { method: "POST", body: JSON.stringify({ key }) });
  return { program: mapProgram(response.program), tasks: response.tasks.map(mapTask), alreadyPublished: Boolean(response.alreadyPublished) };
}

/** The full answer and comment of one work (the mentor's list carries accepted works without texts). */
export async function loadSubmissionTexts(id: string): Promise<{ answerText: string; comment: string }> {
  const body = await request<{ answerText?: string; comment?: string }>(`/api/submissions/${encodeURIComponent(id)}/answer`, { cache: "no-store" });
  return { answerText: body.answerText || "", comment: body.comment || "" };
}
