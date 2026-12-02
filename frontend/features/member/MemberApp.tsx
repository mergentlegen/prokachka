"use client";

import { useCallback, useEffect, useState } from "react";
import { TaskCard } from "./TaskCard";
import { QuizResultContext, QuizResultPopup, type QuizResult } from "./TaskQuiz";
import { MoreMenu } from "./MoreMenu";
import { ReviewsPanel } from "@/frontend/features/reviews/ReviewsPanel";
import { ProgramModules } from "./ProgramModules";
import { FeedbackPanel } from "@/frontend/features/feedback/FeedbackPanel";
import { compareTaskFeed } from "@/shared/domain/task-feed-order";
import { Avatar } from "@/frontend/shared/Avatar";
import { MemberProfile } from "./MemberProfile";
import { unlinkTelegram } from "@/frontend/shared/api/profile-client";
import { Toast } from "@/frontend/shared/Toast";
import { MemberNetwork } from "@/frontend/features/member/MemberNetwork";
import { HomeOverview } from "./HomeOverview";
import { RankingBoard, type RatingMetric } from "./RankingBoard";
import { ScoreCard } from "./ScoreCard";
import { LevelArchive, LevelSwitch } from "./LevelArchive";
import { levelHasOnlyPrograms } from "@/shared/domain/levels";
import { LevelUpScreen } from "./LevelUpScreen";
import { markLevelSeen } from "@/frontend/shared/api/client";
import { CelebrationWatcher } from "./Celebration";
import { MemberBottomNav, memberNavIcons, memberNavItems } from "./MemberNav";
import { latestSubmissions, plural, taskState, type TaskState } from "./member-progress";
import { PullToRefresh } from "@/frontend/shared/PullToRefresh";
import { useLiveUpdates } from "@/frontend/shared/hooks/use-live-updates";
import { useRestoreScroll } from "@/frontend/shared/hooks/use-restore-scroll";
import { readPageParam, writePageParam } from "@/frontend/shared/lib/page-state";
import { SectionBoundary } from "@/frontend/shared/SectionBoundary";
import { userScope } from "@/shared/domain/live-updates";
import { useMemberData, type MemberTab } from "./use-member-data";
import { AuthScreen } from "@/frontend/features/auth/AuthScreen";
import { WelcomeVideoGate } from "@/frontend/features/member/WelcomeVideoGate";
import { TeamSelectionScreen } from "@/frontend/features/teams/TeamSelectionScreen";
import { formatMiles } from "@/frontend/shared/lib/format";
import { ApiError, authFetch, clearDevSession, createMemberSubmission, createTelegramLink, loadTelegramLinkStatus, mapAuthUserToUser, refreshAuthSession, request } from "@/frontend/shared/api/client";
import { TelegramConnect } from "@/frontend/features/telegram/TelegramConnect";
import { AnnouncementsBlock } from "@/frontend/features/announcements/AnnouncementsBlock";
import { createNetworkInvitation } from "@/frontend/shared/api/network-client";
import type { AuthUser, Submission, Task, User } from "@/shared/domain/types";

function isExpired(task: Task) {
  const deadline = task.dueAt || task.deadlineAt;
  return Boolean(deadline && new Date(deadline).getTime() <= Date.now());
}

function hasMentorAccess(user: AuthUser) {
  return user.role === "admin" || Boolean(user.canReview || user.canPublishTasks);
}

function MemberSidebar({ tab, onChange, feedbackUnread }: { tab: MemberTab; onChange: (tab: MemberTab) => void; feedbackUnread: number }) {
  const items = memberNavItems;
  return <aside className="member-sidebar"><p className="eyebrow">Навигация</p><nav className="member-sidebar-nav">{items.map(([id, label]) => <button type="button" key={id} className={tab === id ? "active" : ""} onClick={() => onChange(id)} aria-current={tab === id ? "page" : undefined}><span>{memberNavIcons[id]}</span>{label}{id === "feedback" && feedbackUnread > 0 && <b className="feedback-unread-badge">{feedbackUnread}</b>}</button>)}<button type="button" className={tab === "profile" ? "active" : ""} onClick={() => onChange("profile")} aria-current={tab === "profile" ? "page" : undefined}><span>◌</span>Профиль</button>{["Наставники"].map((label) => <button type="button" key={label} className="member-sidebar-soon" disabled>{label}<small>скоро</small></button>)}</nav></aside>;
}

