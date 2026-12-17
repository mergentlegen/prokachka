"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useLiveUpdates } from "@/frontend/shared/hooks/use-live-updates";
import { SectionBoundary } from "@/frontend/shared/SectionBoundary";
import { userScope } from "@/shared/domain/live-updates";
import { AuthScreen } from "@/frontend/features/auth/AuthScreen";
import { ApiError, refreshAuthSession, request, SIGN_OUT_FAILED, signOut } from "@/frontend/shared/api/client";
import { reviewTeamJoinRequest } from "@/frontend/shared/api/team-client";
import { Avatar } from "@/frontend/shared/Avatar";
import { ProfileDialog } from "@/frontend/features/profile/ProfileDialog";
import { PhoneBookProvider } from "@/frontend/shared/PhoneBook";
import { loadVisiblePhones } from "@/frontend/shared/api/profile-client";
import { Toast } from "@/frontend/shared/Toast";
import { TelegramConnect } from "@/frontend/features/telegram/TelegramConnect";
import { useTelegramLink } from "@/frontend/features/telegram/use-telegram-link";
import { AnnouncementsPanel } from "@/frontend/features/admin/AnnouncementsPanel";
import { StarsPanel } from "@/frontend/features/admin/StarsPanel";
import { ProgramsPanel } from "@/frontend/features/admin/ProgramsPanel";
import { ProgramEditorModal } from "./ProgramEditorModal";
import { ReadyProgramsPanel, readyPublications } from "./ReadyProgramsPanel";
import { READY_PROGRAMS } from "@/shared/domain/ready-programs";
import { ModalSheet } from "@/frontend/shared/ModalSheet";
import { ReviewsPanel } from "@/frontend/features/reviews/ReviewsPanel";
import { TaskOrderDialog } from "./TaskOrderDialog";
import { NetworkPanel } from "@/frontend/features/admin/NetworkPanel";
import { WelcomeVideoSettingsPanel } from "@/frontend/features/admin/WelcomeVideoSettingsPanel";
import { FeedbackPanel } from "@/frontend/features/feedback/FeedbackPanel";
import { WelcomeVideoGate } from "@/frontend/features/member/WelcomeVideoGate";
import { useMenuSwipe } from "@/frontend/shared/hooks/use-menu-swipe";
import type { AuthUser, TeamJoinRequest } from "@/shared/domain/types";
import { AccessDenied, TasksView, ReviewView, HistoryView } from "./AdminViews";
import { RequestsPanel } from "./RequestsPanel";
import { AdminDashboard } from "./AdminDashboard";
import { DEFAULT_REVIEW_TEMPLATES } from "./ReviewFlow";
import { PullToRefresh } from "@/frontend/shared/PullToRefresh";
import { TaskResultsSheet } from "./TaskResultsSheet";

import { adminSectionTitle, hasMentorAccess } from "./admin-sections";
import { useAdminSection } from "./use-admin-section";
import { AdminMenuButton, AdminMobileMenu, AdminSidebar, adminMenu } from "./AdminMenu";
import { useTaskEditor } from "./use-task-editor";
import { useReviewActions } from "./use-review-actions";
import { useRestoreScroll } from "@/frontend/shared/hooks/use-restore-scroll";
import { useAdminData } from "./use-admin-data";

