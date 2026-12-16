import { getSupabaseAdmin } from "@/backend/infrastructure/supabase/admin-client";
import { canOpenTaskMaterials } from "@/backend/services/task-access.service";
import { canManageTaskMaterials } from "@/backend/services/task-videos.service";
import { cleanAnswers, firstUnanswered, gradeQuiz, publicQuiz, validateQuiz, validateQuizMessages, type PublicQuizQuestion, type QuizAnswers, type QuizMessages, type QuizQuestion } from "@/shared/domain/task-quiz";
import type { AuthUser } from "@/shared/domain/types";
import { prepareTelegramSubmission } from "@/backend/services/telegram-submission.service";

export type MemberQuiz = {
  questions: PublicQuizQuestion[]; answers: QuizAnswers;
  videoRequired: boolean; videoCompleted: boolean;
  /** A test with a mistake goes back for revision by itself (the mentor wrote a text for it); the text itself stays on the server. */
  autoReturn: boolean;
};

type LoadedQuiz = { unavailable: true } | { notFound: true } | { error: unknown } | { data: { questions: QuizQuestion[]; messages: QuizMessages; teamId: string; voiceAnswer: boolean } };
async function loadQuiz(taskId: string): Promise<LoadedQuiz> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return { unavailable: true as const };
  const found = await supabase.from("task_quizzes").select("questions,pass_text,fail_text,tasks(team_id,voice_answer)").eq("task_id", taskId).maybeSingle();
  if (found.error) return { error: found.error };
  if (!found.data) return { notFound: true as const };
  const task = (Array.isArray(found.data.tasks) ? found.data.tasks[0] : found.data.tasks) as { team_id?: string; voice_answer?: boolean } | undefined;
  // Stored questions were validated on save; validate again so a damaged row can never break a page.
  const checked = validateQuiz(found.data.questions);
  if ("error" in checked) return { error: new Error("task_quiz_invalid") };
  const messages = { passText: String(found.data.pass_text || ""), failText: String(found.data.fail_text || "") };
  return { data: { questions: checked.questions, messages, teamId: String(task?.team_id || ""), voiceAnswer: task?.voice_answer === true } };
}

/** How many questions each task has; the card shows it and the answer button changes. */
/** null: the database did not answer — not «these tasks have no test». */
export async function taskQuizSummaries(taskIds: string[]): Promise<Map<string, { questions: number }> | null> {
  const supabase = getSupabaseAdmin();
  if (!supabase || !taskIds.length) return new Map<string, { questions: number }>();
  // Only the count travels (20261143 keeps it next to the questions). A database without that column yet
  // (42703: no such column) gets the old read of the whole questions.
  let result: { data: Array<{ task_id: unknown; question_count?: unknown; questions?: unknown }> | null; error: { code?: string } | null } =
    await supabase.from("task_quizzes").select("task_id,question_count").in("task_id", taskIds);
  if (result.error?.code === "42703") result = await supabase.from("task_quizzes").select("task_id,questions").in("task_id", taskIds);
  if (result.error) return null;
  return new Map((result.data || []).map((row) => [String(row.task_id), {
    questions: typeof row.question_count === "number" ? row.question_count : Array.isArray(row.questions) ? row.questions.length : 0,
  }]));
}

/** The editor's copy, with the correct choices and the mentor's texts: only for those who may change the task. */
export async function getQuizForEditing(user: AuthUser, taskId: string) {
  const allowed = await canManageTaskMaterials(user, taskId);
  if (allowed === null) return { unavailable: true as const };
  if (!allowed) return { forbidden: true as const };
  const quiz = await loadQuiz(taskId);
  if ("notFound" in quiz) return { data: { questions: [] as QuizQuestion[], messages: { passText: "", failText: "" } } };
  if (!("data" in quiz)) return quiz;
  return { data: { questions: quiz.data.questions, messages: quiz.data.messages } };
}

