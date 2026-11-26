import React, { useState } from "react";
import { BrowserRouter, Routes, Route, Navigate, useLocation, useNavigate } from "react-router-dom";
import { StaffAuthProvider, useStaffAuth } from "./context/AuthContext";
import { StaffWorkspaceProvider, useStaffWorkspace } from "./context/StaffWorkspaceContext";
import { LoginScreen } from "./pages/LoginPage";
import { StaffSetup } from "./pages/StaffSetup";
import { DashboardPage } from "./pages/DashboardPage";
import { SessionPage } from "./pages/SessionPage";
import { HistoryPage } from "./pages/HistoryPage";
import { SettingsPage } from "./pages/SettingsPage";
import { LoadingState } from "./components/ui/States";
import { StaffOnboarding } from "./components/StaffOnboarding";
import { Button } from "./components/ui/Button";
import { Badge, tellerBadge } from "./components/ui/Badge";
import { IconDashboard, IconMessage, IconHistory, IconSettings } from "./components/ui/Icons";
import { disconnectStaffSocket } from "./services/socket";
import { AppShell, type NavSection } from "../../../shared/app-shell/src";
import signovaLogoLight from "../../../shared/brand-assets/signova-logo-horizontal-light.png";
import signovaMarkLight from "../../../shared/brand-assets/signova-mark-light.png";

const ROUTE_TITLES: Record<string, { section: string; title: string }> = {
  "/staff/dashboard": { section: "Workspace", title: "Dashboard" },
  "/staff/session": { section: "Workspace", title: "Active session" },
  "/staff/history": { section: "Workspace", title: "Session history" },
  "/staff/settings": { section: "Workspace", title: "Account" },
};

function initials(name: string): string {
  return name
    .split(" ")
    .map((p) => p[0])
    .filter(Boolean)
    .slice(0, 2)
    .join("")
    .toUpperCase();
}

function connectionStatusPill(state: string) {
  switch (state) {
    case "connected":
      return "Live";
    case "connecting":
      return "Connecting…";
    case "reconnecting":
      return "Reconnecting…";
    case "disconnected":
      return "Disconnected";
    default:
      return "Offline";
  }
}

function TellerAvailabilityFooter() {
  const { assignedTellers, isSavingAvailability, setAvailability } = useStaffWorkspace();
  const teller = assignedTellers[0];
  if (!teller) return null;

  return (
    <div className="staff-teller-state">
      <div className="staff-teller-state__row">
        <div>
          <div className="staff-teller-state__name">Counter {teller.counterNumber}</div>
          <div className="staff-teller-state__sub">{teller.serviceDesk}</div>
        </div>
        <Badge tone={tellerBadge(teller.status).tone} dot>
          {tellerBadge(teller.status).label}
        </Badge>
      </div>
      {teller.status !== "BUSY" ? (
        <div className="staff-teller-state__actions">
          <Button
            size="sm"
            variant={teller.status === "FREE" ? "primary" : "secondary"}
            loading={isSavingAvailability}
            onClick={() => void setAvailability(teller._id, "FREE")}
            disabled={teller.status === "FREE"}
          >
            Available
          </Button>
          <Button
            size="sm"
            variant={teller.status === "OFFLINE" ? "primary" : "secondary"}
            loading={isSavingAvailability}
            onClick={() => void setAvailability(teller._id, "OFFLINE")}
            disabled={teller.status === "OFFLINE"}
          >
            Offline
          </Button>
        </div>
      ) : (
        <p className="staff-teller-state__sub" style={{ marginTop: 8 }}>
          Availability is managed automatically while you are in a session.
        </p>
      )}
    </div>
  );
}

