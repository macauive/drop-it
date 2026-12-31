import React, { useState, useEffect, useCallback, useRef } from "react";
import { createRoot } from "react-dom/client";

import { api, embedded } from "./client.js";
import { Login, Consent } from "./auth.js";
import { Library } from "./library.js";
import { message, Brand, Busy, Alert } from "./ui.js";

import "./style.css";
import "./workspace.css";
function App() {
  const [session, setSession] = useState<{
    authenticated: boolean;
    needsSetup: boolean;
    localSetup: boolean;
    publicAccounts?: boolean;
    signupEnabled?: boolean;
    chatgptEnabled?: boolean;
    emailAuthEnabled?: boolean;
  } | null>(
    embedded
      ? { authenticated: true, needsSetup: false, localSetup: false }
      : null,
  );
  const [error, setError] = useState("");
  const [authNotice, setAuthNotice] = useState("");
  const sessionRequest = useRef(0);
  const refresh = useCallback(() => {
    const request = ++sessionRequest.current;
    api<typeof session>("/api/session")
      .then((value) => {
        if (request === sessionRequest.current) setSession(value);
      })
      .catch((e) => {
        if (request === sessionRequest.current) setError(message(e));
      });
  }, []);
  useEffect(() => {
    if (embedded) return;
    const sessionEnded = () => {
      // Ignore earlier session checks that may have completed before revocation.
      sessionRequest.current++;
      setError("");
      setAuthNotice(
        "Your browser session has ended. Sign in again to continue.",
      );
      setSession((value) => ({
        authenticated: false,
        needsSetup: false,
        localSetup: value?.localSetup ?? false,
        publicAccounts: value?.publicAccounts,
        signupEnabled: value?.signupEnabled,
        emailAuthEnabled: value?.emailAuthEnabled,
        chatgptEnabled: value?.chatgptEnabled,
      }));
    };
    window.addEventListener("dropit:unauthenticated", sessionEnded);
    refresh();
    return () => {
      window.removeEventListener("dropit:unauthenticated", sessionEnded);
    };
  }, [refresh]);
  if (error)
    return (
      <main className="auth-shell">
        <Brand />
        <Alert text={error} />
        <button
          onClick={() => {
            setError("");
            refresh();
          }}
        >
          Retry
        </button>
      </main>
    );
  if (!session)
    return (
      <main className="loading">
        <Busy />
      </main>
    );
  if (!session.authenticated)
    return (
      <Login
        setup={session.needsSetup}
        local={session.localSetup}
        publicAccounts={session.publicAccounts ?? false}
        signupEnabled={session.signupEnabled ?? false}
        chatgptEnabled={session.chatgptEnabled ?? false}
        emailAuthEnabled={session.emailAuthEnabled ?? false}
        notice={authNotice}
        onSuccess={() => {
          setAuthNotice("");
          refresh();
        }}
      />
    );
  const authorization = new URLSearchParams(location.search).get("authorize");
  if (authorization && !embedded) return <Consent id={authorization} />;
  return (
    <Library
      onLogout={(notice = "") => {
        setAuthNotice(notice);
        setSession((value) =>
          value ? { ...value, authenticated: false } : value,
        );
        refresh();
      }}
    />
  );
}
createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
