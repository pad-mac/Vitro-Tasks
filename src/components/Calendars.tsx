// Settings → Calendars: calendars linked to lists. The sync server keeps them
// up to date (server/src/feeds.ts), so every device gets their tasks through
// its ordinary sync: a calendar's address (one way, every half hour), or a
// Google Calendar through the connected Google account (both ways).
import { useCallback, useEffect, useRef, useState } from "react";
import { AccountError, call } from "../db/account";
import type { SyncServer } from "../db/sync";
import { openExternal } from "../lib/platform";
import { useStore } from "../store";
import { Icon, ListChooser, Popover } from "./ui";

interface Feed {
  id: string;
  kind: "ics" | "google";
  name: string;
  list_id: string;
  host: string | null;
  calendar: string | null;
  account: string | null;
  writable: boolean;
  last_sync: number | null;
  last_error: string | null;
}

interface GoogleState {
  configured: boolean;
  connected: boolean;
  email: string | null;
  /** Google turned the connection down (removed, or expired): connecting again keeps the links. */
  broken?: boolean;
}

interface GoogleCalendar {
  id: string;
  name: string;
  color: string;
  writable: boolean;
  primary: boolean;
}

const deviceZone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return "";
  }
};

function ago(ms: number | null): string {
  if (!ms) return "not yet read";
  const min = Math.round((Date.now() - ms) / 60000);
  if (min < 1) return "read just now";
  if (min < 60) return `read ${min} min ago`;
  const h = Math.round(min / 60);
  return h < 24 ? `read ${h} h ago` : `read ${Math.round(h / 24)} d ago`;
}

const message = (e: unknown) => (e instanceof AccountError || e instanceof Error ? e.message : String(e));

/** A list of one server (or space), picked from a menu. */
function ListPick({ server, value, onPick }: { server: string; value: string | null; onPick: (id: string) => void }) {
  const list = useStore((s) => (value ? s.lists.find((l) => l.id === value) : undefined));
  return (
    <Popover
      className="cal-list-pick"
      trigger={
        <span className="font-trigger">
          {list ? (
            <>
              <i className="dot" style={{ background: list.color }} />
              {list.name}
            </>
          ) : (
            <span className="faint">Into list…</span>
          )}
          <Icon name="chevron" size={11} />
        </span>
      }
    >
      {(close) => (
        <ListChooser
          current={value}
          only={server}
          onPick={(id) => {
            if (id) onPick(id);
            close();
          }}
        />
      )}
    </Popover>
  );
}

function FeedRow({ feed, busy, onSync, onRemove }: { feed: Feed; busy: boolean; onSync: () => void; onRemove: () => void }) {
  const list = useStore((s) => s.lists.find((l) => l.id === feed.list_id));
  const [confirm, setConfirm] = useState(false);
  return (
    <div className="cal-feed">
      <Icon name={feed.kind === "google" ? "calendar" : "link"} size={15} />
      <div className="cal-feed-text">
        <span className="cal-feed-name">
          <b>{feed.name}</b>
          <span className="cal-arrow">→</span>
          {list ? (
            <span className="cal-feed-list">
              <i className="dot" style={{ background: list.color }} />
              {list.name}
            </span>
          ) : (
            <span className="faint">a list not on this device</span>
          )}
        </span>
        <span className={`cal-feed-meta ${feed.last_error ? "is-error" : ""}`}>
          {feed.last_error ?? `${feed.kind === "google" ? (feed.writable ? "Both ways" : "Read only") + (feed.account ? ` · ${feed.account}` : "") : (feed.host ?? "")} · ${ago(feed.last_sync)}`}
        </span>
      </div>
      {confirm ? (
        <>
          <button type="button" className="btn btn-small" onClick={() => setConfirm(false)}>
            Keep
          </button>
          <button type="button" className="btn btn-small is-danger" title="Its tasks stay as they are" onClick={onRemove}>
            Unlink
          </button>
        </>
      ) : (
        <>
          <button type="button" className="icon-btn" title="Read it now" aria-label="Read it now" disabled={busy} onClick={onSync}>
            <Icon name="sync" size={14} />
          </button>
          <button type="button" className="icon-btn" title="Unlink (its tasks stay)" aria-label="Unlink" onClick={() => setConfirm(true)}>
            <Icon name="x" size={14} />
          </button>
        </>
      )}
    </div>
  );
}

