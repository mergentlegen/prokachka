"use client";

import { useState } from "react";
import { createTelegramLink, loadTelegramLinkStatus } from "@/frontend/shared/api/client";
import { unlinkTelegram } from "@/frontend/shared/api/profile-client";

// Linking, checking and unlinking Telegram for the signed-in person, shared by the mentor panel and the participant screen.
// Only two messages differ between them, so each screen passes its own.

export function useTelegramLink<U extends { telegramId?: string }>({ user, setUser, onNotice, texts }: {
  user: U | null;
  setUser: (user: U) => void;
  onNotice: (message: string) => void;
  texts: { linked: string; unlinked: string };
}) {
  const [busy, setBusy] = useState(false);

  async function link() {
    if (!user) return;
    setBusy(true);
    try {
      const result = await createTelegramLink();
      if (result.linked) {
        setUser({ ...user, telegramId: result.telegramId });
        onNotice("Telegram уже привязан к этому аккаунту.");
      } else if (result.url) {
        window.location.assign(result.url);
      }
    } catch {
      onNotice("Не удалось создать ссылку Telegram. Попробуйте ещё раз.");
    } finally {
      setBusy(false);
    }
  }

  async function unlink() {
    if (!user) return;
    setBusy(true);
    try {
      await unlinkTelegram();
      setUser({ ...user, telegramId: undefined });
      onNotice(texts.unlinked);
    } catch (error) {
      onNotice(error instanceof Error ? error.message : "Не удалось отвязать Telegram.");
    } finally {
      setBusy(false);
    }
  }

  /** `silent` — check without a message, e.g. on return from Telegram. */
  async function check(silent = false) {
    if (!user) return;
    setBusy(true);
    try {
      const result = await loadTelegramLinkStatus();
      setUser({ ...user, telegramId: result.telegramId });
      if (!silent) onNotice(result.linked ? texts.linked : "Telegram пока не привязан.");
    } catch {
      onNotice("Не удалось проверить привязку Telegram.");
    } finally {
      setBusy(false);
    }
  }

  return { busy, link, unlink, check };
}
