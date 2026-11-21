import { useEffect, useState, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { Sidebar, type NavSection, type Organisation, type User, type SidebarFooterProps } from "./Sidebar";
import { Topbar } from "./Topbar";
import { useTheme } from "./useTheme";

export interface AppShellProps {
  brandLabel: string;
  logoSrc?: string;
  logoMarkSrc?: string;
  organization?: Organisation;
  user?: User;
  onSignOut?: () => void;
  footer?: SidebarFooterProps;
  navSections: NavSection[];
  title: string;
  subtitle?: string;
  routeSection?: string;
  statusPill?: string;
  onRefresh?: () => void;
  onMenu?: () => void;
  children: ReactNode;
}

const COLLAPSE_KEY = "signova.app.sidebar.collapsed";

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const m = window.matchMedia(query);
    const update = () => setMatches(m.matches);
    update();
    m.addEventListener("change", update);
    return () => m.removeEventListener("change", update);
  }, [query]);
  return matches;
}

function readCollapsed(): boolean {
  try {
    const v = localStorage.getItem(COLLAPSE_KEY);
    if (v !== null) return v === "1";
  } catch { /* ignore */ }
  return window.matchMedia("(max-width: 980px)").matches;
}

export function AppShell({
  brandLabel, logoSrc, logoMarkSrc, organization, user, onSignOut, footer, navSections,
  title, subtitle, routeSection, statusPill, onRefresh, onMenu, children,
}: AppShellProps) {
  const { theme, toggle } = useTheme();
  const { pathname } = useLocation();
  const isMobile = useMediaQuery("(max-width: 760px)");
  const isNarrow = useMediaQuery("(max-width: 980px)");

  const [pref, setPref] = useState<boolean>(readCollapsed);
  const [drawerOpen, setDrawerOpen] = useState(false);

  // Auto-collapse on narrow screens (not saved as the user's choice).
  useEffect(() => { if (isNarrow) setPref(true); }, [isNarrow]);

  // Allow content (e.g. the onboarding card) to reveal the navigation pane.
  useEffect(() => {
    const onOpenSidebar = () => {
      if (isMobile) setDrawerOpen(true);
      else setPref(false);
    };
    const onCloseSidebar = () => {
      if (isMobile) setDrawerOpen(false);
    };
    window.addEventListener("signova:open-sidebar", onOpenSidebar);
    window.addEventListener("signova:close-sidebar", onCloseSidebar);
    return () => {
      window.removeEventListener("signova:open-sidebar", onOpenSidebar);
      window.removeEventListener("signova:close-sidebar", onCloseSidebar);
    };
  }, [isMobile]);

  // Close the drawer on navigation, on leaving mobile, and on Escape.
  useEffect(() => setDrawerOpen(false), [pathname, isMobile]);
  useEffect(() => {
    if (!drawerOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setDrawerOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drawerOpen]);

  // In the mobile drawer the sidebar is always shown expanded.
  const collapsed = !isMobile && pref;

  const toggleSidebar = () => {
    if (isMobile) return setDrawerOpen(false);
    const next = !pref;
    setPref(next);
    try { localStorage.setItem(COLLAPSE_KEY, next ? "1" : "0"); } catch { /* ignore */ }
  };

  return (
    <div className="app-shell">
      <Sidebar
        brandLabel={brandLabel}
        logoSrc={logoSrc}
        logoMarkSrc={logoMarkSrc}
        organisation={organization}
        user={user}
        onSignOut={onSignOut}
        navSections={navSections}
        footer={footer}
        collapsed={collapsed}
        isDrawerOpen={drawerOpen}
        onToggleCollapse={toggleSidebar}
      />
      {drawerOpen ? (
        <div className="app-sidebar__backdrop" onClick={() => setDrawerOpen(false)} aria-hidden="true" />
      ) : null}

      <div className="app-main">
        <Topbar
          title={title}
          subtitle={subtitle}
          routeSection={routeSection}
          statusPill={statusPill}
          onRefresh={onRefresh}
          onMenu={() => { setDrawerOpen(true); onMenu?.(); }}
          theme={theme}
          onToggleTheme={toggle}
        />
        <main className="app-main__content">{children}</main>
      </div>
    </div>
  );
}