/** One space's (or token server's) linked calendars, and linking more. */
function SpaceCalendars({ server, heading }: { server: SyncServer; heading: boolean }) {
  const space = server.space ?? "main";
  const base = `/v1/spaces/${encodeURIComponent(space)}/feeds`;
  const syncNow = useStore((s) => s.syncNow);
  const [feeds, setFeeds] = useState<Feed[] | null>(null);
  const [google, setGoogle] = useState<GoogleState | null>(null);
  const [calendars, setCalendars] = useState<GoogleCalendar[] | null>(null);
  const [adding, setAdding] = useState<"" | "url" | "google">("");
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const [listId, setListId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unsupported, setUnsupported] = useState(false);
  const alive = useRef(true);
  useEffect(() => () => void (alive.current = false), []);

  const run = useCallback(
    async (fn: () => Promise<void>) => {
      setBusy(true);
      setError(null);
      try {
        await fn();
      } catch (e) {
        if (alive.current) setError(message(e));
      } finally {
        if (alive.current) setBusy(false);
      }
    },
    [],
  );
  const opts = { token: server.token };
  const load = useCallback(async () => {
    try {
      const [f, g] = await Promise.all([call<{ feeds: Feed[] }>(server.url, base, { ...opts, body: {} }), call<GoogleState>(server.url, "/v1/google", opts)]);
      if (!alive.current) return;
      setFeeds(f.feeds);
      setGoogle(g);
    } catch (e) {
      if (!alive.current) return;
      // A server from before calendars (it updates itself).
      if (e instanceof AccountError && e.status === 404) setUnsupported(true);
      else setError(message(e));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [server.url, server.token, base]);
  useEffect(() => void load(), [load]);

  // Connected in the browser: the server knows within seconds.
  useEffect(() => {
    if (!waiting) return;
    const until = Date.now() + 5 * 60 * 1000;
    const t = setInterval(async () => {
      if (Date.now() > until) return setWaiting(false);
      const g = await call<GoogleState>(server.url, "/v1/google", opts).catch(() => null);
      if (g?.connected && !g.broken && alive.current) {
        setGoogle(g);
        setWaiting(false);
        setCalendars(null);
        void load();
      }
    }, 2000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting, server.url, server.token]);

  useEffect(() => {
    if (adding !== "google" || !google?.connected || google.broken || calendars) return;
    void run(async () => {
      const r = await call<{ calendars: GoogleCalendar[] }>(server.url, "/v1/google/calendars", opts);
      if (alive.current) setCalendars(r.calendars);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adding, google?.connected, google?.broken]);

  const connect = () =>
    void run(async () => {
      const r = await call<{ url: string }>(server.url, "/v1/google/start", { ...opts, body: {} });
      await openExternal(r.url);
      setWaiting(true);
    });

  const done = async (f: Feed[]) => {
    setFeeds(f);
    // Its tasks are on the server now: here they come.
    await syncNow();
  };

  if (unsupported)
    return (
      <div className="cal-space">
        {heading && <b className="cal-space-name">{server.name}</b>}
        <p className="form-hint">This server does not link calendars yet. It updates itself within a quarter of an hour of a release.</p>
      </div>
    );

  const linked = new Set((feeds ?? []).filter((f) => f.kind === "google").map((f) => f.calendar));
  return (
    <div className="cal-space">
      {heading && <b className="cal-space-name">{server.name}</b>}
      {feeds === null ? (
        !error && <p className="form-hint">Loading…</p>
      ) : (
        feeds.length > 0 && (
          <div className="cal-feeds">
            {feeds.map((f) => (
              <FeedRow
                key={f.id}
                feed={f}
                busy={busy}
                onSync={() => void run(async () => done((await call<{ feeds: Feed[] }>(server.url, `${base}/sync`, { ...opts, body: { id: f.id } })).feeds))}
                onRemove={() => void run(async () => setFeeds((await call<{ feeds: Feed[] }>(server.url, `${base}/remove`, { ...opts, body: { id: f.id } })).feeds))}
              />
            ))}
          </div>
        )
      )}

      {adding === "url" && (
        <div className="account-panel cal-add">
          <div className="form-row">
            <label>Address</label>
            <input
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://… or webcal://…  (.ics)"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              inputMode="url"
            />
          </div>
          <div className="form-row">
            <label>Name</label>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Optional" />
          </div>
          <div className="form-row">
            <label>List</label>
            <ListPick server={server.id} value={listId} onPick={setListId} />
          </div>
          <p className="form-hint">
            Read every half hour, one way: changes there come into the list, and what it removes goes to the trash. For a Google calendar without signing in, use its “Secret address in iCal
            format” (Google Calendar → the calendar's settings → Integrate calendar).
          </p>
          <div className="form-actions">
            <button type="button" className="btn" onClick={() => setAdding("")}>
              Cancel
            </button>
            <button
              type="button"
              className="btn is-primary"
              disabled={busy || !url.trim() || !listId}
              onClick={() =>
                void run(async () => {
                  const r = await call<{ feeds: Feed[] }>(server.url, `${base}/add`, { ...opts, body: { url: url.trim(), name: name.trim(), list_id: listId, tz: deviceZone() } });
                  setUrl("");
                  setName("");
                  setAdding("");
                  await done(r.feeds);
                })
              }
            >
              {busy ? "Reading…" : "Subscribe"}
            </button>
          </div>
        </div>
      )}

      {adding === "google" && google && (
        <div className="account-panel cal-add">
          {!google.configured ? (
            <p className="form-hint">
              The server needs a Google client of its own for this (GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and PUBLIC_URL; the README says how). Until then, a Google calendar can still be
              subscribed to by its secret iCal address, one way.
            </p>
          ) : !google.connected ? (
            <>
              <p className="form-hint">Google asks in the browser which account, and whether this server may read and change its calendars' events. Nothing is linked until you pick a calendar here.</p>
              <div className="form-actions">
                <button type="button" className="btn" onClick={() => setAdding("")}>
                  Cancel
                </button>
                <button type="button" className="btn is-primary" disabled={busy || waiting} onClick={connect}>
                  {waiting ? "Waiting for Google…" : "Connect Google"}
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="cal-google-head">
                <span>
                  Google · <b>{google.email ?? "connected"}</b>
                </span>
                <button
                  type="button"
                  className="btn btn-small"
                  title="Its calendars are unlinked; their tasks stay"
                  onClick={() =>
                    void run(async () => {
                      setGoogle(await call<GoogleState>(server.url, "/v1/google/disconnect", { ...opts, body: {} }));
                      setCalendars(null);
                      await load();
                    })
                  }
                >
                  Disconnect
                </button>
              </div>
              {google.broken ? (
                <p className="form-hint">
                  Google no longer accepts this connection: it was removed in the Google account, or it ran out (a Google client in testing mode gives one for 7 days). Connect again with the same
                  account and the linked calendars go on as before.
                </p>
              ) : (
                <>
                <div className="form-row">
                  <label>List</label>
                  <ListPick server={server.id} value={listId} onPick={setListId} />
                </div>
                {calendars === null ? (
                  <p className="form-hint">Loading calendars…</p>
                ) : (
                  <div className="cal-google-list">
                    {calendars.map((c) => (
                      <div key={c.id} className="cal-google-row">
                        <i className="dot" style={{ background: c.color || "var(--faint)" }} />
                        <span className="cal-google-name">
                          {c.name}
                          {!c.writable && <em> · read only</em>}
                        </span>
                        {linked.has(c.id) ? (
                          <span className="faint">Linked</span>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-small"
                            disabled={busy || !listId}
                            title={listId ? undefined : "Pick the list first"}
                            onClick={() =>
                              void run(async () => {
                                const r = await call<{ feeds: Feed[] }>(server.url, `${base}/add`, { ...opts, body: { kind: "google", calendar: c.id, list_id: listId, tz: deviceZone() } });
                                setAdding("");
                                await done(r.feeds);
                              })
                            }
                          >
                            Link
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
                <p className="form-hint">
                  Both ways: its events come into the list, and the list's tasks with a date go to the calendar (title, description, place, dates, times, repeat). Deleting on one side deletes
                  on the other. Unlinking leaves the tasks as they are.
                </p>
                </>
              )}
              <div className="form-actions">
                <button type="button" className="btn" onClick={() => setAdding("")}>
                  Close
                </button>
                {google.broken && (
                  <button type="button" className="btn is-primary" disabled={busy || waiting} onClick={connect}>
                    {waiting ? "Waiting for Google…" : "Connect again"}
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {!adding && feeds !== null && (
        <div className="form-actions">
          <button type="button" className="btn" onClick={() => setAdding("url")}>
            <Icon name="link" size={13} /> Subscribe to an address
          </button>
          <button type="button" className="btn" onClick={() => setAdding("google")}>
            <Icon name="calendar" size={13} /> Google Calendar
          </button>
        </div>
      )}
      {error && <p className="account-error">{error}</p>}
    </div>
  );
}

export function CalendarsSection() {
  const servers = useStore((s) => s.servers);
  const usable = servers.filter((s) => s.enabled && !s.gone && s.url && s.token);
  return (
    <section>
      <span className="micro">Calendars</span>
      {usable.length ? (
        usable.map((s) => <SpaceCalendars key={s.id} server={s} heading={usable.length > 1} />)
      ) : (
        <p className="form-hint">Calendars are linked to lists through the sync server: set one up under Sync first. A single file can be imported below, under Data.</p>
      )}
    </section>
  );
}
