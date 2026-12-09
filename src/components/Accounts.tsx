// Settings → Sync: servers with accounts (each space an entry, switchable like
// a server), servers set up with their token as before (with the way to an
// account once the server has them), and adding either.
import { useEffect, useState } from "react";
import { isMobile } from "../lib/platform";
import { accountOf, useStore } from "../store";
import { legacyState, serverInfo, type AccountMe } from "../db/account";
import { cleanUrl, hostName, type SyncServer } from "../db/sync";
import { Icon } from "./ui";

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** A sync state line: dot and words. */
function SyncLine({ server }: { server: SyncServer }) {
  const st = useStore((s) => s.serverSync[server.id]);
  const status = server.gone
    ? "No longer a member: not synced. Its lists stay on this device until you remove them."
    : !server.enabled
      ? "Off: its lists are hidden and it is not synced."
      : st?.status === "syncing"
        ? "Syncing…"
        : st?.status === "error"
          ? (st.message ?? "Sync failed")
          : st?.last
            ? `Synced at ${new Date(st.last).toLocaleTimeString()}${st.version && st.version !== "dev" ? ` · server ${st.version}` : ""}`
            : "Connected";
  const kind = server.gone ? "error" : server.enabled ? (st?.status === "idle" && st.outdated ? "outdated" : (st?.status ?? "idle")) : "off";
  return (
    <span className={`sync-state sync-${kind}`}>
      <i className="sync-dot" />
      {status}
    </span>
  );
}

/** Username and password, and what the button does with them. */
function Credentials({
  user,
  setUser,
  pass,
  setPass,
  fixedUser,
  newPassword,
}: {
  user: string;
  setUser: (v: string) => void;
  pass: string;
  setPass: (v: string) => void;
  fixedUser?: boolean;
  newPassword?: boolean;
}) {
  return (
    <>
      <div className="form-row">
        <label>Username</label>
        <input value={user} onChange={(e) => setUser(e.target.value)} placeholder="patrick" autoCapitalize="none" autoCorrect="off" spellCheck={false} autoComplete="username" readOnly={fixedUser} />
      </div>
      <div className="form-row">
        <label>Password</label>
        <input type="password" value={pass} onChange={(e) => setPass(e.target.value)} placeholder={newPassword ? "At least 8 characters" : ""} autoComplete={newPassword ? "new-password" : "current-password"} />
      </div>
    </>
  );
}

/**
 * A server set up with its token (as before accounts): name, address, token;
 * once its server has accounts, the way to one (set up the first, or sign in),
 * which turns this entry into its main space's, lists and all.
 */
function ServerRow({ server, several }: { server: SyncServer; several: boolean }) {
  const st = useStore((s) => s.serverSync[server.id]);
  const updateServer = useStore((s) => s.updateServer);
  const removeServer = useStore((s) => s.removeServer);
  const setDefault = useStore((s) => s.setDefaultServer);
  const isDefault = useStore((s) => s.defaultServer === server.id);
  const syncNow = useStore((s) => s.syncNow);
  const [name, setName] = useState(server.name);
  const [url, setUrl] = useState(server.url);
  const [token, setToken] = useState(server.token);
  const [confirm, setConfirm] = useState(false);
  const changed = name.trim() !== server.name || cleanUrl(url) !== server.url || token.trim() !== server.token;
  return (
    <div className={`server-card ${server.enabled ? "" : "is-off"}`}>
      <div className="server-top">
        <input className="server-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Name" aria-label="Server name" />
        {several && (
          <button type="button" className={`server-default ${isDefault ? "is-active" : ""}`} title="New lists and Inbox tasks go to this server" onClick={() => void setDefault(server.id)}>
            {isDefault ? "Default" : "Make default"}
          </button>
        )}
        <button type="button" className="server-toggle" title={server.enabled ? "On: click to hide its lists and stop syncing" : "Off: click to show its lists and sync"} onClick={() => void updateServer(server.id, { enabled: !server.enabled })}>
          <i className={`switch ${server.enabled ? "is-on" : ""}`} />
        </button>
      </div>
      <div className="form-row">
        <label>Server URL</label>
        <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://tasks.example.org" />
      </div>
      <div className="form-row">
        <label>Token</label>
        <input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="VITRO_TOKEN of your server" />
      </div>
      {server.enabled && st?.outdated && (
        <div className="server-warn" role="status">
          <b>This server needs an update.</b> It runs an older version than the app, so not everything set here reaches your other devices. Once, on the server, in the folder you cloned the repository to (from then on it updates itself):
          <code>git pull && cd server && docker compose up -d</code>
          The apps then send what it missed again by themselves.
        </div>
      )}
      <Upgrade server={server} />
      <div className="form-actions">
        <SyncLine server={server} />
        {confirm ? (
          <>
            <button type="button" className="btn" onClick={() => setConfirm(false)}>
              Keep
            </button>
            <button type="button" className="btn is-danger" onClick={() => void removeServer(server.id)}>
              {several ? "Remove its lists from this device" : "Disconnect"}
            </button>
          </>
        ) : (
          <>
            <button type="button" className="btn" onClick={() => setConfirm(true)} title={several ? "Its lists leave this device; they stay on the server" : "Tasks stay on this device"}>
              {several ? "Remove" : "Disconnect"}
            </button>
            {changed ? (
              <button type="button" className="btn is-primary" disabled={!url.trim()} onClick={() => void updateServer(server.id, { name: name.trim() || server.name, url, token })}>
                Save and sync
              </button>
            ) : (
              server.enabled && (
                <button type="button" className="btn" onClick={() => void syncNow()}>
                  Sync now
                </button>
              )
            )}
          </>
        )}
      </div>
    </div>
  );
}

