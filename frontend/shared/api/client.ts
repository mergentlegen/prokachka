import type { Announcement, AnnouncementPhoto, AuthUser, NetworkMember, ProgramModule, RankEntry, StarAward, Submission, Store, Task, TaskAttachment, TaskProgram, User } from "@/shared/domain/types";
import type { TaskVideoSummary } from "@/shared/domain/task-video";
import type { LevelPreview } from "@/shared/domain/levels";
import { isReadyProgramKey, isTaskInteractiveKind } from "@/shared/domain/types";
import { mutationTopics, resourceTopics, userScope } from "@/shared/domain/live-updates";
import { announceMutation, dataCache, localChangeEvent } from "@/frontend/shared/api/data-cache";
import { ScopeChangedError } from "@/frontend/shared/lib/query-cache";
import { starAwardOption } from "@/shared/domain/star-awards";

type ApiRow = Record<string, unknown>;
type ApiResponse<T> = { ok: boolean; message?: string } & T;
const devSessionStorageKey = "incruises_dev_session";
function devSessionToken() { if (typeof window === "undefined") return ""; return window.sessionStorage.getItem(devSessionStorageKey) || ""; }
const apiTimeoutMs = 15000;
function fetchWithTimeout(input: RequestInfo | URL, init: RequestInit, timeoutMs = apiTimeoutMs) {
  if (typeof window === "undefined") return fetch(input, init);
  const controller = new AbortController(); const timeoutId = window.setTimeout(() => controller.abort(), timeoutMs);
  return fetch(input, { ...init, signal: controller.signal }).finally(() => window.clearTimeout(timeoutId));
}
export function authFetch(input: RequestInfo | URL, init?: RequestInit, timeoutMs?: number) {
  const token = devSessionToken();
  return fetchWithTimeout(input, { ...init, cache: init?.cache || "no-store", headers: { ...(token ? { "x-incruises-dev-session": token } : {}), ...(init?.headers || {}) } }, timeoutMs);
}
export function clearDevSession() { dataCache.activate(""); if (typeof window !== "undefined") { window.sessionStorage.removeItem(devSessionStorageKey); window.localStorage.removeItem(devSessionStorageKey); } }export function saveDevSession(value: unknown) {
  if (typeof window !== "undefined" && typeof value === "string" && value.length > 0) {
    window.sessionStorage.setItem(devSessionStorageKey, value);
  }
}
let sessionRequest: { epoch: number; promise: Promise<AuthUser> } | undefined;
export function refreshAuthSession(): Promise<AuthUser> {
  const epoch = dataCache.epoch;
  if (sessionRequest?.epoch === epoch) return sessionRequest.promise;
  const promise = (async () => {
    const response = await authFetch("/api/auth/session");
    const body = await response.json().catch(() => ({})) as ApiResponse<{ user?: AuthUser; session?: string; devAuthMode?: boolean }>;
    if (epoch !== dataCache.epoch) throw new ScopeChangedError();
    if (!response.ok || !body.user) {
      if (response.status === 401) dataCache.activate("");
      throw new ApiError(typeof body.message === "string" ? body.message : "Сессия не найдена.", response.status);
    }
    dataCache.activate(userScope(body.user));
    if (body.devAuthMode === true) saveDevSession(body.session);
    return body.user;
  })().finally(() => { if (sessionRequest?.promise === promise) sessionRequest = undefined; });
  sessionRequest = { epoch, promise };
  return promise;
}
/**
 * Ends the session on the server: the session cookie can only be removed by its answer. false when the server
 * could not be reached — the person is still signed in on this device and must be told, not sent to the start page.
 */
