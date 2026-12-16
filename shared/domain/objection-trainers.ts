import type { ObjectionTrainerKind } from "@/shared/domain/game-registry";
import type { ObjectionTrainerData } from "@/shared/domain/objection-trainer";
import { PODUMAYU_TRAINER } from "@/shared/domain/podumayu";
import { DOROGO_TRAINER } from "@/shared/domain/dorogo";
import { PIRAMIDA_TRAINER } from "@/shared/domain/piramida";
import { GARANTII_TRAINER } from "@/shared/domain/garantii";
import { BALLY_TRAINER } from "@/shared/domain/bally";
import { DESHEVLE_TRAINER } from "@/shared/domain/deshevle";
import { STRAH_TRAINER } from "@/shared/domain/strah";
import { VREMYA_TRAINER } from "@/shared/domain/vremya";
import { SEMYA_TRAINER } from "@/shared/domain/semya";
import { SETEVOY_TRAINER } from "@/shared/domain/setevoy";
import { NEPOLUCHITSYA_TRAINER } from "@/shared/domain/nepoluchitsya";
import { ZARABOTOK_TRAINER } from "@/shared/domain/zarabotok";
import { BIZNES_TRAINER } from "@/shared/domain/biznes";
import { KOMPANIYA_TRAINER } from "@/shared/domain/kompaniya";
import { KAVERZNYE_TRAINER } from "@/shared/domain/kaverznye";

/**
 * Every objection trainer's rounds and texts by its key. The server checks requests against it. The participant's
 * page does not import this file: it loads one trainer at a time (game-screens.tsx). A key added to
 * OBJECTION_TRAINER_KINDS without a line here does not compile.
 */
export const OBJECTION_TRAINERS: Record<ObjectionTrainerKind, ObjectionTrainerData> = {
  podumayu: PODUMAYU_TRAINER, dorogo: DOROGO_TRAINER, piramida: PIRAMIDA_TRAINER, garantii: GARANTII_TRAINER, bally: BALLY_TRAINER,
  deshevle: DESHEVLE_TRAINER, strah: STRAH_TRAINER, vremya: VREMYA_TRAINER, semya: SEMYA_TRAINER, setevoy: SETEVOY_TRAINER,
  nepoluchitsya: NEPOLUCHITSYA_TRAINER, zarabotok: ZARABOTOK_TRAINER, biznes: BIZNES_TRAINER, kompaniya: KOMPANIYA_TRAINER, kaverznye: KAVERZNYE_TRAINER,
};
