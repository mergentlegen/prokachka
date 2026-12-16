"use client";

import { useCallback, useEffect, useState } from "react";
import { readPageParam, writePageParam } from "@/frontend/shared/lib/page-state";
import type { MemberTab } from "./use-member-data";

// Where the participant is: the open tab, «Задания / Программы» and the open program. It lives in the address
// (?tab=ranking, ?view=programs, ?program=<id>), so a reload or a Telegram link (?feedback=<thread>, ?tab=tasks)
// opens exactly that screen. `placeRead` turns true once the address has been read.

const pageTabs: MemberTab[] = ["home", "tasks", "feedback", "ranking", "network", "more", "reviews"];
function pageTab(value: string | null) { return pageTabs.find((item) => item === value) ?? null; }

export function useMemberPlace(userId: string | undefined) {
  const [tab, setTab] = useState<MemberTab>("home");
  // The profile opens over a section; closing it returns there.
  const [previousTab, setPreviousTab] = useState<Exclude<MemberTab, "profile">>("home");
  const [taskView, setTaskView] = useState<"regular" | "programs">("regular");
  const [programTab, setProgramTab] = useState<string | null>(null);
  const [placeRead, setPlaceRead] = useState(false);

  const closeProfile = useCallback(() => setTab(previousTab), [previousTab]);
  function navigate(next: MemberTab) {
    if (next === "profile") {
      if (tab !== "profile") setPreviousTab(tab);
    } else window.scrollTo({ top: 0, behavior: "instant" });
    setTab(next);
  }

  useEffect(() => {
    if (!userId) return;
    const timer = window.setTimeout(() => {
      const target = readPageParam("feedback") ? "feedback" : pageTab(readPageParam("tab"));
      if (target) setTab(target);
      if (readPageParam("view") === "programs") setTaskView("programs");
      setProgramTab(readPageParam("program"));
      setPlaceRead(true);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [userId]);

  useEffect(() => {
    // The profile opens over a section, so the address keeps that section.
    if (!placeRead || tab === "profile") return;
    writePageParam("tab", tab === "home" ? null : tab);
    writePageParam("view", tab === "tasks" && taskView === "programs" ? "programs" : null);
    writePageParam("program", tab === "tasks" && taskView === "programs" ? programTab : null);
    if (tab !== "feedback") writePageParam("feedback", null);
  }, [placeRead, tab, taskView, programTab]);

  return { tab, setTab, previousTab, navigate, closeProfile, taskView, setTaskView, programTab, setProgramTab, placeRead };
}
