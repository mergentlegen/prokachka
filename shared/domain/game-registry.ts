/**
 * Every game of the platform, in one place: its key and the kind of engine it runs on. This file is small on purpose:
 * the participant's page reads it on every load, so a game's texts and questions never come in here.
 *
 * A new game needs:
 * 1. its data file in shared/domain (title, reward, questions);
 * 2. its key in one list below;
 * 3. its screen in frontend/features/member/game-screens.tsx — the compiler refuses the build until it is there;
 * 4. for an objection trainer, its data in shared/domain/objection-trainers.ts — the compiler asks for it too;
 * 5. its database function and its key in the tasks_interactive_kind_check constraint — tests/game-registry.test.cjs
 *    compares this file with the database migrations and fails until both agree.
 */

/** Ready games of the catalog «Готовые игры и тесты»: each is published as its own program. */
export const READY_PROGRAM_KEYS = ["dream-plan", "starter-rules", "heart-survey", "company-voyage", "captain-cruise", "count-your-dream", "dream-route"] as const;

/** Objection trainers: one screen (ObjectionTrainer) and one database function each, `app_<key>`. */
export const OBJECTION_TRAINER_KINDS = ["podumayu", "dorogo", "piramida", "garantii", "bally", "deshevle", "strah", "vremya", "semya", "setevoy", "nepoluchitsya", "zarabotok", "biznes", "kompaniya", "kaverznye"] as const;

/** Cabinet trainers: missions in the inCruises cabinet, then a check. */
export const CABINET_TRAINER_KINDS = ["free-membership", "marketing-director"] as const;

/** Games a mentor puts into a program as a step, in the order of the mentor's catalog. */
export const PROGRAM_GAME_KEYS = ["first-year", "safety-watch", ...CABINET_TRAINER_KINDS, "final-voyage-1", ...OBJECTION_TRAINER_KINDS] as const;

export type ReadyProgramKey = typeof READY_PROGRAM_KEYS[number];
export type ObjectionTrainerKind = typeof OBJECTION_TRAINER_KINDS[number];
export type CabinetTrainerKind = typeof CABINET_TRAINER_KINDS[number];
export type ProgramGameKey = typeof PROGRAM_GAME_KEYS[number];
export type TaskInteractiveKind = ReadyProgramKey | ProgramGameKey;

/** Every key the database accepts in tasks.interactive_kind. */
export const GAME_KINDS: readonly TaskInteractiveKind[] = [...READY_PROGRAM_KEYS, ...PROGRAM_GAME_KEYS];

const among = <T extends string>(list: readonly T[]) => (value: unknown): value is T => typeof value === "string" && (list as readonly string[]).includes(value);
export const isReadyProgramKey = among(READY_PROGRAM_KEYS);
export const isObjectionTrainerKind = among(OBJECTION_TRAINER_KINDS);
export const isCabinetTrainerKind = among(CABINET_TRAINER_KINDS);
export const isTaskInteractiveKind = among(GAME_KINDS);
