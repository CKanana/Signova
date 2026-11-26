import React, { useEffect, useMemo, useState } from "react";
import { AuthLayout } from "../../../../shared/web-login/src/AuthLayout";
import { useStaffAuth } from "../context/AuthContext";
import { Button } from "../components/ui/Button";
import { ErrorBanner } from "../components/ui/States";
import { IconEye, IconMessage, IconShield } from "../components/ui/Icons";
import brandIcon from "../assets/brand/signova-mark-purple.png";
import { PASSWORD_HINT, passwordPolicyError } from "../services/passwordPolicy";
import "../../../../shared/web-login/src/auth-layout.css";

type SetupStage = "password" | "enroll" | "done";

interface StaffSetupProps {
  token?: string | null;
  onCancel?: () => void;
}

/** Same two-panel layout as the staff sign-in screen. */
function SetupLayout({ children }: { children: React.ReactNode }) {
  return (
    <AuthLayout
      eyebrow="Sign Language. Real Connection."
      title="Welcome to your Signova workspace."
      subtitle="Set a password and secure your account to start serving Deaf visitors in real time."
      logo={<img src={brandIcon} alt="" className="staff-login__logo" />}
      illustration={
        <>
          <IconMessage size={68} className="staff-login__bubble staff-login__bubble--first" />
          <img src={brandIcon} alt="" />
          <IconMessage size={48} className="staff-login__bubble staff-login__bubble--second" />
        </>
      }
      footer={
        <>
          <IconShield size={18} />
          <span>Protected with two-factor authentication</span>
        </>
      }
      rightPanel={<div>{children}</div>}
    />
  );
}

export function StaffSetup({ token: propToken, onCancel }: StaffSetupProps) {
  const { loginStage, loginError, isSubmitting, enrollment, confirmStaffSetup, cancelStaffSetup, startStaffSetup } = useStaffAuth();

  const token = useMemo(() => {
    if (propToken) return propToken;
    if (typeof window !== "undefined") {
      const p = new URLSearchParams(window.location.search);
      return p.get("token") || "";
    }
    return "";
  }, [propToken]);

  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [code, setCode] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);
  const [stage, setStage] = useState<SetupStage>("password");
  const [passwordVisible, setPasswordVisible] = useState(false);

  useEffect(() => {
    if (!token) return;
    setLocalError(null);
    setPassword("");
    setConfirm("");
    setPasswordVisible(false);
  }, [token]);

  const challengeToken = useMemo(() => {
    if (loginStage?.kind === "staff-setup" && loginStage.challengeToken) {
      return loginStage.challengeToken;
    }
    return null;
  }, [loginStage]);

  useEffect(() => {
    if (loginStage?.kind === "staff-setup" && challengeToken) {
      setStage("enroll");
    }
  }, [loginStage, challengeToken]);

  if (!token) {
    return (
      <SetupLayout>
        <div className="staff-form">
          <div>
            <div className="staff-eyebrow">Staff account setup</div>
            <h1 className="staff-login__title">Invalid invitation link</h1>
            <p className="staff-login__subtitle">
              This setup link is missing or invalid. Check the link in your invitation email or contact your administrator.
            </p>
          </div>
          <Button
            block
            onClick={() => {
              if (onCancel) onCancel();
              else window.location.href = "/";
            }}
          >
            Back to sign in
          </Button>
        </div>
      </SetupLayout>
    );
  }

  const errorMessage = localError ?? loginError;

  async function handlePasswordSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLocalError(null);
    const policyError = passwordPolicyError(password);
    if (policyError) {
      setLocalError(policyError);
      return;
    }
    if (password !== confirm) {
      setLocalError("The passwords do not match.");
      return;
    }
    try {
      await startStaffSetup(token, password);
    } catch (err: any) {
      setLocalError(err?.message ?? "Setup failed. Use the link from your email.");
    }
  }

  async function handleEnrollSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLocalError(null);
    if (!challengeToken) return;
    try {
      await confirmStaffSetup(code);
    } catch (err: any) {
      setLocalError(err?.message ?? "Failed to activate two-factor authentication. Please check your code.");
    }
  }

  function handleCancel() {
    cancelStaffSetup();
    if (onCancel) {
      onCancel();
    } else {
      window.location.href = "/";
    }
  }

  if (stage === "enroll") {
    return (
      <SetupLayout>
        <form className="staff-form" onSubmit={handleEnrollSubmit} noValidate>
          <div>
            <div className="staff-eyebrow">Step 2 of 2</div>
            <h1 className="staff-login__title">Set up two-factor authentication</h1>
            <p className="staff-login__subtitle">Scan the QR code with your authenticator app, then enter the 6-digit code.</p>
          </div>
          {errorMessage ? <ErrorBanner message={errorMessage} /> : null}

          {enrollment?.qrDataUrl ? (
            <div className="staff-field">
              <span className="staff-field__label">1. Scan this QR code</span>
              <img
                src={enrollment.qrDataUrl}
                alt="Two-factor setup QR code"
                width={200}
                height={200}
                className="staff-login__qr"
              />
              <span className="staff-field__hint">
                Or enter this key manually: <strong>{enrollment.secret}</strong>
              </span>
            </div>
          ) : null}

          <div className="staff-field">
            <label className="staff-field__label" htmlFor="staff-enroll-code">
              {enrollment?.qrDataUrl ? "2. Enter the 6-digit code" : "Authentication code"}
            </label>
            <input
              id="staff-enroll-code"
              className="staff-input staff-input--code"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
              required
            />
          </div>
          <Button type="submit" block loading={isSubmitting}>
            {isSubmitting ? "Activating..." : "Activate and sign in"}
          </Button>
          <Button variant="ghost" block type="button" onClick={handleCancel}>
            Start over
          </Button>
        </form>
      </SetupLayout>
    );
  }

  return (
    <SetupLayout>
      <form className="staff-form" onSubmit={handlePasswordSubmit} noValidate>
        <div>
          <div className="staff-eyebrow">Step 1 of 2</div>
          <h1 className="staff-login__title">Create your password</h1>
          <p className="staff-login__subtitle">Set a password for your staff account. You'll secure it with 2FA on the next screen.</p>
        </div>
        {errorMessage ? <ErrorBanner message={errorMessage} /> : null}
        <div className="staff-field">
          <label className="staff-field__label" htmlFor="staff-setup-password">
            New password
          </label>
          <div className="staff-login__password">
            <input
              id="staff-setup-password"
              className="staff-input"
              type={passwordVisible ? "text" : "password"}
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
            <button
              type="button"
              className="staff-login__visibility"
              aria-label={passwordVisible ? "Hide password" : "Show password"}
              aria-pressed={passwordVisible}
              aria-controls="staff-setup-password"
              title={passwordVisible ? "Hide password" : "Show password"}
              onClick={() => setPasswordVisible(!passwordVisible)}
            >
              <IconEye concealed={passwordVisible} />
            </button>
          </div>
          <span className="staff-field__hint">{PASSWORD_HINT}.</span>
        </div>
        <div className="staff-field">
          <label className="staff-field__label" htmlFor="staff-setup-confirm">
            Confirm password
          </label>
          <input
            id="staff-setup-confirm"
            className="staff-input"
            type={passwordVisible ? "text" : "password"}
            autoComplete="new-password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            required
          />
        </div>
        <Button type="submit" block loading={isSubmitting}>
          {isSubmitting ? "Saving..." : <>Continue <span aria-hidden="true">&rarr;</span></>}
        </Button>
        <Button variant="ghost" block type="button" onClick={handleCancel}>
          Cancel
        </Button>
      </form>
    </SetupLayout>
  );
}