function StaffProtectedShell() {
  const { organization, user } = useStaffWorkspace();
  const { signOut } = useStaffAuth();
  const { pendingRequest, connection, activeSessionId } = useStaffWorkspace();
  const location = useLocation();
  const navigate = useNavigate();
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);
  const prevPendingRef = React.useRef<typeof pendingRequest>(null);

  // Auto-navigate to session page when a new request arrives so staff
  // always sees the notification immediately without having to click anything.
  React.useEffect(() => {
    if (pendingRequest && !prevPendingRef.current) {
      if (location.pathname !== "/staff/session") {
        navigate("/staff/session");
      }
    }
    prevPendingRef.current = pendingRequest;
  }, [pendingRequest, location.pathname, navigate]);

  const routeInfo = ROUTE_TITLES[location.pathname] ?? { section: "Workspace", title: "Dashboard" };

  const navSections: NavSection[] = [
    {
      label: "Workspace",
      items: [
        { id: "/staff/dashboard", label: "Dashboard", icon: <IconDashboard /> },
        {
          id: "/staff/session",
          label: "Active session",
          icon: <IconMessage />,
          badge: pendingRequest ? 1 : undefined,
        },
        { id: "/staff/history", label: "Session history", icon: <IconHistory /> },
        { id: "/staff/settings", label: "Account", icon: <IconSettings /> },
      ],
    },
  ];

  return (
    <>
      <AppShell
        brandLabel="TELLER DESK"
        logoSrc={signovaLogoLight}
        logoMarkSrc={signovaMarkLight}
        organization={{ name: organization?.name ?? "", serviceName: organization?.serviceName }}
        user={user ? { name: user.name, role: "Teller", initials: initials(user.name) } : undefined}
        onSignOut={() => setShowLogoutConfirm(true)}
        navSections={navSections}
        title={routeInfo.title}
        subtitle={routeInfo.section}
        statusPill={connectionStatusPill(connection)}
        footer={<TellerAvailabilityFooter />}
      >
        <Routes>
          <Route path="/" element={<Navigate to="/staff/dashboard" replace />} />
          <Route path="/staff" element={<Navigate to="/staff/dashboard" replace />} />
          <Route
            path="/staff/dashboard"
            element={
              <DashboardPage
                onOpenSession={() => navigate("/staff/session")}
                onOpenHistory={() => navigate("/staff/history")}
              />
            }
          />
          <Route
            path="/staff/session"
            element={
              <SessionPage
                onNavigate={(v) => navigate(v === "dashboard" ? "/staff/dashboard" : "/staff/history")}
              />
            }
          />
          <Route path="/staff/history" element={<HistoryPage />} />
          <Route path="/staff/settings" element={<SettingsPage />} />
          <Route path="*" element={<Navigate to="/staff/dashboard" replace />} />
        </Routes>
        <span className="sr-only" aria-live="polite">
          {activeSessionId ? "A communication session is active." : "No active session."}
        </span>
      </AppShell>

      <StaffOnboarding />

      {/* Logout confirmation dialog */}
      {showLogoutConfirm && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="staff-logout-title"
          style={{
            position: "fixed", inset: 0, zIndex: 9999,
            background: "rgba(10,5,20,0.55)", backdropFilter: "blur(3px)",
            display: "flex", alignItems: "center", justifyContent: "center", padding: "20px",
          }}
        >
          <div
            style={{
              background: "var(--signova-surface, #FDF8EC)",
              border: "1px solid var(--signova-border, #E9E2D7)",
              borderRadius: "16px",
              boxShadow: "0 20px 48px rgba(0,0,0,0.25)",
              padding: "28px",
              maxWidth: "400px",
              width: "100%",
            }}
          >
            <h2
              id="staff-logout-title"
              style={{ margin: "0 0 8px", fontSize: "18px", fontWeight: 800,
                fontFamily: "Manrope, sans-serif", color: "var(--signova-text, #1E1B2E)" }}
            >
              Sign out?
            </h2>
            <p style={{ margin: "0 0 24px", fontSize: "14px", lineHeight: "1.5",
              color: "var(--signova-muted-text, #6B6575)" }}>
              You'll need to sign in again to access your workspace. Any active session will remain open for the Deaf user.
            </p>
            <div style={{ display: "flex", gap: "10px", justifyContent: "flex-end" }}>
              <button
                type="button"
                onClick={() => setShowLogoutConfirm(false)}
                style={{
                  padding: "9px 18px", borderRadius: "10px", border: "1.5px solid var(--signova-border, #E9E2D7)",
                  background: "transparent", cursor: "pointer", fontSize: "14px", fontWeight: 700,
                  color: "var(--signova-text, #1E1B2E)",
                }}
              >
                Stay signed in
              </button>
              <button
                type="button"
                onClick={() => { setShowLogoutConfirm(false); void signOut(); }}
                style={{
                  padding: "9px 18px", borderRadius: "10px", border: "none",
                  background: "var(--signova-danger, #B82821)", color: "#fff",
                  cursor: "pointer", fontSize: "14px", fontWeight: 700,
                }}
              >
                Sign out
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

export default function App() {
  return (
    <StaffAuthProvider>
      <StaffWorkspaceProvider>
        <Root />
      </StaffWorkspaceProvider>
    </StaffAuthProvider>
  );
}

function Root() {
  const { isAuthenticated, isLoading } = useStaffAuth();
  // Decide the screen from the URL *before* the first render. Only /invite is
  // staff setup; /reset-password tokens belong to the login screen's reset
  // flow. Deciding in an effect let LoginScreen mount first and claim an
  // invitation token as a password-reset token (-> 401 on submit).
  const [setupToken, setSetupToken] = useState<string | null>(() =>
    window.location.pathname === "/invite"
      ? new URLSearchParams(window.location.search).get("token") ?? ""
      : null,
  );

  const leaveSetup = React.useCallback(() => {
    // Drop /invite?token=... so a reload or the login screen never re-reads it.
    window.history.replaceState(null, "", "/");
    setSetupToken(null);
  }, []);

  React.useEffect(() => {
    if (!isAuthenticated) {
      disconnectStaffSocket();
    }
  }, [isAuthenticated]);

  if (isLoading) {
    return (
      <main className="staff-login__panel" style={{ minHeight: "100vh" }}>
        <LoadingState label="Checking your session…" />
      </main>
    );
  }

  if (!isAuthenticated && setupToken !== null) {
    return <StaffSetup token={setupToken} onCancel={leaveSetup} />;
  }

  if (!isAuthenticated) {
    return <LoginScreen />;
  }

  return (
    <BrowserRouter>
      <StaffProtectedShell />
    </BrowserRouter>
  );
}
