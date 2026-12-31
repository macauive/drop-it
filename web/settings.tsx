import { useState, useEffect, useRef } from "react";

import { Sparkles, RotateCcw, Trash2, PlugZap } from "lucide-react";
import { settingsSchema, type LibrarySettings } from "../shared/schema.js";
import { api } from "./client.js";
import { PortabilitySettings } from "./portability.js";
import { SecuritySettings } from "./security.js";
import { message, bytesLabel, Busy, Alert, Panel } from "./ui.js";

export default function SettingsPanel({
  signOut,
  onClose,
  onSignedOut,
  onChanged,
  onGettingStarted,
}: {
  onClose: () => void;
  onSignedOut: (notice: string) => void;
  onChanged: () => void;
  signOut: () => Promise<void>;
  onGettingStarted: () => Promise<void>;
}) {
  const [settings, setSettings] = useState<LibrarySettings | null>(null);
  const [loadError, setLoadError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState<
    "portability" | "disconnect" | "security" | null
  >(null);
  const [chatgptPassword, setChatgptPassword] = useState("");
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const actionLock = useRef(false);
  const cancelDisconnect = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (confirmDisconnect) cancelDisconnect.current?.focus();
  }, [confirmDisconnect]);
  useEffect(() => {
    let active = true;
    api<unknown>("/api/settings")
      .then((result) => {
        const parsed = settingsSchema.parse(result);
        if (active) {
          setSettings(parsed);
          setLoadError("");
        }
      })
      .catch(() => {
        if (active) setLoadError("Settings could not be loaded.");
      });
    return () => {
      active = false;
    };
  }, [attempt]);
  const setAISearch = async (enabled: boolean) => {
    if (actionLock.current) return;
    actionLock.current = true;
    setBusy("security");
    setError("");
    try {
      const result = await api<{ aiSearchEnabled: boolean }>(
        "/api/preferences",
        "PATCH",
        { aiSearchEnabled: enabled },
      );
      setSettings((value) => (value ? { ...value, ...result } : value));
      setNotice(
        enabled
          ? "AI search enabled. Saved text may be indexed with OpenAI when you search."
          : "Keyword-only search enabled. Search makes no OpenAI requests.",
      );
      onChanged();
    } catch (e) {
      setError(message(e));
    } finally {
      actionLock.current = false;
      setBusy(null);
    }
  };
  const disconnect = async () => {
    if (actionLock.current) return;
    actionLock.current = true;
    setBusy("disconnect");
    setError("");
    setNotice("");
    try {
      await api("/api/revoke-connections", "POST", {});
      setSettings((value) => (value ? { ...value, connectedApps: 0 } : value));
      setConfirmDisconnect(false);
      setNotice("App connections disconnected. Your library is unchanged.");
    } catch {
      setError("Could not disconnect apps. Please try again.");
    } finally {
      actionLock.current = false;
      setBusy(null);
    }
  };
  const [section, setSection] = useState(
    new URLSearchParams(location.search).has("chatgpt")
      ? "Capture & connections"
      : "Account & recovery",
  );
  return (
    <Panel
      title="Settings"
      onClose={() => {
        if (!actionLock.current) onClose();
      }}
    >
      <div className="panel-body settings-body">
        <Alert text={error} />
        <div className="settings-nav">
          <select
            aria-label="Settings section"
            value={section}
            disabled={!!busy}
            onChange={(e) => {
              setSection(e.target.value);
              setNotice("");
              setError("");
              e.target.closest(".panel-body")?.scrollTo(0, 0);
            }}
          >
            {[
              "Account & recovery",
              "Backup & storage",
              "Capture & connections",
              "AI & privacy",
              "Getting started",
            ].map((label) => (
              <option key={label}>{label}</option>
            ))}
          </select>
          <button disabled={!!busy} onClick={() => void signOut()}>
            Sign out
          </button>
        </div>
        {notice && (
          <p className="settings-notice" role="status">
            {notice}
          </p>
        )}
        <Alert text={loadError} />
        {loadError && (
          <button
            onClick={() => {
              setLoadError("");
              setAttempt((value) => value + 1);
            }}
          >
            <RotateCcw size={16} />
            Retry settings
          </button>
        )}
        {!settings && !loadError && (
          <div className="settings-loading" role="status">
            <Busy />
            Loading settings
          </div>
        )}
        <div className="settings-group" hidden={section !== "Backup & storage"}>
          {" "}
          <PortabilitySettings
            disabled={busy !== null}
            onBusyChange={(active) => {
              actionLock.current = active;
              setBusy(active ? "portability" : null);
            }}
            onChange={() => {
              onChanged();
              setAttempt((value) => value + 1);
            }}
          />
          {settings?.storage && (
            <section
              className="settings-section"
              aria-labelledby="settings-storage"
            >
              <h3 id="settings-storage">Storage</h3>
              <p>
                {bytesLabel(settings.storage.attachmentBytes)} of{" "}
                {bytesLabel(settings.storage.attachmentLimitBytes)} attachments
                used.
              </p>
              <progress
                aria-label="Attachment storage used"
                value={settings.storage.attachmentBytes}
                max={settings.storage.attachmentLimitBytes}
              />
              <dl className="settings-facts">
                <div>
                  <dt>Active originals</dt>
                  <dd>{bytesLabel(settings.storage.activeBytes)}</dd>
                </div>
                <div>
                  <dt>Trash originals</dt>
                  <dd>{bytesLabel(settings.storage.trashBytes)}</dd>
                </div>
                <div>
                  <dt>Unattached uploads</dt>
                  <dd>{bytesLabel(settings.storage.abandonedBytes)}</dd>
                </div>
                <div>
                  <dt>Awaiting expired cleanup</dt>
                  <dd>{bytesLabel(settings.storage.expiredBytes)}</dd>
                </div>
                <div>
                  <dt>Drops</dt>
                  <dd>
                    {settings.storage.dropCount} / {settings.storage.dropLimit}
                  </dd>
                </div>
                <div>
                  <dt>Saved text</dt>
                  <dd>
                    {bytesLabel(settings.storage.textBytes)} /{" "}
                    {bytesLabel(settings.storage.textLimitBytes)}
                  </dd>
                </div>
              </dl>
              <p>
                Trash retains its originals for seven days. Unattached uploads
                expire after 24 hours; discarded captures release their
                unreferenced upload sooner. Shared originals are counted once.
              </p>
            </section>
          )}
          <section
            className="settings-section"
            aria-labelledby="settings-trash"
          >
            <h3 id="settings-trash">
              <Trash2 size={17} />
              Trash
            </h3>
            <dl className="settings-facts">
              <div>
                <dt>Retention</dt>
                <dd>7 days · Fixed</dd>
              </div>
            </dl>
            <p>
              Drops in Trash can be restored for seven days. After their
              deadline, drops and any unshared source files are permanently
              deleted.
            </p>
            <p>
              Cleanup runs hourly while the server is running and at startup.
              Restoring a drop cancels its deletion and preserves its bookmark.
            </p>
          </section>
        </div>
        <div
          className="settings-group"
          hidden={section !== "Capture & connections"}
        >
          {" "}
          <section
            className="settings-section"
            aria-labelledby="settings-connections"
          >
            <h3 id="settings-connections">
              <PlugZap size={17} />
              Connections
            </h3>
            <p>
              {settings
                ? settings.connectedApps === 0
                  ? "No connected apps."
                  : `${settings.connectedApps} connected ${settings.connectedApps === 1 ? "app" : "apps"}.`
                : "Connection status unavailable."}
            </p>
            <p>
              Disconnecting revokes connected apps’ access to your library. Your
              drops and this browser session stay intact.
              {settings?.chatgpt &&
                " ChatGPT sign-in and plan usage are managed separately below."}
            </p>
            {confirmDisconnect ? (
              <div className="settings-confirm">
                <p>
                  Disconnect all apps? They will need approval to reconnect.
                </p>
                <div className="actions">
                  <button
                    ref={cancelDisconnect}
                    disabled={busy !== null}
                    onClick={() => setConfirmDisconnect(false)}
                  >
                    Cancel
                  </button>
                  <button
                    className="danger"
                    disabled={busy !== null}
                    onClick={() => void disconnect()}
                  >
                    {busy === "disconnect" ? <Busy /> : <PlugZap size={16} />}
                    {busy === "disconnect"
                      ? "Disconnecting..."
                      : "Disconnect all"}
                  </button>
                </div>
              </div>
            ) : (
              <button
                disabled={busy !== null || !settings?.connectedApps}
                onClick={() => setConfirmDisconnect(true)}
              >
                <PlugZap size={16} />
                Disconnect all apps
              </button>
            )}
          </section>
          {(settings?.chatgpt?.enabled || settings?.chatgpt?.planRequired) && (
            <section
              className="settings-section chatgpt-settings"
              aria-labelledby="settings-chatgpt"
            >
              <h3 id="settings-chatgpt">ChatGPT account</h3>
              <p>
                {settings.chatgpt.connected
                  ? "ChatGPT is connected for sign-in."
                  : "Connect ChatGPT to this Drop It account for future sign-ins."}
              </p>
              <p>
                {settings.chatgpt.planRequired
                  ? settings.chatgpt.planConnected
                    ? "AI drafts use your ChatGPT plan. Your plan limits apply; search uses keyword matching."
                    : "Connect your ChatGPT plan to use AI drafts. Manual entry and keyword search remain available."
                  : "Connecting for sign-in does not enable ChatGPT plan usage."}
              </p>
              {new URLSearchParams(location.search).get("chatgpt") ===
                "error" && (
                <Alert text="ChatGPT could not be connected. Try again with the same ChatGPT account, or disconnect the existing link first." />
              )}
              {settings.chatgpt.enabled && (
                <>
                  <label>
                    Current Drop It password
                    <input
                      type="password"
                      autoComplete="current-password"
                      value={chatgptPassword}
                      maxLength={128}
                      disabled={busy !== null}
                      onChange={(e) => setChatgptPassword(e.target.value)}
                    />
                  </label>
                  <button
                    className="button"
                    disabled={busy !== null || !chatgptPassword}
                    onClick={async () => {
                      if (actionLock.current) return;
                      actionLock.current = true;
                      setBusy("security");
                      setError("");
                      try {
                        const result = await api<{ url: string }>(
                          "/api/chatgpt/start",
                          "POST",
                          {
                            link: true,
                            plan: settings.chatgpt?.planAvailable ?? false,
                            currentPassword: chatgptPassword,
                          },
                        );
                        setChatgptPassword("");
                        location.assign(result.url);
                      } catch (e) {
                        setError(message(e));
                        actionLock.current = false;
                        setBusy(null);
                      }
                    }}
                  >
                    Continue with ChatGPT
                  </button>
                  {settings.chatgpt.planAvailable && (
                    <p>
                      You will be asked to allow Drop It to use your ChatGPT
                      plan for drafts. If access expires or you reach a limit,
                      drafts stop without using the site's API key.
                    </p>
                  )}
                  {settings.chatgpt.connected && (
                    <button
                      className="button secondary"
                      disabled={busy !== null || !chatgptPassword}
                      onClick={async () => {
                        if (actionLock.current) return;
                        actionLock.current = true;
                        setBusy("security");
                        setError("");
                        try {
                          const result = await api<{ revoked: boolean }>(
                            "/api/chatgpt/disconnect",
                            "POST",
                            { currentPassword: chatgptPassword },
                          );
                          setChatgptPassword("");
                          setAttempt((value) => value + 1);
                          onChanged();
                          setNotice(
                            result.revoked
                              ? "ChatGPT disconnected. Use your Drop It password to sign in."
                              : "Disconnected locally. Remote revocation could not be confirmed; also disconnect Drop It in ChatGPT Settings.",
                          );
                        } catch (e) {
                          setError(message(e));
                        } finally {
                          actionLock.current = false;
                          setBusy(null);
                        }
                      }}
                    >
                      Disconnect ChatGPT
                    </button>
                  )}
                </>
              )}
              <a
                className="chatgpt-usage-link"
                href="https://chatgpt.com/settings/usage"
                target="_blank"
                rel="noreferrer"
              >
                Manage usage in ChatGPT
              </a>
            </section>
          )}
          <section className="settings-section" aria-labelledby="settings-help">
            <h3 id="settings-help">Capture and help</h3>
            <p>
              All drops contains everything outside Trash. Bookmarks are drops
              you can toggle with the ribbon. Links keep their address. In New
              drop, optionally retrieve a public page before saving.
            </p>
            <p>
              Paste an image into New drop, or use the file picker. On browsers
              that support installed web apps, install Drop It to share text and
              links into an unsaved draft.
            </p>
            <button
              disabled={busy !== null}
              onClick={async () => {
                try {
                  if (!("serviceWorker" in navigator))
                    throw new Error(
                      "This browser does not support installed web sharing. Use New drop instead.",
                    );
                  await navigator.serviceWorker.register("/sw.js");
                  setNotice(
                    "Sharing is ready. Use your browser’s Install app or Add to Home Screen command, then look for Drop It in its share menu. Availability depends on the browser.",
                  );
                } catch (e) {
                  setError(message(e));
                }
              }}
            >
              Prepare mobile sharing
            </button>
            <nav className="help-links" aria-label="Settings help">
              <a href="/support">Contact support</a>
              <a href="/privacy">Privacy</a>
              <a href="/terms">Terms</a>
            </nav>
          </section>
        </div>
        <div className="settings-group" hidden={section !== "AI & privacy"}>
          {" "}
          <section className="settings-section" aria-labelledby="settings-ai">
            <h3 id="settings-ai">
              <Sparkles size={17} />
              AI &amp; privacy
            </h3>
            <dl className="settings-facts">
              <div>
                <dt>OpenAI</dt>
                <dd>
                  {settings
                    ? settings.chatgpt?.planRequired
                      ? settings.chatgpt.planConnected
                        ? "ChatGPT plan"
                        : "Connect ChatGPT plan"
                      : settings.aiConfigured
                        ? "Configured"
                        : "Not configured"
                    : "Unknown"}
                </dd>
              </div>
            </dl>
            <p>
              Drafting sends the selected source text, link and image or PDF
              content to OpenAI when you request a draft.
              {!settings?.chatgpt?.planRequired &&
                " Optional AI search sends your query and may index excerpts from all drops in the selected view and pool (up to 10,000), including unrelated notes and transcription. Indexing continues in the background for the selected filters, even after you leave the page. Turning AI search off cancels queued indexing. Unchanged indexed text is cached."}{" "}
              Keyword-only search makes no OpenAI requests.
            </p>
            <label className="preference-checkbox">
              <input
                type="checkbox"
                checked={
                  !settings?.chatgpt?.planRequired &&
                  (settings?.aiSearchEnabled ?? false)
                }
                disabled={
                  busy !== null ||
                  !settings?.aiConfigured ||
                  settings?.chatgpt?.planRequired
                }
                onChange={(event) => void setAISearch(event.target.checked)}
              />
              Allow AI search for this account in the website and connected apps
            </label>
            <p>
              {settings?.chatgpt?.planRequired
                ? "ChatGPT authorization stays on the server. Your ChatGPT plan limits and applicable OpenAI data policies apply. Keyword search makes no AI requests."
                : "API keys stay on the server. Configuration does not confirm API access or available credit. OpenAI usage charges and the site's OpenAI project data policies apply."}
            </p>
          </section>
        </div>
        <div className="settings-group" hidden={section !== "Getting started"}>
          {" "}
          <section
            className="settings-section"
            aria-labelledby="settings-getting-started"
          >
            <h3 id="settings-getting-started">Getting started</h3>
            <p>
              Save a drop, connect a capture method, and find something in your
              library.
            </p>
            <button
              disabled={busy !== null}
              onClick={() =>
                void onGettingStarted().catch(() =>
                  setError("Could not open getting started. Please try again."),
                )
              }
            >
              Open getting started
            </button>
          </section>
          <nav className="help-links">
            <a href="/support">Support</a>
            <a href="/privacy">Privacy</a>
          </nav>
        </div>
        <div
          className="settings-group"
          hidden={section !== "Account & recovery"}
        >
          <button onClick={() => setSection("Backup & storage")}>
            Back up my library
          </button>{" "}
          <SecuritySettings
            disabled={busy !== null}
            beginAction={() => {
              if (actionLock.current) return false;
              actionLock.current = true;
              setBusy("security");
              setError("");
              setNotice("");
              return true;
            }}
            endAction={() => {
              actionLock.current = false;
              setBusy(null);
            }}
            onSignedOut={onSignedOut}
          />
        </div>{" "}
      </div>
    </Panel>
  );
}
