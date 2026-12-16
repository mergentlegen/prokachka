"use client";

import { useEffect, useRef, useState, type Dispatch, type FormEvent, type ReactNode, type SetStateAction } from "react";
import { authFetch, deleteTaskAttachment, taskAttachmentUrl, uploadTaskAttachment } from "@/frontend/shared/api/client";
import { addProgramStep, createAdminTask, deleteAdminTask, updateAdminTask } from "@/frontend/shared/api/admin-client";
import { removeTaskVideo, uploadTaskVideo } from "@/frontend/shared/api/task-video-client";
import { loadQuizForEditing, saveTaskQuiz } from "@/frontend/shared/api/task-quiz-client";
import type { AuthUser, Store, Task, TaskAttachment, TaskProgram } from "@/shared/domain/types";
import { validMiles } from "@/shared/domain/miles";
import { EMPTY_QUIZ_MESSAGES, validateQuiz, validateQuizMessages, type QuizMessages, type QuizQuestion } from "@/shared/domain/task-quiz";
import { reopenedNotice } from "./ProgramsPanel";
import { DeleteModal, TaskEditorModal, type TaskDraft } from "./AdminModals";
import { clearDraft, readDraft, savedAtText, taskDraftKey, writeDraft } from "./editor-drafts";
import { freshQuestions } from "./task-editor";

// Creating, editing, copying, hiding, pinning and deleting separate tasks and program steps in the mentor panel:
// every state of the task editor lives here, AdminApp only opens it and draws `dialogs`.

const EMPTY_DRAFT: TaskDraft = { title: "", description: "", resourceUrl: "", maxPoints: "10", hasDeadline: false, deadline: "", level: 1, voiceAnswer: false };
type QuizEdit = { questions: QuizQuestion[]; messages: QuizMessages; loading: boolean; dirty: boolean };
const EMPTY_QUIZ: QuizEdit = { questions: [], messages: EMPTY_QUIZ_MESSAGES, loading: false, dirty: false };

function toLocalDateTime(value?: string | null) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

