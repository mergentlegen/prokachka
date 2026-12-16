"use client";

import type { ReactNode } from "react";
import type { AuthUser } from "@/shared/domain/types";
import { Avatar } from "@/frontend/shared/Avatar";
import { MobileDrawer } from "@/frontend/shared/MobileDrawer";
import { adminIcons, homeIcon, logoutIcon, profileIcon } from "./AdminIcons";
import { ADMIN_MENU_SECTIONS, adminSectionAllowed, type AdminSection } from "./admin-sections";

// The mentor panel's menu: the side menu on a computer, the drawer and its button on a phone.

export type AdminMenuCounts = { pending: number; feedbackNeedsReply: number; requests: number };

/** Sections this mentor sees, how many things wait in each, and the total on the phone menu button. */
export function adminMenu(viewer: AuthUser, counts: AdminMenuCounts) {
  const canReview = viewer.role === "admin" || Boolean(viewer.canReview);
  const sections = ADMIN_MENU_SECTIONS.filter(([id]) => adminSectionAllowed(id, viewer));
  const count = (id: AdminSection) => id === "review" ? counts.pending : id === "feedback" ? counts.feedbackNeedsReply : id === "requests" ? counts.requests : 0;
  return { canReview, sections, count, badge: canReview ? counts.pending + counts.feedbackNeedsReply + counts.requests : 0 };
}

type Menu = ReturnType<typeof adminMenu>;

export function AdminMenuButton({ menu, open, onOpen }: { menu: Menu; open: boolean; onOpen: () => void }) {
  return <button type="button" className="admin-mobile-menu-button" aria-label={menu.badge ? `Открыть меню, ждут внимания: ${menu.badge}` : "Открыть меню"} aria-expanded={open} aria-controls="mentor-mobile-menu" onClick={onOpen}><span /><span /><span />{menu.badge > 0 && <b className="admin-menu-badge">{menu.badge > 99 ? "99+" : menu.badge}</b>}</button>;
}

export function AdminSidebar({ menu, section, onSelect, telegram, onLogout }: {
  menu: Menu; section: AdminSection; onSelect: (section: AdminSection) => void; telegram: ReactNode; onLogout: () => void;
}) {
  return <aside className="admin-sidebar"><p className="eyebrow">Управление</p><nav>
    {menu.sections.map(([id, label]) => <button key={id} className={section === id ? "active" : ""} onClick={() => onSelect(id)}><span>{adminIcons[id]}</span>{label}{menu.count(id) > 0 && <b>{menu.count(id)}</b>}</button>)}
    {menu.canReview && <button className={section === "requests" ? "active" : ""} onClick={() => onSelect("requests")}><span>{adminIcons.requests}</span>Заявки{menu.count("requests") > 0 && <b>{menu.count("requests")}</b>}</button>}
  </nav>
    <div className="admin-sidebar-footer">{telegram}<button type="button" className="logout-button" onClick={onLogout}><span>{logoutIcon}</span>Выйти</button></div>
  </aside>;
}

export function AdminMobileMenu({ menu, user, section, open, onClose, onSelect, onOpenProfile, telegram, onLogout }: {
  menu: Menu; user: AuthUser; section: AdminSection; open: boolean; onClose: () => void; onSelect: (section: AdminSection) => void;
  onOpenProfile: () => void; telegram: ReactNode; onLogout: () => void;
}) {
  const items: Array<readonly [AdminSection, string]> = [...menu.sections, ...(menu.canReview ? [["requests", "Заявки"] as const] : [])];
  return <MobileDrawer open={open} onClose={onClose}>
    <button type="button" className="admin-drawer-profile" onClick={() => { onOpenProfile(); onClose(); }}><Avatar name={user.name} src={user.avatarUrl} className="admin-drawer-avatar" /><span><strong>{user.name}</strong><small>Мой профиль</small></span><i aria-hidden="true">{profileIcon}</i></button>
    <nav className="admin-drawer-grid" aria-label="Разделы">
      {items.map(([id, label]) => <button type="button" key={id} className={section === id ? "active" : ""} aria-current={section === id ? "page" : undefined} onClick={() => { onSelect(id); onClose(); }}>
        <span className="admin-drawer-icon">{adminIcons[id]}</span><span className="admin-drawer-label">{id === "welcome-video" ? "Видео" : label}</span>{menu.count(id) > 0 && <b>{menu.count(id)}</b>}
      </button>)}
    </nav>
    <div className="admin-drawer-footer">
      {telegram}
      <a className="admin-drawer-link" href="/" onClick={onClose}><span>{homeIcon}</span>Обычный интерфейс</a>
      <button type="button" className="admin-drawer-link admin-drawer-logout" onClick={onLogout}><span>{logoutIcon}</span>Выйти</button>
    </div>
  </MobileDrawer>;
}
