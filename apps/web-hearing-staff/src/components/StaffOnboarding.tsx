import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useStaffAuth } from "../context/AuthContext";
import { Button } from "./ui/Button";
import {
  IconCheck,
  IconDashboard,
  IconHistory,
  IconMessage,
  IconShield,
  IconUsers,
} from "./ui/Icons";
import "./staff-onboarding.css";

const STORAGE_KEY = "signova.staff.onboarding.v1";
export const OPEN_ONBOARDING_EVENT = "signova:open-onboarding";
const MOBILE_QUERY = "(max-width: 760px)";

type Placement = "right" | "below" | "center" | "sheet";

interface TourStep {
  key: string;
  scope: "sidebar" | "topbar" | "none";
  target?: string;
  fallback?: string;
  placement: "right" | "below" | "center";
  title: string;
  body: string;
  icon: React.ReactNode;
  tips?: string[];
  themeDemo?: boolean;
}

const STEPS: TourStep[] = [
  {
    key: "sidebar",
    scope: "sidebar",
    target: ".app-sidebar",
    placement: "right",
    title: "Your navigation pane",
    body: "Everything you need is in this pane. It stays with you while you work, and moves into a drawer on smaller screens.",
    icon: <IconDashboard size={20} />,
    tips: ["Dashboard, sessions and history.", "Your counter controls live at the bottom."],
  },
  {
    key: "dashboard",
    scope: "sidebar",
    target: 'a[href="/staff/dashboard"]',
    placement: "right",
    title: "Dashboard",
    body: "Start here to see waiting requests, your assigned counter and your organization at a glance.",
    icon: <IconDashboard size={20} />,
    tips: ["New requests appear automatically.", "Open session history from the empty state."],
  },
  {
    key: "session",
    scope: "sidebar",
    target: 'a[href="/staff/session"]',
    placement: "right",
    title: "Active session",
    body: "When a Deaf visitor chooses your counter, the live conversation opens here in real time.",
    icon: <IconMessage size={20} />,
    tips: ["Translated signing appears as text.", "Reply with a typed message."],
  },
  {
    key: "history",
    scope: "sidebar",
    target: 'a[href="/staff/history"]',
    placement: "right",
    title: "Session history",
    body: "Review conversations you have completed. History helps you follow up or check details later.",
    icon: <IconHistory size={20} />,
    tips: ["Search past sessions.", "Ended sessions stay available here."],
  },
  {
    key: "availability",
    scope: "sidebar",
    target: ".staff-teller-state",
    fallback: ".app-sidebar__footer",
    placement: "right",
    title: "Your counter",
    body: "Use these controls to show Deaf users whether your counter is free. Signova marks you Busy automatically during a session.",
    icon: <IconUsers size={20} />,
    tips: ["Available when you can help.", "Offline when you step away."],
  },
  {
    key: "theme",
    scope: "topbar",
    target: '[aria-label^="Switch to "]',
    placement: "below",
    title: "Light and dark mode",
    body: "Use the moon or sun button to switch themes. Signova remembers your choice on this device.",
    icon: <IconShield size={20} />,
    themeDemo: true,
  },
  {
    key: "ready",
    scope: "none",
    placement: "center",
    title: "You're ready to start",
    body: "That's the whole workspace. Keep your counter available, accept requests promptly, and end sessions when finished.",
    icon: <IconCheck size={20} />,
    tips: ["Replay this tour from Account.", "Support is available from your administrator."],
  },
];

interface TourRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface TourLayout {
  spot: TourRect | null;
  card: { left: number; top: number };
  arrow: { left?: number; top?: number } | null;
  placement: Placement;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function storageKey(userId: string | undefined): string {
  return `${STORAGE_KEY}:${userId ?? "unknown"}`;
}

function hasCompleted(userId: string | undefined): boolean {
  if (!userId) return false;
  try {
    return localStorage.getItem(storageKey(userId)) === "complete";
  } catch {
    return false;
  }
}

function rememberCompleted(userId: string | undefined) {
  if (!userId) return;
  try {
    localStorage.setItem(storageKey(userId), "complete");
  } catch {
    /* storage unavailable */
  }
}

function findTarget(step: TourStep): HTMLElement | null {
  if (!step.target) return null;
  const primary = document.querySelector<HTMLElement>(step.target);
  if (primary) return primary;
  return step.fallback ? document.querySelector<HTMLElement>(step.fallback) : null;
}

export function StaffOnboarding() {
  const { user } = useStaffAuth();
  const userId = user?.id;
  const [active, setActive] = useState(() => {
    if (new URLSearchParams(window.location.search).get("tour") === "1") return true;
    return !hasCompleted(userId);
  });
  const [stepIndex, setStepIndex] = useState(0);
  const [closing, setClosing] = useState(false);
  const [positioned, setPositioned] = useState(false);
  const [layout, setLayout] = useState<TourLayout>({
    spot: null,
    card: { left: 16, top: 16 },
    arrow: null,
    placement: "center",
  });
  const [theme, setTheme] = useState<"light" | "dark">(() =>
    document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light",
  );
  const cardRef = useRef<HTMLDivElement | null>(null);
  const closeTimer = useRef<number | null>(null);

  const step = STEPS[stepIndex];
  const isLast = stepIndex === STEPS.length - 1;

  const finish = useCallback(() => {
    if (closing) return;
    rememberCompleted(userId);
    setClosing(true);
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => {
      setActive(false);
      setClosing(false);
      setStepIndex(0);
      setPositioned(false);
      closeTimer.current = null;
    }, 220);
  }, [closing, userId]);