/** `messagesInput` left out keeps the texts already saved (an older page sends only the questions). */
export async function saveQuiz(user: AuthUser, taskId: string, input: unknown, messagesInput?: unknown) {
  const supabase = getSupabaseAdmin();
  if (!supabase) return { unavailable: true as const };
  const checked = validateQuiz(input);
  if ("error" in checked) return { validationError: checked.error };
  const texts = messagesInput === undefined ? null : validateQuizMessages(messagesInput);
  if (texts && "error" in texts) return { validationError: texts.error };
  const result = await supabase.rpc("app_task_quiz_save", { p_actor: user.id, p_task: taskId, p_questions: checked.questions,
    p_pass_text: texts ? texts.messages.passText : null, p_fail_text: texts ? texts.messages.failText : null });
  if (result.error) return { error: result.error };
  const outcome = result.data as { forbidden?: boolean; validationError?: string };
  if (outcome?.forbidden) return { forbidden: true as const };
  if (outcome?.validationError) return { validationError: outcome.validationError };
  return { data: checked.questions };
}

/** A participant's view: questions without answers, their saved draft (or last answers after a return), and the video gate. */
export async function getQuizForMember(user: AuthUser, taskId: string) {
  const supabase = getSupabaseAdmin();
  if (!supabase) return { unavailable: true as const };
  const quiz = await loadQuiz(taskId);
  if (!("data" in quiz)) return quiz;
  if (!(await canOpenTaskMaterials(user, taskId, quiz.data.teamId))) return { forbidden: true as const };
  const questions = publicQuiz(quiz.data.questions);
  const [draft, last, video, watched] = await Promise.all([
    supabase.from("task_quiz_drafts").select("answers").eq("user_id", user.id).eq("task_id", taskId).maybeSingle(),
    supabase.from("submissions").select("quiz_answers").eq("user_id", user.id).eq("task_id", taskId).eq("submission_source", "site").order("submitted_at", { ascending: false }).limit(1).maybeSingle(),
    supabase.from("task_videos").select("video_path").eq("task_id", taskId).maybeSingle(),
    supabase.from("task_video_views").select("completed_at").eq("user_id", user.id).eq("task_id", taskId).maybeSingle(),
  ]);
  if (draft.error || last.error || video.error || watched.error) return { error: draft.error || last.error || video.error || watched.error };
  return { data: {
    questions,
    answers: cleanAnswers(questions, draft.data?.answers ?? last.data?.quiz_answers ?? {}),
    videoRequired: Boolean(video.data?.video_path),
    videoCompleted: Boolean(watched.data?.completed_at),
    autoReturn: !quiz.data.voiceAnswer && Boolean(quiz.data.messages.failText.trim()),
  } satisfies MemberQuiz };
}

export type QuizReview = { questions: QuizQuestion[]; answers: QuizAnswers; score?: number; total?: number };

/** After the work is accepted the participant may look back: the questions, their answers and the correct ones. */
export async function getQuizReview(user: AuthUser, taskId: string) {
  const supabase = getSupabaseAdmin();
  if (!supabase) return { unavailable: true as const };
  const quiz = await loadQuiz(taskId);
  if (!("data" in quiz)) return quiz;
  if (!(await canOpenTaskMaterials(user, taskId, quiz.data.teamId))) return { forbidden: true as const };
  const accepted = await supabase.from("submissions").select("quiz_answers,quiz_score,quiz_total").eq("user_id", user.id).eq("task_id", taskId)
    .eq("status", "accepted").order("submitted_at", { ascending: false }).limit(1).maybeSingle();
  if (accepted.error) return { error: accepted.error };
  // Before acceptance the correct answers stay hidden, so a test sent back for revision cannot be copied.
  if (!accepted.data) return { forbidden: true as const };
  return { data: {
    questions: quiz.data.questions, answers: cleanAnswers(publicQuiz(quiz.data.questions), accepted.data.quiz_answers ?? {}),
    score: typeof accepted.data.quiz_score === "number" ? accepted.data.quiz_score : undefined, total: typeof accepted.data.quiz_total === "number" ? accepted.data.quiz_total : undefined,
  } satisfies QuizReview };
}

export async function saveQuizDraft(user: AuthUser, taskId: string, input: unknown) {
  const supabase = getSupabaseAdmin();
  if (!supabase) return { unavailable: true as const };
  if (user.role !== "member") return { forbidden: true as const };
  const quiz = await loadQuiz(taskId);
  if (!("data" in quiz)) return quiz;
  // A draft is private scratch space: team membership is enough; sending checks everything else.
  if (quiz.data.teamId !== user.teamId) return { forbidden: true as const };
  const answers = cleanAnswers(publicQuiz(quiz.data.questions), input);
  const saved = await supabase.from("task_quiz_drafts").upsert({ user_id: user.id, task_id: taskId, answers, updated_at: new Date().toISOString() }, { onConflict: "user_id,task_id" });
  return saved.error ? { error: saved.error } : { data: true };
}

