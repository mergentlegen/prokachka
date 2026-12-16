"use client";

import { useState } from "react";
import { createNetworkInvitation } from "@/frontend/shared/api/network-client";
import type { User } from "@/shared/domain/types";

// The participant's own invitation link to the team: created on request, copied with one tap.
// Shown in «Моя сеть» and in the profile.

export function useInviteLink({ user, onNotice }: { user: User | null; onNotice: (message: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [url, setUrl] = useState("");

  async function create() {
    if (!user || !user.teamId) return;
    setBusy(true);
    try {
      const result = await createNetworkInvitation();
      setUrl(result.url);
      onNotice("Бессрочная ссылка готова. Её можно использовать много раз.");
    } catch {
      onNotice("Не удалось создать ссылку приглашения.");
    } finally {
      setBusy(false);
    }
  }

  async function copy(link: string) {
    if (!navigator.clipboard) {
      onNotice("Не удалось скопировать ссылку. Скопируйте её вручную.");
      return;
    }
    try {
      await navigator.clipboard.writeText(link);
      onNotice("Скопировано");
    } catch {
      onNotice("Не удалось скопировать ссылку. Скопируйте её вручную.");
    }
  }

  /** Forgets the link, e.g. when the person or their team has changed. */
  function reset() { setUrl(""); }

  return { url, busy, create, copy, reset };
}