  const measure = useCallback(() => {
    if (!active) return;
    const mobile = window.matchMedia(MOBILE_QUERY).matches;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const card = cardRef.current;
    const cardW = card?.offsetWidth ?? 352;
    const cardH = card?.offsetHeight ?? 280;
    const target = mobile ? null : findTarget(step);

    if (!target) {
      setLayout({
        spot: null,
        card: {
          left: Math.max(12, (vw - cardW) / 2),
          top: mobile ? Math.max(12, vh - cardH - 12) : Math.max(16, (vh - cardH) / 2),
        },
        arrow: null,
        placement: mobile ? "sheet" : "center",
      });
      setPositioned(true);
      return;
    }

    const r = target.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) {
      setLayout({
        spot: null,
        card: { left: (vw - cardW) / 2, top: (vh - cardH) / 2 },
        arrow: null,
        placement: "center",
      });
      setPositioned(true);
      return;
    }

    const pad = 5;
    const spot = {
      left: r.left - pad,
      top: r.top - pad,
      width: r.width + pad * 2,
      height: r.height + pad * 2,
    };

    let placement: Placement = step.placement;
    if (placement === "right" && r.right + 16 + cardW > vw) placement = "below";

    let left = 0;
    let top = 0;
    if (placement === "right") {
      left = Math.min(r.right + 16, vw - cardW - 16);
      top = clamp(r.top + r.height / 2 - cardH / 2, 16, vh - cardH - 16);
    } else if (placement === "below") {
      left = clamp(r.right - cardW + Math.min(52, r.width / 2), 16, vw - cardW - 16);
      top = r.bottom + 14;
      if (top + cardH > vh - 16) top = Math.max(16, r.top - cardH - 14);
    } else {
      left = (vw - cardW) / 2;
      top = (vh - cardH) / 2;
    }

    let arrow: TourLayout["arrow"] = null;
    if (placement === "right") {
      arrow = { left: -6, top: clamp(r.top + r.height / 2 - top - 6, 20, cardH - 30) };
    } else if (placement === "below") {
      arrow = { top: -6, left: clamp(r.left + r.width / 2 - left - 6, 22, cardW - 30) };
    }

    setLayout({ spot, card: { left, top }, arrow, placement });
    setPositioned(true);
  }, [active, step]);

  // Mark as seen the moment the tour is first shown, so it only runs once per
  // staff user. It can always be replayed from Account.
  useEffect(() => {
    if (!active) return;
    rememberCompleted(userId);
    cardRef.current?.focus({ preventScroll: true });
  }, [active, userId]);

  useLayoutEffect(() => {
    if (!active) return;
    if (!window.matchMedia(MOBILE_QUERY).matches) {
      window.dispatchEvent(
        new Event(step.scope === "sidebar" ? "signova:open-sidebar" : "signova:close-sidebar"),
      );
    }
    measure();
    const first = window.setTimeout(measure, 60);
    const second = window.setTimeout(measure, 360);
    return () => {
      window.clearTimeout(first);
      window.clearTimeout(second);
    };
  }, [active, step, measure]);

  useEffect(() => {
    if (!active) return;
    const onResize = () => measure();
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onResize, true);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") finish();
      if (event.key === "ArrowRight") {
        setStepIndex((current) => Math.min(current + 1, STEPS.length - 1));
      }
      if (event.key === "ArrowLeft") {
        setStepIndex((current) => Math.max(current - 1, 0));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onResize, true);
      window.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [active, measure, finish]);

  useEffect(() => {
    const onOpen = () => {
      if (closeTimer.current !== null) {
        window.clearTimeout(closeTimer.current);
        closeTimer.current = null;
      }
      setClosing(false);
      setPositioned(false);
      setStepIndex(0);
      setActive(true);
    };
    window.addEventListener(OPEN_ONBOARDING_EVENT, onOpen);
    return () => {
      window.removeEventListener(OPEN_ONBOARDING_EVENT, onOpen);
      if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    };
  }, []);

  if (!active) return null;

  const progress = ((stepIndex + 1) / STEPS.length) * 100;

  return (
    <div className="staff-tour" role="presentation">
      <div className="staff-tour__blocker" aria-hidden="true" />
      {layout.spot ? (
        <div
          className="staff-tour__spot"
          style={{
            left: layout.spot.left,
            top: layout.spot.top,
            width: layout.spot.width,
            height: layout.spot.height,
          }}
          aria-hidden="true"
        />
      ) : (
        <div className="staff-tour__scrim" aria-hidden="true" />
      )}

      <section
        ref={cardRef}
        className={`staff-tour__card staff-tour__card--${layout.placement}${
          closing ? " is-closing" : ""
        }`}
        style={{
          left: layout.card.left,
          top: layout.card.top,
          opacity: positioned ? undefined : 0,
        }}
        role="dialog"
        aria-modal="true"
        aria-labelledby="staff-tour-title"
        aria-describedby="staff-tour-body"
        tabIndex={-1}
      >
        {layout.arrow ? (
          <span
            className={`staff-tour__arrow staff-tour__arrow--${layout.placement}`}
            style={layout.arrow}
            aria-hidden="true"
          />
        ) : null}

        <div className="staff-tour__top">
          <span className="staff-tour__brandmark">Quick tour</span>
          <button
            type="button"
            className="staff-tour__skip"
            onClick={finish}
            aria-label="Skip onboarding tour"
          >
            Skip tour
          </button>
        </div>

        <div className="staff-tour__progress" aria-hidden="true">
          <span style={{ width: `${progress}%` }} />
        </div>

        <div className="staff-tour__content" key={step.key}>
          <div className="staff-tour__heading">
            <span className="staff-tour__icon">{step.icon}</span>
            <div className="staff-tour__heading-text">
              <span className="staff-tour__eyebrow">
                Step {stepIndex + 1} of {STEPS.length}
              </span>
              <h2 className="staff-tour__title" id="staff-tour-title">
                {step.title}
              </h2>
            </div>
          </div>
          <p className="staff-tour__body" id="staff-tour-body">
            {step.body}
          </p>

          {step.themeDemo ? (
            <div className="staff-tour__theme">
              <div className="staff-tour__theme-demo" aria-hidden="true">
                <span className="staff-tour__theme-swatch staff-tour__theme-swatch--light">
                  <span>Aa</span>
                  <small>Light</small>
                </span>
                <span className="staff-tour__theme-swatch staff-tour__theme-swatch--dark">
                  <span>Aa</span>
                  <small>Dark</small>
                </span>
              </div>
              <button
                type="button"
                className="staff-tour__theme-try"
                onClick={() => {
                  const toggle = document.querySelector<HTMLElement>('[aria-label^="Switch to "]');
                  toggle?.click();
                  setTheme((current) => (current === "dark" ? "light" : "dark"));
                  window.setTimeout(measure, 80);
                }}
              >
                Try {theme === "dark" ? "light" : "dark"} mode
              </button>
            </div>
          ) : null}

          {step.tips ? (
            <ul className="staff-tour__tips">
              {step.tips.map((tip) => (
                <li key={tip}>
                  <span className="staff-tour__tick" aria-hidden="true">
                    <IconCheck size={12} />
                  </span>
                  {tip}
                </li>
              ))}
            </ul>
          ) : null}
        </div>

        <div className="staff-tour__footer">
          <div className="staff-tour__dots" aria-hidden="true">
            {STEPS.map((item, index) => (
              <span
                key={item.key}
                className={
                  index === stepIndex
                    ? "staff-tour__dot is-current"
                    : index < stepIndex
                      ? "staff-tour__dot is-done"
                      : "staff-tour__dot"
                }
              />
            ))}
          </div>
          <div className="staff-tour__actions">
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setStepIndex((current) => Math.max(current - 1, 0))}
              disabled={stepIndex === 0}
            >
              Back
            </Button>
            <Button
              size="sm"
              onClick={() => {
                if (isLast) finish();
                else setStepIndex((current) => Math.min(current + 1, STEPS.length - 1));
              }}
            >
              {isLast ? "Finish" : "Next"}
            </Button>
          </div>
        </div>
      </section>
    </div>
  );
}