/** A token server whose server has accounts: create the first one (with its token), or sign in. */
function Upgrade({ server }: { server: SyncServer }) {
  const signIn = useStore((s) => s.signIn);
  const [state, setState] = useState<{ setup: boolean } | null>(null);
  const [open, setOpen] = useState(false);
  const [user, setUser] = useState("");
  const [pass, setPass] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    void (async () => {
      const info = await serverInfo(server.url);
      if (!info?.accounts) return;
      const st = await legacyState(server.url, server.token);
      if (live && st) setState(st);
    })();
    return () => {
      live = false;
    };
  }, [server.url, server.token]);
  if (!state) return null;
  const go = async () => {
    setBusy(true);
    setError("");
    try {
      await signIn(state.setup ? { mode: "setup", url: server.url, username: user, password: pass, token: server.token, spaceName: server.name } : { mode: "login", url: server.url, username: user, password: pass });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="account-upgrade">
      <div className="account-upgrade-text">
        <b>{state.setup ? "This server has accounts now." : "This server has accounts."}</b>{" "}
        {state.setup
          ? `Create yours: you become its admin (you invite others), and its lists become your space “${server.name}”, as they are.`
          : "Sign in: this server's lists stay where they are and sync with your account."}
      </div>
      {open ? (
        <>
          <Credentials user={user} setUser={setUser} pass={pass} setPass={setPass} newPassword={state.setup} />
          {error && <div className="account-error">{error}</div>}
          <div className="form-actions">
            <button type="button" className="btn" onClick={() => setOpen(false)}>
              Cancel
            </button>
            <button type="button" className="btn is-primary" disabled={busy || !user.trim() || !pass} onClick={() => void go()}>
              {state.setup ? "Create account" : "Sign in"}
            </button>
          </div>
        </>
      ) : (
        <div className="form-actions">
          <button type="button" className="btn is-primary" onClick={() => setOpen(true)}>
            {state.setup ? "Create account" : "Sign in"}
          </button>
        </div>
      )}
    </div>
  );
}

