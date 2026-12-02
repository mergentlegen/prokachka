"use client";

import { CountUp } from "@/frontend/shared/hooks/use-count-up";
import { milesUnit } from "@/frontend/shared/lib/format";
import { levelPreviewText, levelTitle, type LevelPreview } from "@/shared/domain/levels";
import type { RatingMetric } from "./RankingBoard";
import { plural } from "./member-progress";
import styles from "./ScoreCard.module.css";

/** The participant's own result on the home page: miles or stars (as the rating shows), the place, and what waits on level 2.
 * Miles no longer open level 2 (a mentor moves the participant), so there is no «miles left» bar. */
export function ScoreCard({ metric, miles, stars, rank, level = 1, nextLevel, onOpenRanking }: { metric: RatingMetric; miles: number; stars: number; rank: number; level?: number;
  /** What waits on level 2: names and numbers only. */ nextLevel?: LevelPreview; onOpenRanking: () => void }) {
  const waiting = levelPreviewText(nextLevel);
  return <div className={`score-card ${styles.card}`}>
    <span className="score-label">Общий результат{level > 1 && <b className={styles.level}>Уровень {level}{level === 2 ? ` · ${levelTitle(level)}` : ""}</b>}</span>
    <div className={"score-value " + (metric === "stars" ? "is-stars" : "")}><strong><CountUp value={metric === "stars" ? stars : miles} /></strong><span className="score-unit">{metric === "stars" ? `★ ${plural(stars, "звезда", "звезды", "звёзд")}` : milesUnit(miles)}</span></div>
    {level === 1 && waiting && <div className={styles.next}>
      <small className={styles.preview}><span aria-hidden="true">🔒</span> На уровне «{levelTitle(2)}» ждёт {waiting}</small>
    </div>}
    <button type="button" className={`rank-line ${styles.rank}`} onClick={onOpenRanking}>{rank ? `${rank} место в рейтинге` : "Пока нет места в рейтинге"} <i>↗</i></button>
  </div>;
}
