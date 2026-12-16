"use client";

import { useEffect, useState } from "react";
import type { AuthUser } from "@/shared/domain/types";
import { readPageParam, writePageParam } from "@/frontend/shared/lib/page-state";
import { adminSectionAllowed, adminSectionFromPage, hasMentorAccess, type AdminSection } from "./admin-sections";

/**
 * The open section of the mentor panel. It lives in the address (?section=programs), so a reload or a Telegram link
 * (?feedback=<thread>) opens exactly that screen. `placeRead` turns true once the address has been read.
 */
export function useAdminSection(authUser: AuthUser | null) {
  const [section, setSection] = useState<AdminSection>("dashboard");
  const [placeRead, setPlaceRead] = useState(false);

  useEffect(() => { window.scrollTo({ top: 0, behavior: "instant" }); }, [section]);

  const viewerKey = authUser ? `${authUser.id}:${authUser.role}:${Boolean(authUser.canPublishTasks)}:${Boolean(authUser.canReview)}` : "";
  useEffect(() => {
    if (!authUser || !hasMentorAccess(authUser)) return;
    const timer = window.setTimeout(() => {
      const target = readPageParam("feedback") && adminSectionAllowed("feedback", authUser) ? "feedback" : adminSectionFromPage(readPageParam("section"), authUser);
      if (target) setSection(target);
      setPlaceRead(true);
    }, 0);
    return () => window.clearTimeout(timer);
    // Only a new person or new rights re-read the address, not every session refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewerKey]);
  useEffect(() => {
    if (!placeRead) return;
    writePageParam("section", section === "dashboard" ? null : section);
    if (section !== "feedback") writePageParam("feedback", null);
  }, [placeRead, section]);

  return { section, setSection, placeRead };
}
