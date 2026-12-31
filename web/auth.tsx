import { useState, useEffect, useRef } from "react";

import { ArrowUpRight, ShieldCheck, PlugZap } from "lucide-react";
import { idSchema } from "../shared/schema.js";
import { api } from "./client.js";
import { RecoveryForm } from "./security.js";
import { EmailAuthForm } from "./email-auth.js";
import { message, Brand, Busy, Alert } from "./ui.js";

function Login({
  setup,
  local,
  publicAccounts,
  signupEnabled,
  chatgptEnabled,
  emailAuthEnabled,
  notice,
  onSuccess,
}: {
  setup: boolean;
  local: boolean;
  publicAccounts: boolean;
  signupEnabled: boolean;
  chatgptEnabled: boolean;
  emailAuthEnabled: boolean;
  notice: string;
  onSuccess: () => void;
}) {
  const [password, setPassword] = useState(""),
    [confirmation, setConfirmation] = useState(""),
    [recovering, setRecovering] = useState(false),
    [recoveryNotice, setRecoveryNotice] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const loginLock = useRef(false);
  const [registering, setRegistering] = useState(false);
  const [username, setUsername] = useState("");
  const [emailRecovery, setEmailRecovery] = useState(true);
  const creating = setup || registering;
  return (
    <main className="auth-shell">
      <Brand />
      <div className="auth-form">
        {registering ? (
          <EmailAuthForm
            mode="signup"
            onCancel={() => setRegistering(false)}
            onComplete={(email) => {
              setRegistering(false);
              setUsername(email);
              setPassword("");
              setConfirmation("");
              setError("");
              setRecoveryNotice(
                "Email verified. Sign in to open your new library.",
              );
            }}
          />
        ) : recovering && !setup && emailRecovery && emailAuthEnabled ? (
          <>
            <EmailAuthForm
              mode="reset"
              onCancel={() => setRecovering(false)}
              onComplete={(email) => {
                setRecovering(false);
                setUsername(email);
                setPassword("");
                setError("");
                setRecoveryNotice(
                  "Password reset. Sign in with your new password.",
                );
              }}
            />
            <button type="button" onClick={() => setEmailRecovery(false)}>
              Use an offline recovery code instead
            </button>
          </>
        ) : recovering && !setup ? (
          <>
            <RecoveryForm
              onCancel={() => setRecovering(false)}
              onRecovered={() => {
                setRecovering(false);
                setPassword("");
                setRecoveryNotice(
                  "Password reset. Sign in with your new password, then generate a new recovery code in Settings.",
                );
              }}
            />
            {emailAuthEnabled && (
              <button type="button" onClick={() => setEmailRecovery(true)}>
                Use email recovery instead
              </button>
            )}
          </>
        ) : (
          <>
            <span className="eyebrow">YOUR PRIVATE LIBRARY</span>
            <h1>{creating ? "Make a little room." : "Welcome back."}</h1>
            <p className="muted">
              {creating
                ? "A place for the things worth keeping."
                : "Your saved ideas are right where you left them."}
            </p>
            {(recoveryNotice || notice) && (
              <p className="settings-notice" role="status">
                {recoveryNotice || notice}
              </p>
            )}
            {new URLSearchParams(location.search).get("chatgpt") ===
              "error" && (
              <Alert text="ChatGPT sign-in could not be completed. Sign in with your Drop It password and connect ChatGPT in Settings, or try again." />
            )}
            {chatgptEnabled &&
              !creating &&
              !document.getElementById("shared-drop") && (
                <>
                  <button
                    className="button"
                    disabled={busy}
                    onClick={async () => {
                      if (loginLock.current) return;
                      loginLock.current = true;
                      setBusy(true);
                      setError("");
                      try {
                        const authorize = new URLSearchParams(
                          location.search,
                        ).get("authorize");
                        const drop = idSchema.safeParse(
                          new URLSearchParams(location.search).get("drop"),
                        );
                        const result = await api<{ url: string }>(
                          "/api/chatgpt/start",
                          "POST",
                          {
                            ...(authorize
                              ? { authorize }
                              : drop.success
                                ? { drop: drop.data }
                                : {}),
                          },
                        );
                        location.assign(result.url);
                      } catch (e) {
                        setError(message(e));
                        loginLock.current = false;
                        setBusy(false);
                      }
                    }}
                  >
                    Continue with ChatGPT
                  </button>
                  <p className="muted">
                    First time? Sign in with your Drop It password, then connect
                    ChatGPT in Settings.
                  </p>
                </>
              )}
            {setup && !local ? (
              <Alert text="Open Drop It locally to create the owner account." />
            ) : (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (loginLock.current) return;
                  if (creating && password !== confirmation) {
                    setError("The passwords do not match.");
                    return;
                  }
                  loginLock.current = true;
                  setBusy(true);
                  setError("");
                  try {
                    await api(setup ? "/api/setup" : "/api/login", "POST", {
                      password,
                      ...(publicAccounts ? { username } : {}),
                    });
                    onSuccess();
                  } catch (e) {
                    setError(message(e));
                  } finally {
                    setPassword("");
                    setConfirmation("");
                    loginLock.current = false;
                    setBusy(false);
                  }
                }}
              >
                {publicAccounts && (
                  <label>
                    Email or existing username
                    <input
                      name="username"
                      autoComplete="username"
                      autoCapitalize="none"
                      spellCheck={false}
                      minLength={3}
                      maxLength={254}
                      required
                      value={username}
                      onChange={(event) => setUsername(event.target.value)}
                      disabled={busy}
                    />
                    <span className="field-note">
                      Existing accounts can still sign in with their username.
                    </span>
                  </label>
                )}
                <label>
                  Password
                  <input
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    autoComplete={
                      creating ? "new-password" : "current-password"
                    }
                    minLength={creating ? 15 : 1}
                    maxLength={128}
                    required
                    autoFocus
                    disabled={busy}
                  />
                </label>
                {creating && (
                  <>
                    <span className="field-note">
                      At least 15 characters. Use a unique passphrase.
                    </span>
                    <label>
                      Confirm password
                      <input
                        type="password"
                        autoComplete="new-password"
                        minLength={15}
                        maxLength={128}
                        required
                        disabled={busy}
                        value={confirmation}
                        onChange={(event) =>
                          setConfirmation(event.target.value)
                        }
                      />
                    </label>
                  </>
                )}
                <Alert text={error} />
                <button className="primary full" disabled={busy}>
                  {busy ? (
                    <Busy />
                  ) : creating ? (
                    "Create my library"
                  ) : (
                    "Open my library"
                  )}
                  <ArrowUpRight size={16} />
                </button>
                {!creating && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setPassword("");
                      setConfirmation("");
                      setError("");
                      setRecovering(true);
                      setEmailRecovery(true);
                    }}
                  >
                    Forgot password?
                  </button>
                )}
                {publicAccounts && signupEnabled && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setRegistering((value) => !value);
                      setError("");
                      setPassword("");
                      setConfirmation("");
                    }}
                  >
                    {registering
                      ? "Already have an account? Sign in"
                      : "Create an account"}
                  </button>
                )}
                {publicAccounts && !signupEnabled && (
                  <p className="field-note">
                    Access is currently by invitation.{" "}
                    <a href="/support">Contact support to request access</a>.
                  </p>
                )}
              </form>
            )}
          </>
        )}
        <div className="privacy">
          <ShieldCheck size={15} /> Private to your account
        </div>
        {publicAccounts && (
          <nav className="privacy" aria-label="Product information">
            <a href="/about">About</a>
            <a href="/support">Support</a>
            <a href="/privacy">Privacy</a>
            <a href="/terms">Terms</a>
          </nav>
        )}
      </div>
    </main>
  );
}
function Consent({ id }: { id: string }) {
  const [request, setRequest] = useState<{
      clientName: string;
      scopes: string[];
      redirectUri: string;
    } | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    api<typeof request>(`/api/authorize/${encodeURIComponent(id)}`)
      .then(setRequest)
      .catch((e) => setError(message(e)));
  }, [id]);
  const respond = async (approved: boolean) => {
    setBusy(true);
    try {
      const result = await api<{ redirect: string }>(
        `/api/authorize/${encodeURIComponent(id)}`,
        "POST",
        { approved },
      );
      location.assign(result.redirect);
    } catch (e) {
      setError(message(e));
      setBusy(false);
    }
  };
  return (
    <main className="auth-shell">
      <Brand />
      <div className="auth-form">
        <PlugZap size={28} />
        <h1>Connect your library</h1>
        <Alert text={error} />
        {request ? (
          <>
            <p>
              <strong>{request.clientName}</strong> is requesting access to Drop
              It.
            </p>
            <ul className="permissions">
              {request.scopes.map((scope) => (
                <li key={scope}>
                  {scope === "library:read"
                    ? "Read your saved items and sources"
                    : scope === "capture:write"
                      ? "Save pages, selected text, and links; suggest your pools and tags"
                      : "Save, edit, and delete library items"}
                </li>
              ))}
            </ul>
            <p className="field-note">
              Return to {new URL(request.redirectUri).host}
            </p>
            <div className="actions">
              <button disabled={busy} onClick={() => void respond(false)}>
                Cancel
              </button>
              <button
                className="primary"
                disabled={busy}
                onClick={() => void respond(true)}
              >
                {busy ? <Busy /> : "Connect"}
              </button>
            </div>
          </>
        ) : (
          !error && <Busy />
        )}
      </div>
    </main>
  );
}

export { Login, Consent };