export function useTaskEditor({ authUser, store, setStore, onNotice }: {
  authUser: AuthUser | null;
  store: Store;
  setStore: Dispatch<SetStateAction<Store>>;
  onNotice: (message: string) => void;
}) {
  // `task` — editing it; `program` without `task` — a new step at the end of that program; neither — a new separate task.
  const [editing, setEditing] = useState<{ task?: Task; program?: TaskProgram } | null>(null);
  const [deleting, setDeleting] = useState<Task | null>(null);
  const [busy, setBusy] = useState(false);
  const [busyLabel, setBusyLabel] = useState<string | undefined>(undefined);
  const [actionBusyId, setActionBusyId] = useState("");
  const [draft, setDraft] = useState<TaskDraft>(EMPTY_DRAFT);
  const [attachments, setAttachments] = useState<TaskAttachment[]>([]);
  const [files, setFiles] = useState<File[]>([]);
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [videoRemoving, setVideoRemoving] = useState(false);
  // A new separate task keeps its text in this browser until it is created (see editor-drafts).
  const [autosave, setAutosave] = useState(false);
  const [notice, setNotice] = useState<ReactNode>(null);
  const copyToken = useRef(0);
  // Questions of the task being edited; "dirty" means they differ from what is stored.
  const [quizEdit, setQuizEdit] = useState<QuizEdit>(EMPTY_QUIZ);

  /**
   * With `program` (and no task) the form adds a new step to the end of that program.
   * With `copyFrom` the form starts as a copy of that task: text, miles, questions and PDF files (video is not copied).
   */
  function open(task?: Task, program?: TaskProgram, copyFrom?: Task) {
    const source = task || copyFrom;
    const token = ++copyToken.current;
    const saved = !source && !program && authUser ? readDraft<{ draft: TaskDraft; questions: QuizQuestion[]; messages?: QuizMessages; savedAt: string }>(taskDraftKey(authUser.id)) : null;
    setDraft(saved?.draft ? { ...saved.draft } : {
      title: copyFrom ? `${copyFrom.title} (копия)`.slice(0, 160) : source?.title || "",
      description: source?.description || "",
      resourceUrl: source?.resourceUrl || "",
      maxPoints: String(source?.maxPoints ?? 10),
      // A copy keeps the deadline only while it is still ahead.
      hasDeadline: Boolean(source?.deadlineAt) && !(copyFrom && Date.parse(copyFrom.deadlineAt || "") <= Date.now()),
      deadline: copyFrom && Date.parse(copyFrom.deadlineAt || "") <= Date.now() ? "" : toLocalDateTime(source?.deadlineAt),
      // Separate tasks are for level 1 only; levels 2 and 3 have programs only.
      level: 1,
      voiceAnswer: Boolean(source?.voiceAnswer),
    });
    setAttachments(task?.attachments || []);
    setFiles([]);
    setVideoFile(null);
    setVideoRemoving(false);
    setAutosave(!source && !program);
    setNotice(saved?.draft ? <>Восстановлен черновик ({savedAtText(saved.savedAt)}). <button type="button" className="text-button" onClick={() => {
      if (authUser) clearDraft(taskDraftKey(authUser.id));
      setDraft(EMPTY_DRAFT);
      setQuizEdit(EMPTY_QUIZ); setNotice(null);
    }}>Начать с чистого листа</button></>
      : copyFrom ? <>Это копия задания «{copyFrom.title}». Текст, мили, вопросы{copyFrom.attachments?.length ? " и PDF-файлы" : ""} скопированы{copyFrom.video ? ", видео — нет: при необходимости добавьте его заново" : ""}.</> : null);
    if (saved?.draft) setQuizEdit({ questions: saved.questions || [], messages: saved.messages || EMPTY_QUIZ_MESSAGES, loading: false, dirty: Boolean(saved.questions?.length) });
    else setQuizEdit({ questions: [], messages: EMPTY_QUIZ_MESSAGES, loading: Boolean(source?.quiz), dirty: false });
    // A copy takes the questions and the texts after the test too.
    if (!saved?.draft && source?.quiz) loadQuizForEditing(source.id).then(({ questions, messages }) => setQuizEdit((current) => current.dirty ? current
      : copyFrom ? { questions: freshQuestions(questions), messages, loading: false, dirty: true } : { questions, messages, loading: false, dirty: false }))
      .catch(() => { setQuizEdit(EMPTY_QUIZ); onNotice("Не удалось загрузить вопросы задания."); });
    // The copy gets the same PDF files: they are downloaded here and uploaded with the new task.
    if (copyFrom?.attachments?.length) void Promise.all(copyFrom.attachments.map(async (file) => {
      const response = await authFetch(taskAttachmentUrl(copyFrom.id, file, { download: true }));
      if (!response.ok) throw new Error(file.fileName);
      return new File([await response.blob()], file.fileName, { type: "application/pdf" });
    })).then((copied) => { if (copyToken.current === token) setFiles((current) => [...copied, ...current]); })
      .catch(() => { if (copyToken.current === token) onNotice("Не удалось скопировать PDF-файлы. Прикрепите их вручную."); });
    setEditing({ task, program });
  }

  function copy(task: Task) {
    const program = task.programId ? store.programs.find((item) => item.id === task.programId) : undefined;
    open(undefined, program, task);
  }

  // The new task's text is kept while the form is open; it is cleared once the task is created.
  useEffect(() => {
    if (!autosave || !authUser || !editing || editing.task || editing.program) return;
    const timer = window.setTimeout(() => {
      const empty = !draft.title.trim() && !draft.description.trim() && !draft.resourceUrl.trim() && !quizEdit.questions.length;
      if (empty) clearDraft(taskDraftKey(authUser.id));
      else writeDraft(taskDraftKey(authUser.id), { draft, questions: quizEdit.questions, messages: quizEdit.messages, savedAt: new Date().toISOString() });
    }, 400);
    return () => window.clearTimeout(timer);
  }, [autosave, authUser, editing, draft, quizEdit.questions, quizEdit.messages]);

  // While a long upload runs, a live update may already have brought the new task in: never list it twice.
  function putInStore(saved: Task, replaced?: Task) {
    setStore((current) => ({ ...current, tasks: replaced ? current.tasks.map((item) => item.id === replaced.id ? { ...saved, feedOrder: item.feedOrder } : item) : [...current.tasks.filter((item) => item.id !== saved.id), saved] }));
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const target = editing;
    if (!target) return;
    const title = draft.title.trim();
    const description = draft.description.trim();
    const maxPoints = Number(draft.maxPoints);
    if (title.length < 2) { onNotice("Укажи название задания."); return; }
    if (description.length < 2) { onNotice("Добавь описание задания."); return; }
    if (!validMiles(maxPoints)) { onNotice("Укажите целое неотрицательное количество миль."); return; }
    let deadlineAt: string | null = null;
    if (draft.hasDeadline) {
      if (!draft.deadline) { onNotice("Выбери дату дедлайна или отключи его."); return; }
      const deadline = new Date(draft.deadline);
      if (Number.isNaN(deadline.getTime())) { onNotice("Дедлайн указан некорректно."); return; }
      deadlineAt = deadline.toISOString();
    }
    // Questions are checked before anything is saved, so a typo never leaves a half-saved task.
    let quizQuestions: QuizQuestion[] | null = null;
    let quizMessages: QuizMessages = EMPTY_QUIZ_MESSAGES;
    if (quizEdit.dirty) {
      const checked = validateQuiz(quizEdit.questions);
      if ("error" in checked) { onNotice(checked.error); return; }
      const texts = validateQuizMessages(quizEdit.messages);
      if ("error" in texts) { onNotice(texts.error); return; }
      quizQuestions = checked.questions;
      quizMessages = texts.messages;
    }
    setBusy(true);
    try {
      const newStep = !target.task && target.program ? target.program : null;
      let reopened = 0;
      const taskRecord = target.task
        ? await updateAdminTask(target.task.id, { title, description, resourceUrl: draft.resourceUrl.trim() || null, maxPoints, deadlineAt, voiceAnswer: draft.voiceAnswer })
        : newStep
          ? await addProgramStep(newStep.id, { title, description, resourceUrl: draft.resourceUrl.trim() || null, maxPoints }).then(async (added) => { reopened = added.reopened; return draft.voiceAnswer ? updateAdminTask(added.task.id, { voiceAnswer: true }) : added.task; })
          : await createAdminTask({ title, description, resourceUrl: draft.resourceUrl.trim() || null, maxPoints, deadlineAt, level: 1, voiceAnswer: draft.voiceAnswer });
      let saved: Task = { ...taskRecord, attachments, video: target.task?.video };
      for (let index = 0; index < files.length; index += 1) {
        try {
          const attachment = await uploadTaskAttachment(saved.id, files[index]);
          saved = { ...saved, attachments: [...(saved.attachments || []), attachment] };
          setAttachments(saved.attachments || []);
        } catch (error) {
          setFiles(files.slice(index));
          putInStore(saved, target.task);
          setEditing({ task: saved });
          onNotice(`Задание сохранено, но PDF «${files[index].name}» не загрузился. ${error instanceof Error ? error.message : "Повторите загрузку."}`);
          return;
        }
      }
      if (quizQuestions) {
        try {
          const stored = await saveTaskQuiz(saved.id, quizQuestions, quizMessages);
          saved = { ...saved, quiz: stored.length ? { questions: stored.length } : undefined };
          setQuizEdit({ questions: stored, messages: quizMessages, loading: false, dirty: false });
        } catch (error) {
          putInStore(saved, target.task);
          setEditing({ task: saved });
          onNotice(`Задание сохранено, но вопросы — нет. ${error instanceof Error ? error.message : "Попробуйте ещё раз."}`);
          return;
        }
      } else saved = { ...saved, quiz: target.task?.quiz };
      // The task itself is saved first; a video problem never loses the text the mentor typed.
      let videoNotice = "";
      if (videoRemoving && !videoFile && saved.video) {
        try { await removeTaskVideo(saved.id); saved = { ...saved, video: undefined }; }
        catch { videoNotice = " Видео удалить не удалось, попробуйте ещё раз."; }
      }
      if (videoFile) {
        try {
          setBusyLabel("Загружаем видео… 0%");
          await uploadTaskVideo(saved.id, videoFile, (percentage) => setBusyLabel(`Загружаем видео… ${percentage}%`));
          saved = { ...saved, video: { status: "processing", playable: Boolean(saved.video?.playable), durationSeconds: saved.video?.durationSeconds } };
          videoNotice = " Видео загружено и сжимается — у участников появится через несколько минут.";
        } catch (error) {
          putInStore(saved, target.task);
          setFiles([]);
          setEditing({ task: saved });
          onNotice(`Задание сохранено, но видео не загрузилось. ${error instanceof Error ? error.message : "Попробуйте ещё раз."}`);
          return;
        }
      }
      putInStore(saved, target.task);
      setFiles([]);
      setVideoFile(null);
      setVideoRemoving(false);
      if (!target.task && !newStep && authUser) clearDraft(taskDraftKey(authUser.id));
      setAutosave(false);
      setEditing(null);
      onNotice((newStep ? `Шаг добавлен в конец программы «${newStep.title}».${reopenedNotice(reopened)}` : "Задание сохранено.") + videoNotice);
    } catch (error) {
      onNotice(target.program && !target.task && error instanceof Error ? error.message : "Не удалось сохранить задание.");
    } finally {
      setBusy(false);
      setBusyLabel(undefined);
    }
  }

  async function removeFile(attachment: TaskAttachment) {
    const task = editing?.task;
    if (!task) return;
    setBusy(true);
    try {
      const cleanupWarning = await deleteTaskAttachment(task.id, attachment.id);
      const updatedAttachments = attachments.filter((item) => item.id !== attachment.id);
      setAttachments(updatedAttachments);
      setStore((current) => ({ ...current, tasks: current.tasks.map((item) => item.id === task.id ? { ...item, attachments: updatedAttachments } : item) }));
      setEditing({ task: { ...task, attachments: updatedAttachments } });
      if (cleanupWarning) onNotice("Ссылка на PDF удалена, но файл не удалось очистить в закрытом хранилище.");
    } catch (error) { onNotice(error instanceof Error ? error.message : "Не удалось удалить файл."); }
    finally { setBusy(false); }
  }

  async function toggle(id: string) {
    const task = store.tasks.find((item) => item.id === id);
    if (!task || actionBusyId) return;
    setActionBusyId(id);
    try {
      const updated = await updateAdminTask(id, { isActive: !task.isActive });
      setStore((current) => ({ ...current, tasks: current.tasks.map((item) => item.id === id ? { ...updated, feedOrder: item.feedOrder, attachments: item.attachments } : item) }));
      onNotice(updated.isActive ? "Задание активировано." : "Задание скрыто.");
    } catch {
      onNotice("Не удалось изменить статус задания.");
    } finally { setActionBusyId(""); }
  }

  async function pin(task: Task) {
    if (actionBusyId) return;
    setActionBusyId(task.id);
    try {
      const updated = await updateAdminTask(task.id, { isPinned: !task.isPinned });
      setStore((current) => ({ ...current, tasks: current.tasks.map((item) => item.id === updated.id ? { ...updated, attachments: item.attachments } : item) }));
    } catch (error) { onNotice(error instanceof Error ? error.message : "Не удалось изменить закрепление."); }
    finally { setActionBusyId(""); }
  }

  async function confirmDelete() {
    const task = deleting;
    if (!task) return;
    setBusy(true);
    try {
      const cleanupWarning = await deleteAdminTask(task.id);
      setStore((current) => ({ ...current, tasks: current.tasks.filter((item) => item.id !== task.id), submissions: current.submissions.filter((submission) => submission.taskId !== task.id) }));
      setDeleting(null);
      onNotice(cleanupWarning ? "Задание удалено, но его PDF не удалось очистить в закрытом хранилище." : "Задание удалено.");
    } catch {
      onNotice("Не удалось удалить задание.");
    } finally {
      setBusy(false);
    }
  }

  function closeEditor() { if (!busy) setEditing(null); }
  function closeDelete() { if (!busy) setDeleting(null); }

  const dialogs = <>
    {editing && <TaskEditorModal taskId={editing.task?.id} task={editing.task} program={editing.program} programDeadlineHours={store.programs.find((item) => item.id === editing.task?.programId)?.deadlineHours} notice={notice} draft={draft} editing={Boolean(editing.task)} busy={busy} busyLabel={busyLabel} video={{ file: videoFile, removing: videoRemoving, onFile: setVideoFile, onRemove: setVideoRemoving, onError: onNotice }} quiz={{ questions: quizEdit.questions, loading: quizEdit.loading, onChange: (questions) => setQuizEdit((current) => ({ ...current, questions, loading: false, dirty: true })),
      messages: quizEdit.messages, onMessages: (messages) => setQuizEdit((current) => ({ ...current, messages, dirty: true })) }} attachments={attachments} files={files} onFilesChange={setFiles} onRemoveAttachment={(attachment) => void removeFile(attachment)} onChange={(key, value) => setDraft((current) => ({ ...current, [key]: value }))} onClose={closeEditor} onSubmit={save} />}
    {deleting && <DeleteModal task={deleting} busy={busy} onClose={closeDelete} onConfirm={() => { void confirmDelete(); }} />}
  </>;

  return {
    open, copy, toggle, pin,
    remove: (task: Task) => setDeleting(task),
    busyId: actionBusyId,
    isOpen: Boolean(editing || deleting),
    /** Closes the editor at once, e.g. when the person signed in has changed. */
    reset: () => { setEditing(null); setDeleting(null); },
    dialogs,
  };
}
