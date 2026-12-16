"use client";

import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from "react";
import { loadSubmissionTexts, recordMentorCompletion, reviewAdminSubmission } from "@/frontend/shared/api/admin-client";
import { loadReviewTemplates, saveReviewTemplates } from "@/frontend/shared/api/review-templates-client";
import { writePageParam } from "@/frontend/shared/lib/page-state";
import type { AuthUser, Store, Submission, Task, User } from "@/shared/domain/types";
import { CompletionModal, ReviewModal, type ReviewDraft } from "./AdminModals";
import { ReviewFlow, type ReviewDecision } from "./ReviewFlow";
import { ReviewTemplatesEditor } from "./ReviewTemplatesEditor";
import { reviewQueue } from "./review-queue";

// Checking participants' work in the mentor panel: the review window one work after another, re-grading a checked
// work, «засчитать выполнение» for a participant, the shared ready comments and a work opened by a Telegram link.
// AdminApp opens these and draws `dialogs`.

type Flow = { startId: string; intent?: "accepted" | "revision"; single?: boolean; taskId?: string };
type Modal =
  | { type: "review"; submission: Submission; status: "accepted" | "revision" }
  | { type: "complete"; task: Task; member: User }
  | null;

export function useReviewActions({ authUser, store, setStore, refreshData, dataLoading, onNotice, onShowReviewSection }: {
  authUser: AuthUser | null;
  store: Store;
  setStore: Dispatch<SetStateAction<Store>>;
  refreshData: () => Promise<void>;
  dataLoading: boolean;
  onNotice: (message: string) => void;
  /** A Telegram link to one work opens the «Проверка работ» section under it. */
  onShowReviewSection: () => void;
}) {
  const [modal, setModal] = useState<Modal>(null);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<ReviewDraft>({ points: "0", comment: "" });
  const [flow, setFlow] = useState<Flow | null>(null);
  const [deepLinkHandled, setDeepLinkHandled] = useState(false);
  const [templates, setTemplates] = useState<{ list: string[]; canEdit: boolean }>({ list: [], canEdit: false });
  const [templatesEditorOpen, setTemplatesEditorOpen] = useState(false);
  const queue = reviewQueue(store.submissions);
  const canAct = Boolean(authUser && (authUser.role === "admin" || authUser.canReview || authUser.canPublishTasks));

  // Reloads the shared comments when the reviewer, their rights or their team change.
  const templatesViewer = authUser && authUser.teamId && (authUser.role === "admin" || authUser.canReview) ? `${authUser.id}:${authUser.role}:${authUser.teamId}` : "";
  useEffect(() => {
    if (!templatesViewer) return;
    let active = true;
    void loadReviewTemplates().then((result) => { if (active) setTemplates({ list: result.templates, canEdit: result.canEdit }); }).catch(() => undefined);
    return () => { active = false; };
  }, [templatesViewer]);

  const openCompletion = useCallback((task: Task, member: User) => {
    setDraft({ points: String(task.maxPoints), comment: "" });
    setModal({ type: "complete", task, member });
  }, []);

  async function submitCompletion() {
    if (!modal || modal.type !== "complete") return;
    const parsedPoints = Number(draft.points);
    const points = Math.min(Math.max(Number.isFinite(parsedPoints) ? Math.round(parsedPoints) : 0, 0), modal.task.maxPoints);
    setBusy(true);
    try {
      const saved = await recordMentorCompletion({ taskId: modal.task.id, memberId: modal.member.id, points, comment: draft.comment.trim() });
      setStore((current) => ({ ...current, submissions: [saved, ...current.submissions.filter((item) => item.id !== saved.id)] }));
      await refreshData();
      setModal(null);
      onNotice(`Выполнение засчитано: ${modal.member.name}. Участник получит обратную связь.`);
    } catch (error) {
      onNotice(error instanceof Error ? error.message : "Не удалось засчитать выполнение.");
    } finally {
      setBusy(false);
    }
  }

  const openReview = useCallback((submission: Submission, status: "accepted" | "revision") => {
    const task = store.tasks.find((item) => item.id === submission.taskId);
    const open = (comment: string) => {
      setDraft({ points: String(submission.points || (status === "accepted" ? (task?.maxPoints ?? submission.taskMaxPoints ?? 0) : 0)), comment });
      setModal({ type: "review", submission, status });
    };
    if (!submission.commentOmitted) { open(submission.comment || ""); return; }
    // The list has no comment for accepted works: load it, so re-grading never overwrites it with an empty one.
    void loadSubmissionTexts(submission.id).then((texts) => open(texts.comment))
      .catch(() => onNotice("Не удалось загрузить работу. Проверьте интернет и попробуйте ещё раз."));
  }, [store.tasks, onNotice]);

  // ?submission=<id> from a Telegram message opens that work once.
  useEffect(() => {
    if (dataLoading || !canAct || deepLinkHandled) return;
    const submissionId = new URLSearchParams(window.location.search).get("submission");
    if (!submissionId) {
      setDeepLinkHandled(true);
      return;
    }
    const submission = store.submissions.find((item) => item.id === submissionId);
    if (!submission) return;
    onShowReviewSection();
    if (submission.status === "pending") setFlow({ startId: submission.id });
    else openReview(submission, "accepted");
    // A reload must not open the same work again.
    writePageParam("submission", null);
    setDeepLinkHandled(true);
  }, [canAct, dataLoading, deepLinkHandled, store.submissions, openReview, onShowReviewSection]);

  function closeModal() {
    if (!busy) setModal(null);
  }

  // Opens one participant's work from a conversation: the answer and the decision in the review window.
  function openSubmission(submissionId: string, intent?: "accepted" | "revision") {
    if (store.submissions.some((item) => item.id === submissionId)) setFlow({ startId: submissionId, single: true, intent });
    else onNotice("Работа не найдена: возможно, её удалили вместе с заданием.");
  }

  async function saveDecision(submission: Submission, decision: ReviewDecision) {
    try {
      const updated = await reviewAdminSubmission(submission.id, { ...decision, expectedVersion: submission.reviewVersion ?? 0 });
      setStore((current) => ({ ...current, submissions: current.submissions.map((item) => item.id === updated.id ? updated : item) }));
      void refreshData();
      return true;
    } catch (error) {
      onNotice(error instanceof Error ? error.message : "Произошла ошибка при проверке.");
      return false;
    }
  }

  async function storeTemplates(list: string[]) {
    try {
      const result = await saveReviewTemplates(list);
      setTemplates({ list: result.templates, canEdit: true });
      onNotice("Готовые комментарии сохранены.");
      return true;
    } catch (error) {
      onNotice(error instanceof Error ? error.message : "Не удалось сохранить готовые комментарии.");
      return false;
    }
  }

  async function submitReview() {
    if (!modal || modal.type !== "review") return;
    const task = store.tasks.find((item) => item.id === modal.submission.taskId);
    const maxPoints = task?.maxPoints ?? modal.submission.taskMaxPoints ?? 0;
    const parsedPoints = Number(draft.points);
    const points = Math.min(Math.max(Number.isFinite(parsedPoints) ? parsedPoints : 0, 0), maxPoints);
    setBusy(true);
    try {
      const updated = await reviewAdminSubmission(modal.submission.id, {
        status: modal.status,
        points,
        comment: draft.comment.trim(),
        expectedVersion: modal.submission.reviewVersion ?? 0,
      });
      setStore((current) => ({ ...current, submissions: current.submissions.map((item) => item.id === updated.id ? updated : item) }));
      await refreshData();
      setModal(null);
      onNotice(modal.status === "accepted" ? "Работа принята, мили начислены." : "Работа возвращена на доработку.");
    } catch (error) {
      onNotice(error instanceof Error ? error.message : "Произошла ошибка при проверке.");
    } finally {
      setBusy(false);
    }
  }

  const dialogs = <>
    {flow && <ReviewFlow queue={flow.single ? store.submissions.filter((item) => item.id === flow.startId) : flow.taskId ? queue.filter((item) => item.taskId === flow.taskId) : queue} startId={flow.startId} intent={flow.intent} store={store} templates={templates.list} canEditTemplates={templates.canEdit}
      onSave={saveDecision} onEditTemplates={() => setTemplatesEditorOpen(true)} onClose={() => setFlow(null)} />}
    {templatesEditorOpen && <ReviewTemplatesEditor initial={templates.list} onSave={storeTemplates} onClose={() => setTemplatesEditorOpen(false)} />}
    {modal?.type === "review" && <ReviewModal draft={draft} status={modal.status} maxPoints={store.tasks.find((task) => task.id === modal.submission.taskId)?.maxPoints ?? modal.submission.taskMaxPoints ?? 0} busy={busy} onChange={(key, value) => setDraft((current) => ({ ...current, [key]: value }))} onClose={closeModal} onSubmit={(event) => { event.preventDefault(); void submitReview(); }} />}
    {modal?.type === "complete" && <CompletionModal task={modal.task} memberName={modal.member.name} draft={draft} busy={busy} onChange={(key, value) => setDraft((current) => ({ ...current, [key]: value }))} onClose={closeModal} onSubmit={(event) => { event.preventDefault(); void submitCompletion(); }} />}
  </>;

  return {
    queue, templates,
    /** The review window from a work (`intent` — the decision to start with), from the first in the queue, or for one task. */
    startFlow: (next: Flow) => setFlow(next),
    startQueue: () => { if (queue[0]) setFlow({ startId: queue[0].id }); },
    startTask: (taskId: string) => { const first = queue.find((item) => item.taskId === taskId); if (first) setFlow({ startId: first.id, taskId }); },
    openReview, openCompletion, openSubmission,
    editTemplates: () => setTemplatesEditorOpen(true),
    isOpen: Boolean(modal),
    reset: () => setModal(null),
    dialogs,
  };
}