export function AdminApp() {
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  // The open section and its place in the address: frontend/features/admin/use-admin-section.ts.
  const { section, setSection, placeRead } = useAdminSection(authUser);
  const [feedbackVersion, setFeedbackVersion] = useState(0);
  const [feedbackNeedsReply, setFeedbackNeedsReply] = useState(0);
  // Phones of the participants this mentor may see; the server decides who.
  const [phones, setPhones] = useState<Record<string, string>>({});
  const [toast, setToast] = useState("");
  const { store, setStore, requests, setRequests, programHistory, publicationHistory, counts, networkUsers, setNetworkUsers, dataError, dataLoading, refreshData } = useAdminData(authUser, section);
  const [programEditorOpen, setProgramEditorOpen] = useState(false);
  const [taskOrderOpen, setTaskOrderOpen] = useState(false);
  // Creating, editing, copying and deleting tasks: frontend/features/admin/use-task-editor.tsx.
  const taskEditor = useTaskEditor({ authUser, store, setStore, onNotice: setToast });
  // Checking work, re-grading, ready comments, a work opened from Telegram: frontend/features/admin/use-review-actions.tsx.
  const showReviewSection = useCallback(() => setSection("review"), [setSection]);
  const review = useReviewActions({ authUser, store, setStore, refreshData, dataLoading, onNotice: setToast, onShowReviewSection: showReviewSection });
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [readyCatalogOpen, setReadyCatalogOpen] = useState(false);
  const [resultsTaskId, setResultsTaskId] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const shellRef = useRef<HTMLElement>(null);
  const openMobileMenu = useCallback(() => setMobileMenuOpen(true), []);
  useMenuSwipe(shellRef, !authLoading && hasMentorAccess(authUser) && !mobileMenuOpen && !review.isOpen && !taskEditor.isOpen && !taskOrderOpen, openMobileMenu);
  const closeMobileMenu = useCallback(() => setMobileMenuOpen(false), []);

  useRestoreScroll(placeRead && !dataLoading);

  // Answers and «Ответ не нужен» in the feedback section change this counter without a page refresh.
  const [feedbackCountVersion, setFeedbackCountVersion] = useState(0);
  useEffect(() => {
    if (!authUser || !(authUser.role === "admin" || authUser.canReview)) return;
    let active = true;
    void request<{ counts: { needsReply: number } }>("/api/feedback?scope=mentor&summary=1", { cache: "no-store" })
      .then(({ counts }) => { if (active) setFeedbackNeedsReply(counts.needsReply || 0); })
      .catch(() => undefined);
    return () => { active = false; };
  }, [authUser?.id, authUser?.role, authUser?.canReview, feedbackVersion, feedbackCountVersion]);

  // Re-read on the sections where mentors call or write to participants.
  const phonesViewer = authUser && hasMentorAccess(authUser) && (authUser.role === "admin" || authUser.canReview) ? authUser.id : "";
  useEffect(() => {
    if (!phonesViewer || !["network", "review", "history", "dashboard"].includes(section)) return;
    let active = true;
    void loadVisiblePhones().then((list) => { if (active) setPhones(list); }).catch(() => undefined);
    return () => { active = false; };
  }, [phonesViewer, section]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function restoreAdmin() {
      try {
        const nextUser = await refreshAuthSession();
        if (cancelled) return;
        setAuthUser(nextUser);
        if (nextUser.role === "ceo") { window.location.href = "/ceo"; return; }
        if (!hasMentorAccess(nextUser)) return;
      } catch {
        if (!cancelled) setToast("Не удалось загрузить данные панели.");
      } finally {
        if (!cancelled) {
          setAuthLoading(false);
        }
      }
    }
    void restoreAdmin();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(""), 3000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useLiveUpdates(authUser, async (topics) => {
    try {
      if (topics.includes("feedback") || topics.includes("resync")) setFeedbackVersion((value) => value + 1);
      if (topics.includes("session") || topics.includes("resync")) {
        const currentUser = await refreshAuthSession();
        setAuthUser(currentUser);
        if (userScope(currentUser) !== userScope(authUser)) {
          review.reset();
          taskEditor.reset();
          setTaskOrderOpen(false);
          setSection("dashboard");
          return;
        }
      }
      await refreshData();
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) { setAuthUser(null); review.reset(); taskEditor.reset(); }
    }
  });

  const telegram = useTelegramLink({ user: authUser, setUser: setAuthUser, onNotice: setToast,
    texts: { linked: "Telegram привязан.", unlinked: "Telegram отвязан. Чтобы снова получать уведомления о работах, привяжите его заново." } });

  const pendingRequests = requests.filter((request) => request.status === "pending");

  async function logout() {
    if (!await signOut()) { setToast(SIGN_OUT_FAILED); return; }
    window.location.href = "/";
  }

  async function reviewRequest(teamRequest: TeamJoinRequest, status: "approved" | "rejected") {
    try {
      const updated = await reviewTeamJoinRequest(teamRequest.id, status);
      setRequests((current) => current.map((item) => item.id === updated.id ? updated : item));
      void refreshData();
      setToast(status === "approved" ? "Участник принят в команду." : "Заявка отклонена.");
      return true;
    } catch {
      setToast("Не удалось обработать заявку.");
      return false;
    }
  }

  function handleAuthenticated(nextUser: AuthUser) {
    setAuthUser(nextUser);
    if (nextUser.role === "ceo") window.location.href = "/ceo";
  }

  if (authLoading) return <div className="auth-loading">Загрузка профиля...</div>;
  if (!authUser) return <AuthScreen onAuthenticated={handleAuthenticated} initialMode="login" />;
  if (!hasMentorAccess(authUser)) return <AccessDenied onLogout={logout} />;

  const canPublishContent = authUser.role === "admin" || Boolean(authUser.canPublishTasks);
  const canReview = authUser.role === "admin" || Boolean(authUser.canReview);
  const queue = review.queue;
  const menu = adminMenu(authUser, { pending: counts.pending, feedbackNeedsReply, requests: counts.requests });
  const telegramConnect = <TelegramConnect linked={authUser.telegramLinked} busy={telegram.busy} onLink={telegram.link} onRefresh={telegram.check} />;

  return <PhoneBookProvider phones={phones}><main className="admin-shell" ref={shellRef}>
    <header className="admin-topbar"><AdminMenuButton menu={menu} open={mobileMenuOpen} onOpen={() => setMobileMenuOpen(true)} /><a className="brand" href="/"><img className="brand-logo" src="/brand/logo.svg" alt="Прокачка" /></a><div className="admin-top-actions"><a className="admin-back-link" href="/">← Обычный интерфейс</a><button type="button" className="avatar-button" aria-label="Открыть профиль" onClick={() => setProfileOpen(true)}><Avatar name={authUser.name} src={authUser.avatarUrl} className="header-avatar" eager /></button></div></header>
    <div className="admin-layout">
      <AdminSidebar menu={menu} section={section} onSelect={setSection} telegram={telegramConnect} onLogout={logout} />
      <section className={`admin-content${section === "feedback" ? " admin-content-feedback" : ""}`}><div className="admin-heading"><div><p className="eyebrow">Панель наставника</p><h1>{adminSectionTitle(section, authUser.name)}</h1></div><div className="admin-heading-actions">{section === "tasks" && canPublishContent && <><button type="button" className="button button-edit admin-secondary-button" onClick={() => setTaskOrderOpen(true)}>↕ Порядок</button><button type="button" className="admin-create-button" onClick={() => taskEditor.open()}><span aria-hidden="true">+</span>Создать задание</button></>}{section === "programs" && canPublishContent && <button type="button" className="admin-create-button" onClick={() => setProgramEditorOpen(true)}><span aria-hidden="true">+</span>Создать программу</button>}</div></div>
        <SectionBoundary key={section} loading={dataLoading} error={dataError} onRetry={() => void refreshData()}>
        {section === "dashboard" && <AdminDashboard store={store} queue={queue} feedbackNeedsReply={feedbackNeedsReply} requests={counts.requests} canReview={canReview} now={now} onNavigate={setSection} />}
        {section === "tasks" && <div className="programs-panel">
          <button type="button" className="ready-catalog-row" onClick={() => setReadyCatalogOpen(true)}>
            <span className="ready-catalog-icon" aria-hidden="true">✦</span>
            <span className="ready-catalog-text"><strong>Готовые игры и тесты</strong><small>Добавлено {readyPublications(store.programs, authUser.id, authUser.role === "admin").filter((program) => program.isActive).length} из {READY_PROGRAMS.length}</small></span>
            <span className="ready-catalog-open">Открыть каталог <span aria-hidden="true">→</span></span>
          </button>
          <TasksView store={store} onOpenResults={(task) => setResultsTaskId(task.id)} onReview={authUser.role === "admin" || authUser.canReview ? (task) => review.startTask(task.id) : undefined} actorId={authUser.id} canManageAll={authUser.role === "admin"} onToggle={taskEditor.toggle} onEdit={taskEditor.open} onCopy={taskEditor.copy} onRemove={taskEditor.remove} onPin={(task) => void taskEditor.pin(task)} busyId={taskEditor.busyId} />
        </div>}
        {section === "review" && <ReviewView store={store} submissions={queue} onReview={(submission, intent) => review.startFlow({ startId: submission.id, intent })} onStart={review.startQueue} onEditTemplates={review.templates.canEdit ? review.editTemplates : undefined} />}
{section === "feedback" && <FeedbackPanel viewerId={authUser.id} mentor refreshKey={feedbackVersion} templates={review.templates.list.length ? review.templates.list : DEFAULT_REVIEW_TEMPLATES} onOpenSubmission={review.openSubmission} onReview={review.openSubmission} onChange={() => setFeedbackCountVersion((value) => value + 1)} selectedThreadId={typeof window !== "undefined" ? new URLSearchParams(window.location?.search || "").get("feedback") : null} />}
        {section === "history" && <HistoryView store={store} programs={programHistory} publications={publicationHistory} onReview={review.openReview} actorId={authUser.id} canNudge={authUser.role === "admin" || authUser.canReview || authUser.canPublishTasks} onNotice={setToast} onComplete={authUser.role === "admin" || authUser.canReview ? review.openCompletion : undefined} />}{section === "programs" && <ProgramsPanel history={programHistory} taskBusyId={taskEditor.busyId} onEditTask={(task) => taskEditor.open(task)} onCopyTask={taskEditor.copy} onAddStep={(program) => taskEditor.open(undefined, program)} onToggleTask={taskEditor.toggle} onRemoveTask={taskEditor.remove} programs={store.programs} tasks={store.tasks} actorId={authUser.id} canManageAll={authUser.role === "admin"} onChange={(programs, tasks) => setStore((current) => ({ ...current, programs, tasks }))} onError={setToast} />}{section === "announcements" && <AnnouncementsPanel announcements={store.announcements} users={store.users} actorId={authUser.id} canManageAll={authUser.role === "admin"} onChange={(announcements) => setStore((current) => ({ ...current, announcements }))} onError={setToast} onNotice={setToast} />}{section === "stars" && <StarsPanel actorId={authUser.id} users={store.users} awards={store.starAwards} onChange={(starAwards) => setStore((current) => ({ ...current, starAwards }))} onError={setToast} />}
        {section === "requests" && <RequestsPanel requests={pendingRequests} users={store.users} onReview={reviewRequest} />}
        {section === "network" && <NetworkPanel authUser={authUser} users={networkUsers} onChange={setNetworkUsers} onError={setToast} />}
        {section === "welcome-video" && canPublishContent && <WelcomeVideoSettingsPanel user={authUser} />}
        {section === "reviews" && <ReviewsPanel canWrite={Boolean(authUser.teamId)} onNotice={setToast} heading={false} />}
        </SectionBoundary>
      </section>
    </div>
    <AdminMobileMenu menu={menu} user={authUser} section={section} open={mobileMenuOpen} onClose={closeMobileMenu} onSelect={setSection} onOpenProfile={() => setProfileOpen(true)} telegram={telegramConnect} onLogout={logout} />
    {profileOpen && <ProfileDialog user={authUser} onNotice={setToast} mentor={{ pending: counts.pending, onOpenReview: () => { setProfileOpen(false); setSection("review"); }, telegramBusy: telegram.busy, onLinkTelegram: () => void telegram.link(), onRefreshTelegram: () => telegram.check(false), onUnlinkTelegram: telegram.unlink }} onClose={() => setProfileOpen(false)} onSaved={(updated) => { setAuthUser(updated); setToast("Профиль обновлён."); void refreshData(); }} />}
    {taskOrderOpen && <TaskOrderDialog onClose={() => setTaskOrderOpen(false)} onSaved={() => { setTaskOrderOpen(false); setToast("Порядок заданий сохранён."); void refreshData(); }} />}
    {programEditorOpen && <ProgramEditorModal userId={authUser.id} onClose={() => setProgramEditorOpen(false)} onError={setToast} onCreated={(program, tasks) => setStore((current) => ({ ...current, programs: [...current.programs, program], tasks: [...current.tasks, ...tasks] }))} />}
    {toast && <Toast message={toast} onClose={() => setToast("")} />}
    <PullToRefresh onRefresh={async () => { setFeedbackVersion((value) => value + 1); await refreshData(); }} />
    {readyCatalogOpen && <ModalSheet title="Готовые игры и тесты" tall onClose={() => setReadyCatalogOpen(false)}>
      <ReadyProgramsPanel embedded programs={store.programs} tasks={store.tasks} actorId={authUser.id} canManageAll={authUser.role === "admin"} onChange={(programs, tasks) => setStore((current) => ({ ...current, programs, tasks }))} onError={setToast} />
    </ModalSheet>}
    {resultsTaskId && store.tasks.some((task) => task.id === resultsTaskId) && <TaskResultsSheet task={store.tasks.find((task) => task.id === resultsTaskId)!} store={store} actorId={authUser.id}
      canNudge={authUser.role === "admin" || authUser.canReview || authUser.canPublishTasks} onNotice={setToast}
      onReview={review.openReview} onComplete={authUser.role === "admin" || authUser.canReview ? review.openCompletion : undefined} onClose={() => setResultsTaskId("")} />}
    {review.dialogs}
    {taskEditor.dialogs}
  </main><WelcomeVideoGate user={authUser} /></PhoneBookProvider>;
}