export async function submitQuiz(user: AuthUser, taskId: string, input: unknown) {
  const supabase = getSupabaseAdmin();
  if (!supabase) return { unavailable: true as const };
  if (user.role !== "member") return { forbidden: true as const };
  const quiz = await loadQuiz(taskId);
  if (!("data" in quiz)) return quiz;
  if (quiz.data.teamId !== user.teamId) return { forbidden: true as const };
  const answers = cleanAnswers(publicQuiz(quiz.data.questions), input);
  const missing = firstUnanswered(quiz.data.questions, answers);
  if (missing) return { validationError: `Ответьте на вопрос ${missing}.` };
  // Scored here with the correct choices the browser never sees.
  const graded = gradeQuiz(quiz.data.questions, answers);
  if (quiz.data.voiceAnswer) {
    // The work is the test plus a voice message: nothing is saved until the voice reaches the bot (30 minutes).
    const checked = await supabase.rpc("app_task_quiz_check", { p_user: user.id, p_task: taskId, p_answer_text: graded.text });
    if (checked.error) return { error: checked.error };
    if (checked.data) return { validationError: String(checked.data) };
    // The answers stay in the draft too, so a late or failed voice does not cost the participant their test.
    await supabase.from("task_quiz_drafts").upsert({ user_id: user.id, task_id: taskId, answers, updated_at: new Date().toISOString() }, { onConflict: "user_id,task_id" });
    const link = await prepareTelegramSubmission(user.id, taskId, "answer", { quiz: { text: graded.text, score: graded.score, total: graded.total, answers } });
    if ("unavailable" in link) return { unavailable: true as const };
    if ("validationError" in link) return { validationError: link.validationError || "Работу нельзя отправить." };
    if ("error" in link) return { error: link.error };
    return { data: { voice: { url: link.url, expiresAt: link.expiresAt }, score: graded.score, total: graded.total } };
  }
  const result = await supabase.rpc("app_task_quiz_submit", { p_user: user.id, p_task: taskId, p_answer_text: graded.text, p_score: graded.score, p_total: graded.total, p_answers: answers });
  if (result.error) return { error: result.error };
  const payload = result.data as { data?: Record<string, unknown>; validationError?: string; message?: string | null; returned?: boolean };
  if (payload.validationError) return { validationError: payload.validationError };
  // A test without a single mistake is accepted by the database at once; with a mistake and the mentor's text it goes back
  // for revision at once; anything else waits for a mentor. `message` is the mentor's own text, empty when none was written.
  const accepted = payload.data?.status === "accepted";
  const returned = payload.returned === true;
  return { data: { submission: payload.data!, score: graded.score, total: graded.total, accepted, returned, points: accepted ? Number(payload.data?.points || 0) : 0,
    message: accepted || returned ? String(payload.data?.comment || "") : "" } };
}

/** Who watched the task video and how far; for the mentor's "who did the task" list. */
export async function taskVideoViews(user: AuthUser, taskId: string) {
  const supabase = getSupabaseAdmin();
  if (!supabase) return { unavailable: true as const };
  if (user.role === "member" && !user.canReview && !user.canPublishTasks) return { forbidden: true as const };
  const task = await supabase.from("tasks").select("team_id").eq("id", taskId).maybeSingle();
  if (task.error) return { error: task.error };
  if (!task.data || (user.role !== "ceo" && task.data.team_id !== user.teamId)) return { forbidden: true as const };
  const [video, views] = await Promise.all([
    supabase.from("task_videos").select("duration_seconds").eq("task_id", taskId).maybeSingle(),
    supabase.from("task_video_views").select("user_id,watched_seconds,completed_at").eq("task_id", taskId),
  ]);
  if (video.error || views.error) return { error: video.error || views.error };
  const duration = Number(video.data?.duration_seconds || 0);
  return { data: (views.data || []).map((row) => ({
    userId: String(row.user_id), completed: Boolean(row.completed_at),
    percent: row.completed_at ? 100 : duration ? Math.min(99, Math.round((Number(row.watched_seconds) / duration) * 100)) : 0,
  })) };
}
