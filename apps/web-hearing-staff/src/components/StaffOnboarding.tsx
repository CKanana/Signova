import React, { useCallback, useEffect, useRef, useState } from "react";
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

interface OnboardingStep {
  label: string;
  eyebrow: string;
  title: string;
  body: string;
  icon: React.ReactNode;
  tips: string[];
}

const STEPS: OnboardingStep[] = [
  {
    label: "Welcome",
    eyebrow: "Getting started",
    title: "Welcome to your Teller Desk",
    body: "Signova connects you with Deaf visitors who need help at your counter. This short tour shows how the desk works, from receiving a request to closing a session.",
    icon: <IconDashboard size={34} />,
    tips: [
      "Everything runs in this browser — there is nothing extra to install.",
      "The tour takes about a minute. You can replay it any time from Account.",
    ],
  },
  {
    label: "Availability",
    eyebrow: "Step 2 of 5",
    title: "Set your availability",
    body: "Deaf users can only see counters that are free. Use the availability control in the sidebar to show whether your counter is open.",
    icon: <IconUsers size={34} />,
    tips: [
      "Choose Available when you are ready to receive requests.",
      "Signova marks your counter Busy automatically while you are in a session.",
      "Switch to Offline when you step away from the desk.",
    ],
  },
  {
    label: "Requests",
    eyebrow: "Step 3 of 5",
    title: "Respond to requests",
    body: "When a Deaf visitor selects your counter, a request arrives in real time. The workspace opens the request for you so nothing is missed.",
    icon: <IconMessage size={34} />,
    tips: [
      "Review the visitor's chosen communication method before you accept.",
      "Accept to open the conversation, or dismiss if you cannot take it.",
      "You will see the same request on the Dashboard and in Active session.",
    ],
  },
  {
    label: "Live sessions",
    eyebrow: "Step 4 of 5",
    title: "Communicate in real time",
    body: "Inside a session, translated sign-language messages appear as text. Reply with a typed message, or send a sign-language response where the session supports it.",
    icon: <IconHistory size={34} />,
    tips: [
      "Messages appear instantly for both you and the Deaf user.",
      "Session history keeps a record you can review later.",
      "End the session when the conversation is finished to free your counter.",
    ],
  },
  {
    label: "Ready",
    eyebrow: "Step 5 of 5",
    title: "You're ready to start",
    body: "Your counter, requests and conversations are all in the workspace. Keep this checklist in mind for your first shift.",
    icon: <IconShield size={34} />,
    tips: [
      "Your administrator has assigned you to a service counter.",
      "Keep your status Available when you can help.",
      "Accept requests promptly and end sessions when finished.",
    ],
  },
];

function storageKey(userId: string | undefined): string {
  return `${STORAGE_KEY}:${userId ?? "unknown"}`;
}

function hasCompleted(userId: string | undefined): boolean {
  try {
    return localStorage.getItem(storageKey(userId)) === "complete";
  } catch {
    return false;
  }
}

function rememberCompleted(userId: string | undefined) {
  try {
    localStorage.setItem(storageKey(userId), "complete");
  } catch {
    /* storage unavailable */
  }
}

export function StaffOnboarding() {
  const { user } = useStaffAuth();
  const userId = user?.id;
  const [open, setOpen] = useState(() => {
    if (new URLSearchParams(window.location.search).get("tour") === "1") return true;
    return !hasCompleted(userId);
  });
  const [stepIndex, setStepIndex] = useState(0);
  const cardRef = useRef<HTMLDivElement | null>(null);

  const close = useCallback(
    (completed = true) => {
      if (completed) rememberCompleted(userId);
      setOpen(false);
      setStepIndex(0);
    },
    [userId],
  );

  useEffect(() => {
    const onOpen = () => {
      setStepIndex(0);
      setOpen(true);
    };
    window.addEventListener(OPEN_ONBOARDING_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_ONBOARDING_EVENT, onOpen);
  }, []);

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    cardRef.current?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") close(true);
      if (event.key === "ArrowRight") {
        setStepIndex((current) => Math.min(current + 1, STEPS.length - 1));
      }
      if (event.key === "ArrowLeft") {
        setStepIndex((current) => Math.max(current - 1, 0));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      previous?.focus?.();
    };
  }, [open, close]);

  if (!open) return null;

  const step = STEPS[stepIndex];
  const isLast = stepIndex === STEPS.length - 1;
  const progress = ((stepIndex + 1) / STEPS.length) * 100;

  return (
    <div
      className="staff-onboarding"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close(true);
      }}
    >
      <div
        ref={cardRef}
        className="staff-onboarding__card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="staff-onboarding-title"
        aria-describedby="staff-onboarding-body"
        tabIndex={-1}
      >
        <div className="staff-onboarding__topbar">
          <span className="staff-onboarding__brandmark">TELLER DESK</span>
          <button
            type="button"
            className="staff-onboarding__skip"
            onClick={() => close(true)}
          >
            Skip tour
          </button>
        </div>

        <div className="staff-onboarding__progress" aria-hidden="true">
          <span style={{ width: `${progress}%` }} />
        </div>

        <div className="staff-onboarding__visual" aria-hidden="true">
          <span className="staff-onboarding__visual-icon">{step.icon}</span>
          <span className="staff-onboarding__visual-label">{step.label}</span>
        </div>

        <div className="staff-onboarding__content" aria-live="polite">
          <span className="staff-onboarding__eyebrow">{step.eyebrow}</span>
          <h2 className="staff-onboarding__title" id="staff-onboarding-title">
            {step.title}
          </h2>
          <p className="staff-onboarding__body" id="staff-onboarding-body">
            {step.body}
          </p>
          <ul className="staff-onboarding__tips">
            {step.tips.map((tip) => (
              <li key={tip}>
                <span className="staff-onboarding__tick" aria-hidden="true">
                  <IconCheck size={14} />
                </span>
                {tip}
              </li>
            ))}
          </ul>
        </div>

        <div className="staff-onboarding__dots" aria-hidden="true">
          {STEPS.map((item, index) => (
            <span
              key={item.title}
              className={
                index === stepIndex
                  ? "staff-onboarding__dot is-current"
                  : index < stepIndex
                    ? "staff-onboarding__dot is-done"
                    : "staff-onboarding__dot"
              }
            />
          ))}
        </div>

        <div className="staff-onboarding__actions">
          <div className="staff-onboarding__actions-right">
            <Button
              variant="secondary"
              onClick={() => setStepIndex((current) => Math.max(current - 1, 0))}
              disabled={stepIndex === 0}
            >
              Back
            </Button>
            <Button
              onClick={() => {
                if (isLast) close(true);
                else setStepIndex((current) => current + 1);
              }}
            >
              {isLast ? "Start using Teller Desk" : "Next"}
            </Button>
          </div>
        </div>

        <p className="staff-onboarding__replay">
          Replay this tour any time from Account → Getting started.
        </p>
      </div>
    </div>
  );
}
