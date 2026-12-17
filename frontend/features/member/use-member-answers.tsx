"use client";

import { useCallback, useState } from "react";
import { createMemberSubmission } from "@/frontend/shared/api/client";
import { formatMiles } from "@/frontend/shared/lib/format";
import type { Submission, Task, User } from "@/shared/domain/types";
import { isExpired } from "./member-progress";
import { QuizResultPopup, type QuizResult } from "./TaskQuiz";

// Sending an answer: a work goes through the Telegram bot, a game or a test is counted on the spot.
// The window with a test result lives here too; MemberApp draws `loginDialog` and `quizDialog`.

export function useMemberAnswers({ user, tasks, refreshData, onNotice, onNeedTelegram }: {
  user: User | null;
  tasks: Task[];
  refreshData: () => Promise<void> | void;
  onNotice: (message: string) => void;
  /** A work needs a linked Telegram: the profile opens where it is linked. */
  onNeedTelegram: () => void;
}) {
  const [showLogin, setShowLogin] = useState(false);
  // The result of a test checked by itself stays on the screen until a button is pressed, even when the refreshed
  // list no longer shows the card it came from (a program moves on to the next step).
  const [quizResult, setQuizResult] = useState<{ result: QuizResult; retry: () => void } | null>(null);
  const showQuizResult = useCallback((result: QuizResult, retry: () => void) => setQuizResult({ result, retry }), []);

  /** `archived`: a task of an earlier level (not in the current list) whose work was returned for changes. */
  async function submitTask(taskId: string, archived?: Task) {
    if (!user) { setShowLogin(true); return; }
    if (!user.telegramLinked) { onNeedTelegram(); onNotice("Сначала привяжите Telegram в профиле."); return; }
    const task = archived || tasks.find((item) => item.id === taskId);
    if (!task || (isExpired(task) && task.publicationType !== "sequential")) {
      onNotice("Срок отправки этого задания уже истёк.");
      return;
    }
    onNotice("Открываем Telegram...");
    try {
      const url = await createMemberSubmission(taskId);
      window.location.assign(url);
      onNotice(task.voiceAnswer ? "Запишите боту голосовое — на это 30 минут." : "Отправьте боту текст, фото или видео — на это 30 минут.");
    } catch (error) {
      onNotice(error instanceof Error ? error.message : "Не удалось отправить работу. Попробуйте ещё раз.");
    }
  }

  function completeInteractive(submission: Submission) {
    onNotice(`Готово! Начислено ${formatMiles(submission.points)}.`);
    void refreshData();
  }

  const loginDialog = showLogin && <div className="modal-backdrop" onClick={() => setShowLogin(false)}><div className="simple-modal" onClick={(event) => event.stopPropagation()}><button className="modal-close" onClick={() => setShowLogin(false)}>×</button><p className="eyebrow">Нужна идентификация</p><h2>Сначала представься</h2><p>Войди или создай аккаунт, чтобы отправить работу.</p><button className="primary-button full" onClick={() => { setShowLogin(false); window.scrollTo({ top: 0, behavior: "smooth" }); }}>Перейти ко входу</button></div></div>;

  const quizDialog = quizResult && <QuizResultPopup result={quizResult.result} onClose={() => { setQuizResult(null); void refreshData(); }}
    onRetry={() => { quizResult.retry(); setQuizResult(null); void refreshData(); }} />;

  return { submitTask, completeInteractive, showQuizResult, loginDialog, quizDialog };
}