const pageTabs: MemberTab[] = ["home", "tasks", "feedback", "ranking", "network", "more", "reviews"];
function pageTab(value: string | null) { return pageTabs.find((item) => item === value) ?? null; }

export function MemberApp() {
  const [user, setUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [tab, setTab] = useState<MemberTab>("home");
  const [feedbackVersion, setFeedbackVersion] = useState(0);
  const [feedbackUnread, setFeedbackUnread] = useState(0);
  const [feedbackTaskId, setFeedbackTaskId] = useState<string | null>(null);
  const { store, ranking: teamRanking, starRanking, level: dataLevel, levelUp, network: networkUsers, refreshData, dataLoading, dataError } = useMemberData(user, tab);
  const [previousTab, setPreviousTab] = useState<Exclude<MemberTab, "profile">>("home");
  // The result of a test checked by itself stays on the screen until a button is pressed, even when the refreshed
  // list no longer shows the card it came from (a program moves on to the next step).
  const [quizResult, setQuizResult] = useState<{ result: QuizResult; retry: () => void } | null>(null);
  const showQuizResult = useCallback((result: QuizResult, retry: () => void) => setQuizResult({ result, retry }), []);
  const closeProfile = useCallback(() => setTab(previousTab), [previousTab]);
  function navigate(next: MemberTab) {
    if (next === "profile") {
      if (tab !== "profile") setPreviousTab(tab);
    } else window.scrollTo({ top: 0, behavior: "instant" });
    setTab(next);
  }
  async function refreshAll() { setFeedbackVersion((value) => value + 1); await refreshData(); }
  function openFeedback(taskId: string) { setFeedbackTaskId(taskId); navigate("feedback"); }
  // The open section lives in the address (?tab=ranking, ?view=programs), so a reload or a Telegram link
  // (?feedback=<thread>, ?tab=tasks) opens exactly that screen.
  const [taskView, setTaskView] = useState<"regular" | "programs">("regular");
  const [programTab, setProgramTab] = useState<string | null>(null);
  const [placeRead, setPlaceRead] = useState(false);
  useEffect(() => {
    if (!user?.id) return;
    const timer = window.setTimeout(() => {
      const target = readPageParam("feedback") ? "feedback" : pageTab(readPageParam("tab"));
      if (target) setTab(target);
      if (readPageParam("view") === "programs") setTaskView("programs");
      setProgramTab(readPageParam("program"));
      setPlaceRead(true);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [user?.id]);

  useEffect(() => {
    if (!user?.id || !user.teamId) return;
    let active = true;
    void request<{ counts: { unread: number } }>("/api/feedback?scope=personal&summary=1", { cache: "no-store" })
      .then(({ counts }) => { if (active) setFeedbackUnread(counts.unread || 0); })
      .catch(() => undefined);
    return () => { active = false; };
  }, [user?.id, user?.teamId, feedbackVersion]);
  const [taskFilter, setTaskFilter] = useState<"all" | TaskState>("all");
  useEffect(() => {
    // The profile opens over a section, so the address keeps that section.
    if (!placeRead || tab === "profile") return;
    writePageParam("tab", tab === "home" ? null : tab);
    writePageParam("view", tab === "tasks" && taskView === "programs" ? "programs" : null);
    writePageParam("program", tab === "tasks" && taskView === "programs" ? programTab : null);
    if (tab !== "feedback") writePageParam("feedback", null);
  }, [placeRead, tab, taskView, programTab]);
  useRestoreScroll(placeRead && !dataLoading);
  const [toast, setToast] = useState("");
  const [showLogin, setShowLogin] = useState(false);
  const [now, setClock] = useState(() => Date.now());
  const [telegramBusy, setTelegramBusy] = useState(false);
  const [inviteBusy, setInviteBusy] = useState(false);
  const [inviteUrl, setInviteUrl] = useState("");

  useEffect(() => {
    let cancelled = false;
    async function restoreSession() {
      try {
        const nextUser = await refreshAuthSession();
        if (nextUser.role === "ceo") { window.location.href = "/ceo"; return; }
        if (nextUser.role === "admin") { window.location.href = "/admin"; return; }
        if (cancelled) return;
        setUser(mapAuthUserToUser(nextUser));
      } catch {
        if (!cancelled) setToast("Не удалось загрузить данные. Попробуйте обновить страницу.");
      } finally {
        if (!cancelled) setAuthLoading(false);
      }
    }
    void restoreSession();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => setClock(Date.now()), 30000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(""), 3500);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useLiveUpdates(user?.teamId ? user : null, async (topics) => {
    try {
      if (topics.includes("feedback") || topics.includes("resync")) setFeedbackVersion((value) => value + 1);
      if (topics.includes("session") || topics.includes("resync")) {
        const currentUser = await refreshAuthSession();
        setUser(mapAuthUserToUser(currentUser));
        if (currentUser.role === "ceo") { window.location.href = "/ceo"; return; }
        if (currentUser.role === "admin") { window.location.href = "/admin"; return; }
        if (userScope(currentUser) !== userScope(user)) { setTab("home"); setInviteUrl(""); return; }
      }
      await refreshData();
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) setUser(null);
    }
  });

  function openDoneTasks() {
    setTaskView("regular");
    setTaskFilter("done");
    setTab("tasks");
  }
  // Two team ratings: by miles (the place everywhere) and by stars.
  const [ratingType, setRatingType] = useState<RatingMetric>("points");
  const ranking = ratingType === "stars" ? starRanking : teamRanking;
  const currentRank = user ? teamRanking.findIndex((member) => member.id === user.id) + 1 : 0;
  const currentPoints = user ? teamRanking.find((member) => member.id === user.id)?.points ?? 0 : 0;
  const currentStars = user ? starRanking.find((member) => member.id === user.id)?.points ?? 0 : 0;
  // Each level has its own tasks; earlier levels open as a read-only archive.
  const memberLevel = dataLevel ?? 1;
  const [archiveLevel, setArchiveLevel] = useState<number | null>(null);
  const viewingArchive = archiveLevel && archiveLevel < memberLevel ? archiveLevel : null;
  // The congratulation for a new level is shown once; the server remembers it was seen.
  const [levelSeen, setLevelSeen] = useState<number | null>(null);
  const showLevelUp = levelUp && levelUp !== levelSeen ? levelUp : null;
  function closeLevelUp(openTeam: boolean) {
    if (!showLevelUp) return;
    setLevelSeen(showLevelUp);
    void markLevelSeen().catch(() => undefined);
    if (openTeam) navigate("network");
  }
  const activeTasks = store.tasks.filter((task) => task.isActive && (task.publicationType === "sequential" || !isExpired(task))).sort(compareTaskFeed);
  const programModules = store.programModules || [];
  // «Исправить работу» in a conversation: the task card, inside its program when it is a program step.
  function openTaskFromFeedback(taskId: string) {
    const task = activeTasks.find((item) => item.id === taskId);
    if (!task) { setToast("Это задание уже закрыто."); return; }
    if (task.publicationType === "sequential") {
      setTaskView("programs");
      const programModule = programModules.find((item) => item.steps.some((step) => step.id === taskId));
      if (programModule) setProgramTab(programModule.id);
    } else setTaskView("regular");
    navigate("tasks");
    window.setTimeout(() => document.getElementById("task-" + taskId)?.scrollIntoView({ behavior: "smooth", block: "center" }), 450);
  }
  // From level 2 on there are programs only: no «Задания / Программы» switch.
  const onlyPrograms = levelHasOnlyPrograms(memberLevel);
  const shownView = onlyPrograms ? "programs" : taskView;
  const visibleTasks = activeTasks.filter((task) => shownView === "programs" ? task.publicationType === "sequential" : task.publicationType !== "sequential");
  const latestByTask = latestSubmissions(store.submissions, user?.id || "");
  const taskCounts = { todo: 0, review: 0, done: 0, closed: 0 };
  visibleTasks.forEach((task) => { taskCounts[taskState(task, latestByTask.get(task.id), now)]++; });
  const activeFilter = taskFilter !== "all" && taskCounts[taskFilter] ? taskFilter : "all";
  const shownTasks = activeFilter === "all" ? visibleTasks : visibleTasks.filter((task) => taskState(task, latestByTask.get(task.id), now) === activeFilter);
  const taskFilters: Array<["all" | TaskState, string, number]> = [["all", "Все", visibleTasks.length], ["todo", "Нужно сделать", taskCounts.todo], ["review", "На проверке", taskCounts.review], ["done", "Готово", taskCounts.done]];



  async function hydrateUser(nextUser: AuthUser) {
    if (nextUser.role === "ceo") { window.location.href = "/ceo"; return; }
    if (nextUser.role === "admin") { window.location.href = "/admin"; return; }
    setUser(mapAuthUserToUser(nextUser));
    setAuthLoading(false);
  }

  function handleAuthenticated(nextUser: AuthUser) {
    // The landing page's ?auth=… is only for the sign-in screen.
    writePageParam("auth", null);
    void hydrateUser(nextUser);
  }

  async function logout() {
    clearDevSession();
    await authFetch("/api/auth/logout", { method: "POST" }).catch(() => undefined);
    window.location.href = "/";
  }

  /** `archived`: a task of an earlier level (not in the current list) whose work was returned for changes. */
  async function submitTask(taskId: string, archived?: Task) {
    if (!user) { setShowLogin(true); return; }
    if (!user.telegramId) { navigate("profile"); setToast("Сначала привяжите Telegram в профиле."); return; }
    const task = archived || store.tasks.find((item) => item.id === taskId);
    if (!task || (isExpired(task) && task.publicationType !== "sequential")) {
      setToast("Срок отправки этого задания уже истёк.");
      return;
    }
    setToast("Открываем Telegram...");
    try {
      const url = await createMemberSubmission(taskId);
      window.location.assign(url);
      setToast(task.voiceAnswer ? "Запишите боту голосовое — на это 30 минут." : "Отправьте боту текст, фото или видео — на это 30 минут.");
    } catch (error) {
      setToast(error instanceof Error ? error.message : "Не удалось отправить работу. Попробуйте ещё раз.");
    }
  }

  function completeInteractive(submission: Submission) {
    setToast(`Готово! Начислено ${formatMiles(submission.points)}.`);
    void refreshData();
  }

  async function linkTelegram() {
    if (!user) return;
    setTelegramBusy(true);
    try {
      const result = await createTelegramLink();
      if (result.linked) {
        setUser({ ...user, telegramId: result.telegramId });
        setToast("Telegram уже привязан к этому аккаунту.");
      } else if (result.url) {
        window.location.assign(result.url);
      }
    } catch {
      setToast("Не удалось создать ссылку Telegram. Попробуйте ещё раз.");
    } finally {
      setTelegramBusy(false);
    }
  }

  async function unlinkMemberTelegram() {
    if (!user) return;
    setTelegramBusy(true);
    try {
      await unlinkTelegram();
      setUser({ ...user, telegramId: undefined });
      setToast("Telegram отвязан. Чтобы снова получать уведомления, привяжи его заново.");
    } catch (error) {
      setToast(error instanceof Error ? error.message : "Не удалось отвязать Telegram.");
    } finally {
      setTelegramBusy(false);
    }
  }

  async function checkTelegram(silent = false) {
    if (!user) return;
    setTelegramBusy(true);
    try {
      const result = await loadTelegramLinkStatus();
      setUser({ ...user, telegramId: result.telegramId });
      if (!silent) setToast(result.linked ? "Telegram привязан. Можно отправлять работы." : "Telegram пока не привязан.");
    } catch {
      setToast("Не удалось проверить привязку Telegram.");
    } finally {
      setTelegramBusy(false);
    }
  }

  async function createInviteLink() {
    if (!user || !user.teamId) return;
    setInviteBusy(true);
    try {
      const result = await createNetworkInvitation();
      setInviteUrl(result.url);
      setToast("Бессрочная ссылка готова. Её можно использовать много раз.");
    } catch {
      setToast("Не удалось создать ссылку приглашения.");
    } finally {
      setInviteBusy(false);
    }
  }
  async function copyInviteLink(url: string) {
    if (!navigator.clipboard) {
      setToast("Не удалось скопировать ссылку. Скопируйте её вручную.");
      return;
    }
    try {
      await navigator.clipboard.writeText(url);
      setToast("Скопировано");
    } catch {
      setToast("Не удалось скопировать ссылку. Скопируйте её вручную.");
    }
  }
  if (authLoading) return <div className="auth-loading">Загрузка профиля...</div>;
  if (user && !user.teamId) return <TeamSelectionScreen authUser={user} onCompleted={async () => {
    try { await hydrateUser(await refreshAuthSession()); }
    catch (error) { if (error instanceof ApiError && error.status === 401) setUser(null); }
  }} />;
  if (!user) return <AuthScreen onAuthenticated={handleAuthenticated} homeHref="/" />;

  return <QuizResultContext.Provider value={showQuizResult}><main className={`app-shell member-shell member-tab-${tab === "profile" ? previousTab : tab}`}>
    <header className="topbar"><a className="brand" href="/" aria-label="На главную"><img className="brand-logo" src="/brand/logo.svg" alt="Прокачка" /></a><div className="topbar-actions">{hasMentorAccess(user) && <a className="mentor-link" href="/admin">Панель наставника</a>}<button className="logout-link" onClick={logout}>Выйти</button><button className="avatar-button" onClick={() => navigate("profile")} aria-label="Открыть профиль"><Avatar name={user.name} src={user.avatarUrl} className="header-avatar" eager /></button></div></header>
<div className="member-layout"><MemberSidebar tab={tab} onChange={navigate} feedbackUnread={feedbackUnread} /><div className="member-main">
    <section className="welcome-section page-width"><div><h1>Привет, {user.name.split(" ")[0]} <span className="wave">⌁</span></h1></div><ScoreCard metric={ratingType} miles={currentPoints} stars={currentStars} rank={currentRank} level={memberLevel} nextLevel={store.nextLevel} onOpenRanking={() => { setRatingType("points"); navigate("ranking"); }} /></section>
<div className="page-width content-grid"><SectionBoundary loading={tab !== "profile" && dataLoading} error={tab !== "profile" ? dataError : undefined} onRetry={() => void refreshData()}><section className="main-column"><div className="member-section member-section-announcements"><HomeOverview userId={user.id} tasks={activeTasks} submissions={store.submissions} ranking={teamRanking} feedbackUnread={feedbackUnread} now={now} onOpen={(next) => { if (next === "ranking") setRatingType("points"); if (next === "tasks") setTaskFilter("todo"); navigate(next); }} />
        <AnnouncementsBlock announcements={store.announcements} userId={user.id} /></div><div className="member-section member-section-more"><MoreMenu onOpen={navigate} /></div><div className="member-section member-section-reviews"><button type="button" className="member-back-more" onClick={() => navigate("more")}><span aria-hidden="true">‹</span> Ещё</button>{tab === "reviews" && <ReviewsPanel canWrite={Boolean(user.teamId)} onNotice={setToast} />}</div><div className="member-section member-section-network"><button type="button" className="member-back-more" onClick={() => navigate("more")}><span aria-hidden="true">‹</span> Ещё</button><MemberNetwork users={networkUsers} currentUserId={user.id} canInvite={Boolean(user.teamId)} inviteUrl={inviteUrl} inviteBusy={inviteBusy} onCreateInvite={() => void createInviteLink()} onCopyInvite={(url) => void copyInviteLink(url)} /></div><div className="member-section member-section-feedback">{tab === "feedback" && <FeedbackPanel viewerId={user.id} refreshKey={feedbackVersion} onOpenTask={openTaskFromFeedback} selectedTaskId={feedbackTaskId} selectedThreadId={feedbackTaskId ? null : typeof window !== "undefined" ? new URLSearchParams(window.location?.search || "").get("feedback") : null} />}</div><div className="member-section member-section-tasks">{memberLevel > 1 && <LevelSwitch level={memberLevel} viewing={viewingArchive ?? memberLevel} onChange={(next) => setArchiveLevel(next < memberLevel ? next : null)} />}{viewingArchive ? <LevelArchive level={viewingArchive} latest={latestByTask} onFeedback={openFeedback} onSubmit={(task) => submitTask(task.id, task)} onProgress={() => void refreshData()} /> : <><div className="section-heading"><div><p className="eyebrow">{onlyPrograms ? `Уровень ${memberLevel}` : "Практика"}</p><h2>{onlyPrograms ? "Программы" : "Актуальные задания"}</h2></div>{!onlyPrograms && <div className="task-switch"><button className={taskView === "regular" ? "active" : ""} onClick={() => setTaskView("regular")}>Задания</button><button className={taskView === "programs" ? "active" : ""} onClick={() => setTaskView("programs")}>Программы</button></div>}<span className="task-count">{shownView === "programs" ? `${programModules.length} ${plural(programModules.length, "программа", "программы", "программ")}` : `${visibleTasks.length} ${plural(visibleTasks.length, "задание", "задания", "заданий")}`}</span></div>
        {shownView === "programs" ? <ProgramModules modules={programModules} tasks={visibleTasks} passedTasks={store.passedTasks || []} latest={latestByTask} selectedId={programTab} onSelect={setProgramTab} onFeedback={openFeedback}
          emptyText={onlyPrograms ? `Программы уровня ${memberLevel} скоро появятся.` : undefined}
          renderTask={(task, sheet) => <TaskCard task={task} submission={latestByTask.get(task.id)} onSubmit={submitTask} onFeedback={openFeedback} onInteractiveComplete={completeInteractive} onInteractiveProgress={() => void refreshData()} inModule sheetOnly={Boolean(sheet)} onClose={sheet?.onClose} />} /> : <>
        {visibleTasks.length > 0 && <div className="task-filters" role="group" aria-label="Фильтр заданий">{taskFilters.filter(([id, , count]) => id === "all" || count > 0).map(([id, label, count]) => <button type="button" key={id} className={activeFilter === id ? "active" : ""} aria-pressed={activeFilter === id} onClick={() => setTaskFilter(id)}>{label}<b>{count}</b></button>)}</div>}
        {visibleTasks.length === 0 ? <EmptyState text="Пока нет активных заданий." /> : <div className="task-list">{shownTasks.map((task) => {
      const latest = store.submissions.filter((submission) => submission.userId === user.id && submission.taskId === task.id).sort((a, b) => b.submittedAt.localeCompare(a.submittedAt))[0];
      return <TaskCard key={task.id} task={task} submission={latest} onSubmit={submitTask} onFeedback={openFeedback} onInteractiveComplete={completeInteractive} onInteractiveProgress={() => void refreshData()} />;
    })}</div>}</>}</>}<TelegramConnect telegramId={user.telegramId} busy={telegramBusy} onLink={linkTelegram} onRefresh={checkTelegram} /></div></section><aside className="side-column member-section member-section-ranking"><RankingBoard ranking={ranking} metric={ratingType} onMetric={setRatingType} userId={user.id} /></aside></SectionBoundary></div></div></div>
    <MemberBottomNav tab={tab} onChange={navigate} feedbackUnread={feedbackUnread} />
    {tab === "profile" && <MemberProfile loading={dataLoading} error={dataError} onRetry={() => void refreshData()} user={user} store={store} rank={currentRank} level={memberLevel} points={currentPoints} stars={store.starAwards.filter((award) => award.userId === user.id).reduce((sum, award) => sum + award.stars, 0)} telegramBusy={telegramBusy} onLinkTelegram={linkTelegram} onRefreshTelegram={checkTelegram} inviteUrl={inviteUrl} inviteBusy={inviteBusy} onCreateInvite={createInviteLink} onCopyInvite={copyInviteLink} onProfileSaved={(updated) => { setUser(mapAuthUserToUser(updated)); setToast("Профиль обновлён."); void refreshData(); }} onNotice={setToast} onOpenDone={openDoneTasks} onOpenRanking={() => navigate("ranking")} onUnlinkTelegram={unlinkMemberTelegram} onClose={closeProfile} onLogout={logout} />}
    {showLogin && <div className="modal-backdrop" onClick={() => setShowLogin(false)}><div className="simple-modal" onClick={(event) => event.stopPropagation()}><button className="modal-close" onClick={() => setShowLogin(false)}>×</button><p className="eyebrow">Нужна идентификация</p><h2>Сначала представься</h2><p>Войди или создай аккаунт, чтобы отправить работу.</p><button className="primary-button full" onClick={() => { setShowLogin(false); window.scrollTo({ top: 0, behavior: "smooth" }); }}>Перейти ко входу</button></div></div>}
    {toast && <Toast message={toast} onClose={() => setToast("")} />}<PullToRefresh onRefresh={refreshAll} /><CelebrationWatcher userId={user.id} submissions={store.submissions} rank={currentRank} />
    {quizResult && <QuizResultPopup result={quizResult.result} onClose={() => { setQuizResult(null); void refreshData(); }}
      onRetry={() => { quizResult.retry(); setQuizResult(null); void refreshData(); }} />}
    {showLevelUp && <LevelUpScreen level={showLevelUp} onTeam={() => closeLevelUp(true)} onClose={() => closeLevelUp(false)} />}
  </main><WelcomeVideoGate user={user} /></QuizResultContext.Provider>;
}

function EmptyState({ text }: { text: string }) { return <div className="empty-state"><span>◌</span><p>{text}</p></div>; }