export async function signOut(): Promise<boolean> {
  try {
    const response = await authFetch("/api/auth/logout", { method: "POST" });
    if (!response.ok) return false;
  } catch { return false; }
  clearDevSession();
  return true;
}
export const SIGN_OUT_FAILED = "Не удалось выйти из аккаунта: нет связи с сервером. Проверьте интернет и попробуйте ещё раз.";
export class ApiError extends Error {
  constructor(message: string, public status: number) { super(message); }
}
export function openLiveStream(signal: AbortSignal) {
  const token = devSessionToken();
  return fetch("/api/events", { signal, cache: "no-store", headers: token ? { "x-incruises-dev-session": token } : {} });
}
export async function request<T>(input: RequestInfo | URL, init?: RequestInit): Promise<T> {
  const url = String(input);
  const method = (init?.method || "GET").toUpperCase();
  const fetcher = async () => {
    const response = await authFetch(input, { ...init, headers: { "Content-Type": "application/json", ...(init?.headers || {}) } });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (response.status === 401 && typeof window !== "undefined") {
        dataCache.activate("");
        window.dispatchEvent(new CustomEvent(localChangeEvent, { detail: ["session"] }));
      }
      throw new ApiError(typeof body.message === "string" ? body.message : response.status >= 500 ? "Сервер временно недоступен. Попробуйте ещё раз через минуту." : "Не удалось выполнить запрос.", response.status);
    }
    return body as T;
  };
  if (typeof window !== "undefined" && method === "GET" && init?.cache !== "no-store" && resourceTopics(url).length) return dataCache.read(url, fetcher);
  const body = await fetcher();
  if (method !== "GET") announceMutation(mutationTopics(url, method));
  return body;
}
export async function uploadTaskAttachment(taskId: string, file: File): Promise<TaskAttachment> {
  const form = new FormData(); form.set("file", file);
  const url = `/api/tasks/${encodeURIComponent(taskId)}/attachments`;
  const response = await authFetch(url, { method: "POST", body: form });
  const body = await response.json().catch(() => ({})) as ApiResponse<{ attachment?: ApiRow }>;
  if (!response.ok || !body.attachment) throw new ApiError(typeof body.message === "string" ? body.message : "Не удалось загрузить PDF.", response.status);
  announceMutation(mutationTopics(url, "POST"));
  return mapTaskAttachment(body.attachment);
}
export async function deleteTaskAttachment(taskId: string, attachmentId: string): Promise<boolean> {
  const url = `/api/tasks/${encodeURIComponent(taskId)}/attachments/${encodeURIComponent(attachmentId)}`;
  const response = await request<ApiResponse<{ storageCleanupWarning?: boolean }>>(url, { method: "DELETE" });
  return Boolean(response.storageCleanupWarning);
}
/** Direct same-origin PDF link: the session cookie authorizes it, and the last segment gives the tab and "Save as" the real file name. */
export function taskAttachmentUrl(taskId: string, file: Pick<TaskAttachment, "id" | "fileName">, options: { download?: boolean } = {}) {
  const base = file.fileName.replace(/\.pdf$/i, "").replace(/[\u0000-\u001f\u007f/\\?#%"<>|*:]+/g, "_").replace(/^[\s._-]+|[\s._-]+$/g, "").slice(0, 120) || "document";
  const path = `/api/tasks/${encodeURIComponent(taskId)}/attachments/${encodeURIComponent(file.id)}/${encodeURIComponent(`${base}.pdf`)}`;
  return options.download ? `${path}?download=1` : path;
}
/** Fire-and-forget: lets the server remind the participant an hour later if no work is sent. */
export function recordTaskLinkOpen(taskId: string) {
  void authFetch(`/api/tasks/${encodeURIComponent(taskId)}/link-opened`, { method: "POST", keepalive: true }).catch(() => undefined);
}
export function mapTaskAttachment(row: ApiRow): TaskAttachment {
  // The task list sends camelCase (fileName, sizeBytes), the upload answer sends snake_case (file_name, size_bytes).
  const name = row.file_name ?? row.fileName, size = row.size_bytes ?? row.sizeBytes, created = row.created_at ?? row.createdAt;
  return { id: String(row.id), fileName: String(name || "document.pdf"), contentType: "application/pdf", sizeBytes: Number(size || 0), createdAt: String(created || new Date().toISOString()) };
}
function mapTaskVideo(value: unknown): TaskVideoSummary | undefined {
  if (!value || typeof value !== "object") return undefined;
  const row = value as Record<string, unknown>;
  if (row.status !== "processing" && row.status !== "ready" && row.status !== "failed") return undefined;
  return { status: row.status, playable: row.playable === true, durationSeconds: typeof row.duration_seconds === "number" ? row.duration_seconds : typeof row.durationSeconds === "number" ? row.durationSeconds : undefined, error: typeof row.error === "string" ? row.error : undefined };
}
export function mapProgramModule(row: ApiRow): ProgramModule {
  const steps: ApiRow[] = Array.isArray(row.steps) ? row.steps : [];
  return {
    id: String(row.id), title: String(row.title || ""), status: row.status === "completed" || row.status === "locked" ? row.status : "active",
    currentTaskId: row.current_task_id ? String(row.current_task_id) : undefined, completedAt: row.completed_at ? String(row.completed_at) : undefined,
    steps: steps.map((step) => ({
      id: String(step.id), number: Number(step.number || 0), title: String(step.title || ""), maxPoints: Number(step.max_points || 0),
      interactiveKind: isTaskInteractiveKind(step.interactive_kind) ? step.interactive_kind : undefined,
      description: typeof step.description === "string" ? step.description : undefined, resourceUrl: step.resource_url ? String(step.resource_url) : undefined,
    })),
  };
}
export function mapTask(row: ApiRow): Task {
  return { id: String(row.id), title: String(row.title || ""), description: String(row.description || ""), maxPoints: Number(row.max_points || 0),
    feedOrder: typeof row.feed_order === "number" && Number.isFinite(row.feed_order) ? row.feed_order : undefined,
    video: mapTaskVideo(row.video),
    quiz: row.quiz && typeof row.quiz === "object" && Number((row.quiz as Record<string, unknown>).questions) > 0 ? { questions: Number((row.quiz as Record<string, unknown>).questions) } : undefined,
    deadlineAt: row.deadline_at ? String(row.deadline_at) : undefined, isActive: Boolean(row.is_active), isPinned: Boolean(row.is_pinned), pinnedAt: row.pinned_at ? String(row.pinned_at) : undefined, teamId: row.team_id ? String(row.team_id) : undefined,
    publicationType: row.publication_type === "sequential" || row.publication_type === "evergreen" ? row.publication_type : "fixed",
    programId: row.program_id ? String(row.program_id) : undefined, position: row.position ? Number(row.position) : undefined,
    programTitle: row.program_title ? String(row.program_title) : undefined, programSteps: typeof row.program_steps === "number" && row.program_steps > 0 ? row.program_steps : undefined,
    deadlineHours: row.deadline_hours ? Number(row.deadline_hours) : undefined, unlockedAt: row.unlocked_at ? String(row.unlocked_at) : undefined,
    resourceUrl: row.resource_url ? String(row.resource_url) : undefined,
    dueAt: row.due_at ? String(row.due_at) : undefined, createdAt: String(row.created_at || new Date().toISOString()),
    publisherId: row.publisher_id ? String(row.publisher_id) : undefined,
    interactiveKind: isTaskInteractiveKind(row.interactive_kind) ? row.interactive_kind : undefined,
    updatedAt: String(row.updated_at || row.created_at || new Date().toISOString()),
    attachments: Array.isArray(row.attachments) ? row.attachments.filter((item): item is ApiRow => Boolean(item && typeof item === "object")).map(mapTaskAttachment) : [],
    ...(Number(row.level) > 1 ? { level: Number(row.level) } : {}), ...(row.voice_answer === true ? { voiceAnswer: true } : {}) };
}
export function mapProgram(row: ApiRow): TaskProgram {
  return { id: String(row.id), teamId: String(row.team_id), title: String(row.title || ""), deadlineHours: Number(row.deadline_hours || 72), isActive: Boolean(row.is_active), isPinned: Boolean(row.is_pinned), pinnedAt: row.pinned_at ? String(row.pinned_at) : undefined, publisherId: row.publisher_id ? String(row.publisher_id) : undefined, audienceRootId: row.audience_root_id ? String(row.audience_root_id) : undefined, templateKey: isReadyProgramKey(row.template_key) ? row.template_key : undefined, createdAt: String(row.created_at || new Date().toISOString()), updatedAt: String(row.updated_at || row.created_at || new Date().toISOString()), ...(Number(row.level) > 1 ? { level: Number(row.level) } : {}), ...(Number.isInteger(row.position) ? { position: Number(row.position) } : {}) };
}
export function mapAnnouncement(row: ApiRow): Announcement {
  const photos: AnnouncementPhoto[] = Array.isArray(row.photos) ? row.photos.filter((photo): photo is ApiRow => Boolean(photo && typeof photo === "object" && !Array.isArray(photo)))
    .filter((photo) => typeof photo.id === "string" && typeof photo.url === "string" && typeof photo.thumbnailUrl === "string")
    .map((photo) => ({ id: String(photo.id), url: String(photo.url), thumbnailUrl: String(photo.thumbnailUrl), width: Number(photo.width) || 1, height: Number(photo.height) || 1 })) : [];
  return { id: String(row.id), teamId: String(row.team_id), authorId: row.author_id ? String(row.author_id) : undefined, authorName: row.author_name ? String(row.author_name) : undefined, authorAvatarUrl: row.author_avatar_url ? String(row.author_avatar_url) : undefined, title: String(row.title || ""), content: String(row.content || ""), resourceUrl: row.resource_url ? String(row.resource_url) : undefined, photos, isActive: Boolean(row.is_active), isPinned: Boolean(row.is_pinned), pinnedAt: row.pinned_at ? String(row.pinned_at) : undefined, createdAt: String(row.created_at || new Date().toISOString()), updatedAt: String(row.updated_at || row.created_at || new Date().toISOString()) };
}
export function mapStarAward(row: ApiRow): StarAward {
  const mentor = Array.isArray(row.mentor) ? row.mentor[0] : row.mentor;
  return {
    id: String(row.id), userId: String(row.user_id), teamId: String(row.team_id),
    mentorId: row.mentor_id ? String(row.mentor_id) : undefined,
    mentorName: mentor && typeof mentor === "object" && "name" in mentor ? String(mentor.name || "") : undefined,
    kind: starAwardOption(row.award_kind)?.kind,
    stars: Number(row.stars || 0), comment: String(row.comment || ""), createdAt: String(row.created_at || new Date().toISOString()),
  };
}
export function mapUser(row: ApiRow): User { return { id: String(row.id), name: String(row.name || ""), firstName: row.first_name ? String(row.first_name) : row.firstName ? String(row.firstName) : undefined, lastName: row.last_name ? String(row.last_name) : row.lastName ? String(row.lastName) : undefined, avatarUrl: row.avatar_url ? String(row.avatar_url) : row.avatarUrl ? String(row.avatarUrl) : undefined, profileVersion: row.profile_updated_at ? String(row.profile_updated_at) : row.profileVersion ? String(row.profileVersion) : undefined, login: row.login ? String(row.login) : undefined, telegramId: row.telegram_id ? String(row.telegram_id) : undefined, role: row.role === "ceo" ? "ceo" : row.role === "admin" ? "admin" : "member", teamId: row.team_id ? String(row.team_id) : row.teamId ? String(row.teamId) : undefined, teamJoinedAt: row.team_joined_at ? String(row.team_joined_at) : row.teamJoinedAt ? String(row.teamJoinedAt) : undefined, parentUserId: row.parent_user_id ? String(row.parent_user_id) : row.parentUserId ? String(row.parentUserId) : undefined, canReview: Boolean(row.can_review ?? row.canReview), canPublishTasks: Boolean(row.can_publish_tasks ?? row.canPublishTasks), canInviteMembers: Boolean(row.can_invite_members ?? row.canInviteMembers), createdAt: String(row.created_at || row.createdAt || new Date().toISOString()), ...(Number(row.level) > 1 ? { level: Number(row.level) } : {}) }; }
export function mapNetworkMember(row: ApiRow): NetworkMember {
  const number = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : undefined;
  return { ...mapUser(row), points: number(row.points), stars: number(row.stars), recentSubmissions: number(row.recentSubmissions),
    lastSubmittedAt: typeof row.lastSubmittedAt === "string" ? row.lastSubmittedAt : undefined, hasTelegram: typeof row.hasTelegram === "boolean" ? row.hasTelegram : undefined, ...(Number(row.level) > 1 ? { level: Number(row.level) } : {}) };
}
export function mapSubmission(row: ApiRow): Submission { return { id: String(row.id), userId: String(row.user_id), taskId: String(row.task_id), taskTitle: String((Array.isArray(row.tasks) ? row.tasks[0] : row.tasks)?.title || ""), taskMaxPoints: (Array.isArray(row.tasks) ? row.tasks[0] : row.tasks)?.max_points, reviewVersion: Number(row.review_version || 0), status: row.status === "accepted" || row.status === "revision" ? row.status : "pending", interactiveCompleted: row.interactive_completed !== false, source: row.submission_source === "interactive" || row.submission_source === "mentor" || row.submission_source === "site" ? row.submission_source : "telegram", mediaType: row.media_type === "text" || row.media_type === "photo" || row.media_type === "video" || row.media_type === "document" || row.media_type === "voice" ? row.media_type : undefined, answerText: row.answer_text ? String(row.answer_text) : undefined, commentOmitted: row.comment_omitted === true, answerTruncated: row.answer_truncated === true ? true : undefined, quizScore: typeof row.quiz_score === "number" ? row.quiz_score : undefined, quizTotal: typeof row.quiz_total === "number" ? row.quiz_total : undefined, autoAccepted: row.auto_accepted === true ? true : undefined, points: Number(row.points || 0), comment: String(row.comment || ""), submittedAt: String(row.submitted_at || new Date().toISOString()), reviewedAt: row.reviewed_at ? String(row.reviewed_at) : undefined }; }

/** `level` is the participant's level; `levelUp` a new level whose congratulation was not shown yet. */
export type MemberData = { store: Store; ranking: RankEntry[]; starRanking: RankEntry[]; network: NetworkMember[]; level?: number; levelUp?: number | null };
export type MemberDataset = "tasks" | "submissions" | "ranking" | "announcements" | "stars" | "network";
export async function loadMemberData(userId: string, keys: readonly MemberDataset[] = ["tasks", "submissions", "ranking", "announcements", "stars", "network"]): Promise<MemberData> {
  const read = <T,>(key: MemberDataset, url: string, empty: T): Promise<T> => keys.includes(key)
    ? request<T>(url) : Promise.resolve(dataCache.peek<T>(url) ?? empty);
  const [tasksResponse, submissionsResponse, rankingResponse, announcementsResponse, starsResponse, networkResponse] = await Promise.all([
    read("tasks", "/api/tasks?view=member", { tasks: [] as ApiRow[], programs: [] as ApiRow[], passedTasks: [] as ApiRow[] }), read("submissions", "/api/submissions?userId=" + encodeURIComponent(userId), { submissions: [] as ApiRow[] }),
    read("ranking", "/api/ranking", { ranking: [] as RankEntry[], starRanking: [] as RankEntry[], level: undefined as number | undefined, levelUp: null as number | null }), read("announcements", "/api/announcements", { announcements: [] as ApiRow[] }), read("stars", "/api/stars", { awards: [] as ApiRow[] }), read("network", "/api/network", { users: [] as ApiRow[] }),
  ]);
  return { store: { tasks: tasksResponse.tasks.map(mapTask), programModules: (tasksResponse.programs || []).map(mapProgramModule), passedTasks: (tasksResponse.passedTasks || []).map(mapTask), nextLevel: mapLevelPreview((tasksResponse as { nextLevel?: unknown }).nextLevel), users: [], programs: [], programProgress: [], announcements: announcementsResponse.announcements.map(mapAnnouncement), starAwards: starsResponse.awards.map(mapStarAward), submissions: submissionsResponse.submissions.map(mapSubmission) }, ranking: rankingResponse.ranking, starRanking: rankingResponse.starRanking || [], level: rankingResponse.level ?? (tasksResponse as { level?: number }).level, levelUp: rankingResponse.levelUp ?? null, network: networkResponse.users.map(mapNetworkMember) };
}
/** An earlier level, read-only: its tasks, programs and passed steps. */
/** What waits on level 2, as the server sends it; anything malformed is dropped. */
export function mapLevelPreview(value: unknown): LevelPreview | undefined {
  if (!value || typeof value !== "object") return undefined;
  const row = value as { level?: unknown; programs?: unknown };
  const programs = Array.isArray(row.programs) ? row.programs.filter((item): item is { title: string; steps: number } => Boolean(item) && typeof item.title === "string" && Number(item.steps) > 0)
    .map((item) => ({ title: item.title, steps: Number(item.steps) })) : [];
  return programs.length ? { level: Number(row.level) || 2, programs } : undefined;
}
export async function loadMemberLevelArchive(level: number) {
  const response = await request<{ tasks: ApiRow[]; programs?: ApiRow[]; passedTasks?: ApiRow[] }>(`/api/tasks?view=member&level=${level}`, { cache: "no-store" });
  return { tasks: response.tasks.map(mapTask), programModules: (response.programs || []).map(mapProgramModule), passedTasks: (response.passedTasks || []).map(mapTask) };
}
export async function markLevelSeen() {
  await request("/api/levels/seen", { method: "POST" });
}
export async function createMemberSubmission(taskId: string): Promise<string> {
  const response = await request<ApiResponse<{ url: string }>>("/api/submissions", { method: "POST", body: JSON.stringify({ taskId }) });
  return response.url;
}
export async function createTelegramLink(): Promise<{ url?: string; linked: boolean; telegramId?: string }> { const response = await request<ApiResponse<{ url?: string; linked: boolean; telegramId?: string }>>("/api/telegram/link", { method: "POST", body: JSON.stringify({}) }); return { url: response.url, linked: response.linked, telegramId: response.telegramId }; }
export async function loadTelegramLinkStatus(): Promise<{ linked: boolean; telegramId?: string }> { const response = await request<ApiResponse<{ linked: boolean; telegramId?: string }>>("/api/telegram/link/status"); return { linked: response.linked, telegramId: response.telegramId }; }
export function mapAuthUserToUser(user: AuthUser): User { return { ...user, createdAt: new Date().toISOString() }; }