/** One space of an account: on or off, default, and (opened) its name and members. */
function SpaceRow({ server, info, me, accKey, several }: { server: SyncServer; info?: AccountMe["spaces"][number]; me?: AccountMe; accKey: string; several: boolean }) {
  const updateServer = useStore((s) => s.updateServer);
  const removeServer = useStore((s) => s.removeServer);
  const setDefault = useStore((s) => s.setDefaultServer);
  const isDefault = useStore((s) => s.defaultServer === server.id);
  const action = useStore((s) => s.accountAction);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(server.name);
  const [member, setMember] = useState("");
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState<string | null>(null);
  useEffect(() => setName(server.name), [server.name]);
  const owner = info?.role === "owner";
  const run = async (fn: () => Promise<unknown>) => {
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(errorText(e));
    }
  };
  const path = `/v1/spaces/${encodeURIComponent(server.space ?? "")}`;
  const others = info ? info.members.length - 1 : 0;
  return (
    <div className={`space-row ${open ? "is-open" : ""} ${server.enabled && !server.gone ? "" : "is-off"}`}>
      <div className="space-top">
        <button type="button" className="space-open" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Icon name="chevron" size={12} />
          <span className="space-name">{server.name}</span>
          <span className="space-meta">{server.gone ? "left" : info ? `${info.role === "owner" ? "Owner" : "Member"}${others ? ` · ${others + 1} people` : ""}` : ""}</span>
        </button>
        {several && !server.gone && (
          <button type="button" className={`server-default ${isDefault ? "is-active" : ""}`} title="New lists and Inbox tasks go to this space" onClick={() => void setDefault(server.id)}>
            {isDefault ? "Default" : "Make default"}
          </button>
        )}
        {!server.gone && (
          <button type="button" className="server-toggle" title={server.enabled ? "On: click to hide its lists and stop syncing" : "Off: click to show its lists and sync"} onClick={() => void updateServer(server.id, { enabled: !server.enabled })}>
            <i className={`switch ${server.enabled ? "is-on" : ""}`} />
          </button>
        )}
      </div>
      {open && (
        <div className="space-body">
          <SyncLine server={server} />
          {server.gone ? (
            <div className="form-actions">
              <button type="button" className="btn is-danger" onClick={() => void removeServer(server.id)}>
                Remove its lists from this device
              </button>
            </div>
          ) : (
            <>
              {owner && (
                <div className="form-row">
                  <label>Name</label>
                  <input value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} onBlur={() => name.trim() && name.trim() !== server.name && void run(() => action(accKey, `${path}/rename`, { name: name.trim() }))} />
                </div>
              )}
              <div className="member-list">
                {info?.members.map((m) => {
                  const self = m.id === me?.user.id;
                  const key = `${m.id}`;
                  return (
                    <div key={m.id} className="member-row">
                      <i className="member-avatar">{m.username.slice(0, 1).toUpperCase()}</i>
                      <span className="member-name">
                        {m.username}
                        {self && <em> (you)</em>}
                      </span>
                      <span className="member-role">{m.role === "owner" ? "Owner" : "Member"}</span>
                      {confirm === key ? (
                        <>
                          <button type="button" className="btn btn-small" onClick={() => setConfirm(null)}>
                            Keep
                          </button>
                          <button type="button" className="btn btn-small is-danger" onClick={() => void run(() => action(accKey, `${path}/members/remove`, { user: m.id })).then(() => setConfirm(null))}>
                            {self ? "Leave" : "Remove"}
                          </button>
                        </>
                      ) : (
                        <>
                          {owner && !self && (
                            <button type="button" className="btn btn-small" onClick={() => void run(() => action(accKey, `${path}/members/role`, { user: m.id, role: m.role === "owner" ? "member" : "owner" }))}>
                              {m.role === "owner" ? "Make member" : "Make owner"}
                            </button>
                          )}
                          {(owner || self) && (
                            <button type="button" className="btn btn-small" onClick={() => setConfirm(key)} title={self ? "Leave this space: its lists leave your devices, the space stays" : "Take them out of this space"}>
                              {self ? "Leave" : "Remove"}
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
              {owner && (
                <form
                  className="form-row member-add"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (member.trim()) void run(() => action(accKey, `${path}/members`, { username: member.trim() })).then(() => setMember(""));
                  }}
                >
                  <label>Add member</label>
                  <input value={member} onChange={(e) => setMember(e.target.value)} placeholder="Their username" autoCapitalize="none" autoCorrect="off" spellCheck={false} />
                  <button type="submit" className="btn" disabled={!member.trim()}>
                    Add
                  </button>
                </form>
              )}
            </>
          )}
          {error && <div className="account-error">{error}</div>}
        </div>
      )}
    </div>
  );
}

/** A user signed in on a server: its spaces, then devices, invitations and password. */
function AccountCard({ accKey, servers, several }: { accKey: string; servers: SyncServer[]; several: boolean }) {
  const info = useStore((s) => s.accounts[accKey]);
  const action = useStore((s) => s.accountAction);
  const signOut = useStore((s) => s.signOut);
  const signIn = useStore((s) => s.signIn);
  const syncNow = useStore((s) => s.syncNow);
  const refresh = useStore((s) => s.refreshAccounts);
  const me = info?.me;
  const first = servers[0];
  const [panel, setPanel] = useState<"" | "devices" | "invites" | "password" | "space">("");
  const [error, setError] = useState("");
  const [code, setCode] = useState<{ code: string; expires_at: number } | null>(null);
  const [oldPass, setOldPass] = useState("");
  const [newPass, setNewPass] = useState("");
  const [spaceName, setSpaceName] = useState("");
  const [confirmOut, setConfirmOut] = useState(false);
  const [reUser, setReUser] = useState(first.account ?? "");
  const [rePass, setRePass] = useState("");
  const [note, setNote] = useState("");
  useEffect(() => {
    void refresh();
  }, [refresh]);
  const run = async (fn: () => Promise<unknown>, done?: string) => {
    setError("");
    setNote("");
    try {
      await fn();
      if (done) setNote(done);
    } catch (e) {
      setError(errorText(e));
    }
  };
  const toggle = (p: typeof panel) => {
    setPanel(panel === p ? "" : p);
    setError("");
    setNote("");
  };
  const signedOut = info?.error === "signed-out";
  return (
    <div className="server-card account-card">
      <div className="account-head">
        <i className="member-avatar is-big">{(first.account ?? "?").slice(0, 1).toUpperCase()}</i>
        <div className="account-who">
          <b>{first.account}</b>
          <span>
            {hostName(first.url)}
            {me?.user.admin ? " · admin" : ""}
          </span>
        </div>
        <button type="button" className="btn" onClick={() => void syncNow()} disabled={signedOut}>
          Sync now
        </button>
      </div>
      {signedOut && (
        <div className="account-upgrade">
          <div className="account-upgrade-text">
            <b>This device was signed out.</b> Sign in again: everything here stays and syncs on.
          </div>
          <Credentials user={reUser} setUser={setReUser} pass={rePass} setPass={setRePass} fixedUser />
          <div className="form-actions">
            <button type="button" className="btn is-primary" disabled={!rePass} onClick={() => void run(() => signIn({ mode: "login", url: first.url, username: reUser, password: rePass }))}>
              Sign in
            </button>
          </div>
        </div>
      )}
      <span className="micro account-micro">Spaces</span>
      <div className="space-list">
        {servers.map((x) => (
          <SpaceRow key={x.id} server={x} info={me?.spaces.find((s) => s.id === x.space)} me={me} accKey={accKey} several={several} />
        ))}
      </div>
      <div className="account-tabs">
        <button type="button" className={`chip-btn ${panel === "space" ? "is-active" : ""}`} onClick={() => toggle("space")}>
          <Icon name="plus" size={12} /> New space
        </button>
        <button type="button" className={`chip-btn ${panel === "devices" ? "is-active" : ""}`} onClick={() => toggle("devices")}>
          Devices{me ? ` · ${me.devices.length}` : ""}
        </button>
        {me?.user.admin && (
          <button type="button" className={`chip-btn ${panel === "invites" ? "is-active" : ""}`} onClick={() => toggle("invites")}>
            Invite
          </button>
        )}
        <button type="button" className={`chip-btn ${panel === "password" ? "is-active" : ""}`} onClick={() => toggle("password")}>
          Password
        </button>
      </div>
      {panel === "space" && (
        <form
          className="account-panel"
          onSubmit={(e) => {
            e.preventDefault();
            if (spaceName.trim())
              void run(async () => {
                await action(accKey, "/v1/spaces", { name: spaceName.trim() });
                setSpaceName("");
                setPanel("");
              });
          }}
        >
          <p className="form-hint">A space of its own: its lists sync only with its members. Add them by their username once it is made.</p>
          <div className="form-row">
            <label>Name</label>
            <input value={spaceName} onChange={(e) => setSpaceName(e.target.value)} placeholder="Household" autoFocus={!isMobile} />
            <button type="submit" className="btn is-primary" disabled={!spaceName.trim()}>
              Create
            </button>
          </div>
        </form>
      )}
      {panel === "devices" && me && (
        <div className="account-panel">
          {me.devices.map((d) => (
            <div key={d.id} className="member-row">
              <i className="member-avatar">
                <Icon name="window" size={12} />
              </i>
              <span className="member-name">
                {d.name || "Device"}
                {d.current && <em> (this one)</em>}
              </span>
              <span className="member-role">{d.current ? "now" : `seen ${new Date(d.last_seen).toLocaleDateString()}`}</span>
              {!d.current && (
                <button type="button" className="btn btn-small" onClick={() => void run(() => action(accKey, "/v1/devices/remove", { id: d.id }))} title="Signs this device out: it syncs no more until signed in again">
                  Sign out
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      {panel === "invites" && me?.user.admin && (
        <div className="account-panel">
          <p className="form-hint">An invitation makes one account on this server, with a private space of its own. Give the code to the person; it works once, for seven days. Then add them to a space by their username.</p>
          {code && (
            <div className="invite-code">
              <code>{code.code}</code>
              <button type="button" className="btn btn-small" onClick={() => void navigator.clipboard?.writeText(code.code).then(() => setNote("Copied."))}>
                <Icon name="copy" size={12} /> Copy
              </button>
            </div>
          )}
          {me.invites?.map((i) => (
            <div key={i.id} className="member-row">
              <i className="member-avatar">
                <Icon name="link" size={12} />
              </i>
              <span className="member-name">Open invitation</span>
              <span className="member-role">until {new Date(i.expires_at).toLocaleDateString()}</span>
              <button type="button" className="btn btn-small" onClick={() => void run(() => action(accKey, "/v1/invites/remove", { id: i.id }))}>
                Withdraw
              </button>
            </div>
          ))}
          <div className="form-actions">
            <button type="button" className="btn is-primary" onClick={() => void run(async () => setCode((await action<{ invite: { code: string; expires_at: number } }>(accKey, "/v1/invites")).invite))}>
              New invitation code
            </button>
          </div>
        </div>
      )}
      {panel === "password" && (
        <form
          className="account-panel"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              await action(accKey, "/v1/password", { old: oldPass, new: newPass });
              setOldPass("");
              setNewPass("");
            }, "Password changed.");
          }}
        >
          <div className="form-row">
            <label>Current</label>
            <input type="password" value={oldPass} onChange={(e) => setOldPass(e.target.value)} autoComplete="current-password" />
          </div>
          <div className="form-row">
            <label>New</label>
            <input type="password" value={newPass} onChange={(e) => setNewPass(e.target.value)} placeholder="At least 8 characters" autoComplete="new-password" />
          </div>
          <div className="form-actions">
            <button type="submit" className="btn is-primary" disabled={!oldPass || newPass.length < 8}>
              Change password
            </button>
          </div>
        </form>
      )}
      {error && <div className="account-error">{error}</div>}
      {note && <div className="account-note">{note}</div>}
      <div className="form-actions">
        {confirmOut ? (
          <>
            <button type="button" className="btn" onClick={() => setConfirmOut(false)}>
              Keep
            </button>
            <button type="button" className="btn is-danger" onClick={() => void signOut(accKey)}>
              {several ? "Sign out: its lists leave this device" : "Sign out"}
            </button>
          </>
        ) : (
          <button type="button" className="btn" onClick={() => setConfirmOut(true)} title={several ? "Its spaces' lists leave this device; they stay on the server" : "Tasks stay on this device"}>
            Sign out
          </button>
        )}
      </div>
    </div>
  );
}

type AddMode = "login" | "register" | "token";

/** Adding a server: sign in, register with an invitation, or (a server without accounts) its token. */
function AddServer({ first, onDone }: { first: boolean; onDone: () => void }) {
  const addServer = useStore((s) => s.addServer);
  const signIn = useStore((s) => s.signIn);
  const [mode, setMode] = useState<AddMode>("login");
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const [token, setToken] = useState("");
  const [user, setUser] = useState("");
  const [pass, setPass] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const ready = url.trim() && (mode === "token" ? true : user.trim() && pass && (mode === "login" || code.trim()));
  const go = async () => {
    setBusy(true);
    setError("");
    try {
      if (mode === "token") await addServer({ name, url, token });
      else if (mode === "login") await signIn({ mode: "login", url, username: user, password: pass });
      else await signIn({ mode: "register", url, username: user, password: pass, code });
      onDone();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="server-card is-new">
      <div className="seg-tabs" role="tablist">
        {(
          [
            ["login", "Sign in"],
            ["register", "Invitation"],
            ["token", "Token"],
          ] as [AddMode, string][]
        ).map(([m, label]) => (
          <button key={m} type="button" role="tab" aria-selected={mode === m} className={mode === m ? "is-active" : ""} onClick={() => setMode(m)}>
            {label}
          </button>
        ))}
      </div>
      <div className="form-row">
        <label>Server URL</label>
        <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://tasks.example.org" autoCapitalize="none" autoCorrect="off" spellCheck={false} />
      </div>
      {mode === "token" ? (
        <>
          <div className="form-row">
            <label>Name</label>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder={first ? "Home" : "Work"} />
          </div>
          <div className="form-row">
            <label>Token</label>
            <input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="VITRO_TOKEN of your server" />
          </div>
        </>
      ) : (
        <>
          {mode === "register" && (
            <div className="form-row">
              <label>Invitation code</label>
              <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="ABCD-EFGH-JKLM-NPQR" autoCapitalize="characters" autoCorrect="off" spellCheck={false} />
            </div>
          )}
          <Credentials user={user} setUser={setUser} pass={pass} setPass={setPass} newPassword={mode === "register"} />
        </>
      )}
      {error && <div className="account-error">{error}</div>}
      <div className="form-actions">
        <span className="sync-state sync-off">
          <i className="sync-dot" />
          {mode === "register" ? "A new account, with a private space of its own." : first ? "Not connected. Tasks stay on this device." : "Its lists join the others."}
        </span>
        {!first && (
          <button type="button" className="btn" onClick={onDone}>
            Cancel
          </button>
        )}
        <button type="button" className="btn is-primary" disabled={busy || !ready} onClick={() => void go()}>
          {mode === "token" ? "Add and sync" : mode === "login" ? "Sign in" : "Create account"}
        </button>
      </div>
    </div>
  );
}

/** Settings → Sync. */
export function ServersSection() {
  const servers = useStore((s) => s.servers);
  const [adding, setAdding] = useState(false);
  const open = adding || servers.length === 0;
  // Accounts in the order of their first space; token servers as they are.
  const groups: ({ kind: "account"; key: string; servers: SyncServer[] } | { kind: "token"; server: SyncServer })[] = [];
  for (const x of servers) {
    const key = accountOf(x);
    if (!key) groups.push({ kind: "token", server: x });
    else {
      const g = groups.find((y) => y.kind === "account" && y.key === key);
      if (g && g.kind === "account") g.servers.push(x);
      else groups.push({ kind: "account", key, servers: [x] });
    }
  }
  const several = servers.length > 1;
  return (
    <section>
      <span className="micro">Sync</span>
      {groups.map((g) => (g.kind === "account" ? <AccountCard key={g.key} accKey={g.key} servers={g.servers} several={several} /> : <ServerRow key={g.server.id} server={g.server} several={several} />))}
      {open ? (
        <AddServer first={servers.length === 0} onDone={() => setAdding(false)} />
      ) : (
        <button type="button" className="btn server-add" onClick={() => setAdding(true)}>
          <Icon name="plus" size={13} /> Add server or account
        </button>
      )}
      <p className="form-hint">
        {servers.length
          ? `Each space (or server) keeps its own lists; the views show the lists of every one that is on, together. Switch one off${isMobile ? "" : " (here or in the title bar)"} to hide its lists. New lists and Inbox tasks go to the default one; a list or task moved onto another one's list goes over to it.`
          : "The first server takes the lists on this device. Signed in, every space you are a member of comes along, each with its own lists."}
      </p>
    </section>
  );
}


