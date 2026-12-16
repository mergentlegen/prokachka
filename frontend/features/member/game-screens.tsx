"use client";

import { lazy, Suspense, type ComponentType, type LazyExoticComponent } from "react";
import type { Submission, TaskInteractiveKind } from "@/shared/domain/types";
import type { ObjectionTrainerData } from "@/shared/domain/objection-trainer";
import styles from "./TaskCard.module.css";

// The screen of every game, loaded only when the game is opened. Before, the code and texts of all games came with
// the first page (1.4 MB of scripts), though most visits open none of them. A key of the games registry
// (shared/domain/game-registry.ts) without a line in GAME_SCREEN_LOADERS does not compile.

export type GameScreenProps = { taskId: string; onCompleted?: (submission: Submission) => void; onProgress?: () => void };
type Loader<P> = () => Promise<ComponentType<P>>;

const trainer = (data: () => Promise<ObjectionTrainerData>): Loader<GameScreenProps> => async () => {
  const [{ ObjectionTrainer }, rounds] = await Promise.all([import("./ObjectionTrainer"), data()]);
  return function Trainer(props: GameScreenProps) { return <ObjectionTrainer trainer={rounds} {...props} />; };
};

/** How to load each game's screen. Tests resolve these in advance to render cards synchronously. */
export const GAME_SCREEN_LOADERS: Record<TaskInteractiveKind, Loader<GameScreenProps>> = {
  "dream-plan": () => import("./DreamPlanGame").then((m) => m.DreamPlanGame),
  "starter-rules": () => import("./StarterRulesGame").then((m) => m.StarterRulesGame),
  "heart-survey": () => import("./HeartSurvey").then((m) => m.HeartSurvey),
  "company-voyage": () => import("./CompanyVoyageGame").then((m) => m.CompanyVoyageGame),
  "captain-cruise": () => import("./CaptainCruiseGame").then((m) => m.CaptainCruiseGame),
  "count-your-dream": () => import("./CountYourDreamGame").then((m) => m.CountYourDreamGame),
  "dream-route": () => import("./DreamRouteGame").then((m) => m.DreamRouteGame),
  "first-year": () => import("./FirstYearGame").then((m) => m.FirstYearGame),
  "safety-watch": () => import("./SafetyWatchGame").then((m) => m.SafetyWatchGame),
  "free-membership": () => import("./FreeMembershipGame").then((m) => m.FreeMembershipGame),
  "marketing-director": () => import("./MarketingDirectorGame").then((m) => m.MarketingDirectorGame),
  "final-voyage-1": () => import("./FinalVoyageGame").then((m) => m.FinalVoyageGame),
  podumayu: trainer(() => import("@/shared/domain/podumayu").then((m) => m.PODUMAYU_TRAINER)),
  dorogo: trainer(() => import("@/shared/domain/dorogo").then((m) => m.DOROGO_TRAINER)),
  piramida: trainer(() => import("@/shared/domain/piramida").then((m) => m.PIRAMIDA_TRAINER)),
  garantii: trainer(() => import("@/shared/domain/garantii").then((m) => m.GARANTII_TRAINER)),
  bally: trainer(() => import("@/shared/domain/bally").then((m) => m.BALLY_TRAINER)),
  deshevle: trainer(() => import("@/shared/domain/deshevle").then((m) => m.DESHEVLE_TRAINER)),
  strah: trainer(() => import("@/shared/domain/strah").then((m) => m.STRAH_TRAINER)),
  vremya: trainer(() => import("@/shared/domain/vremya").then((m) => m.VREMYA_TRAINER)),
  semya: trainer(() => import("@/shared/domain/semya").then((m) => m.SEMYA_TRAINER)),
  setevoy: trainer(() => import("@/shared/domain/setevoy").then((m) => m.SETEVOY_TRAINER)),
  nepoluchitsya: trainer(() => import("@/shared/domain/nepoluchitsya").then((m) => m.NEPOLUCHITSYA_TRAINER)),
  zarabotok: trainer(() => import("@/shared/domain/zarabotok").then((m) => m.ZARABOTOK_TRAINER)),
  biznes: trainer(() => import("@/shared/domain/biznes").then((m) => m.BIZNES_TRAINER)),
  kompaniya: trainer(() => import("@/shared/domain/kompaniya").then((m) => m.KOMPANIYA_TRAINER)),
  kaverznye: trainer(() => import("@/shared/domain/kaverznye").then((m) => m.KAVERZNYE_TRAINER)),
};

export type MaterialProps = { onBack: () => void; archive?: boolean };
/** Reading pages of games of an earlier level that were never played. */
export const ARCHIVE_MATERIAL_LOADERS: Partial<Record<TaskInteractiveKind, Loader<MaterialProps>>> = {
  "captain-cruise": () => import("./GameMaterial").then((m) => m.CaptainCruiseMaterial),
  "safety-watch": () => import("./GameMaterial").then((m) => m.SafetyWatchMaterial),
  "first-year": () => import("./GameMaterial").then((m) => m.FirstYearMaterial),
  "free-membership": () => import("./GameMaterial").then((m) => m.FreeMembershipMaterial),
  "marketing-director": () => import("./GameMaterial").then((m) => m.MarketingDirectorMaterial),
};
export type MaterialButtonProps = { onClick: () => void; label?: string; hint?: string };
export const loadMaterialButton: Loader<MaterialButtonProps> = () => import("./GameMaterial").then((m) => m.MaterialButton);

// Lazy components are made once, here: nothing is downloaded until one is drawn.
const lazyOf = <P,>(load: Loader<P>): LazyExoticComponent<ComponentType<P>> => lazy(async () => ({ default: await load() }));
const mapLazy = <P,>(loaders: Partial<Record<TaskInteractiveKind, Loader<P>>>) =>
  Object.fromEntries(Object.entries(loaders).map(([kind, load]) => [kind, lazyOf(load as Loader<P>)])) as Partial<Record<TaskInteractiveKind, LazyExoticComponent<ComponentType<P>>>>;
const SCREENS = mapLazy(GAME_SCREEN_LOADERS);
const MATERIALS = mapLazy(ARCHIVE_MATERIAL_LOADERS);
const MaterialButton = lazyOf(loadMaterialButton);

function Loading() {
  return <p className={styles.waiting} role="status">Загружаем игру…</p>;
}

/** The game of a task. While its code arrives (once per visit, a fraction of a second), a short line is shown. */
export function GameScreen({ kind, ...props }: GameScreenProps & { kind: TaskInteractiveKind }) {
  const Screen = Object.hasOwn(SCREENS, kind) ? SCREENS[kind] : undefined;
  // A key from an older or newer release of the site: nothing to show rather than a broken card.
  if (!Screen) return null;
  return <Suspense fallback={<Loading />}><Screen {...props} /></Suspense>;
}

export function hasArchiveMaterial(kind: TaskInteractiveKind | undefined) {
  return Boolean(kind && Object.hasOwn(ARCHIVE_MATERIAL_LOADERS, kind));
}

/** «Посмотреть материал игры» for a game of an earlier level (`open` false), or its reading page (`open` true). */
export function ArchiveMaterial({ kind, open, onOpen, onBack }: { kind: TaskInteractiveKind; open: boolean; onOpen: () => void; onBack: () => void }) {
  const Material = Object.hasOwn(MATERIALS, kind) ? MATERIALS[kind] : undefined;
  if (!Material) return null;
  return <Suspense fallback={<Loading />}>
    {open ? <Material onBack={onBack} archive /> : <MaterialButton onClick={onOpen} hint="Игра прошлого уровня — только чтение" />}
  </Suspense>;
}
