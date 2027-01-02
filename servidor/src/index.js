// The eskyflix server: accounts, sync between devices, friends and everything they share.
// One Durable Object keeps it all in its own SQLite database, so it fits Cloudflare's free plan.
import { DurableObject } from "cloudflare:workers";
import { Room } from "./room.js";
import { ICON } from "./icon.js";
import { shelf, pass } from "./shelf.js";
import { subsFrom, unzip, readable, ofEpisode, likeness } from "./subs.js";
export { Room };

const VERSION = 1;
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "GET,POST,OPTIONS", "Access-Control-Max-Age": "86400" };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "no-store" } });

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    const { pathname } = new URL(request.url);
    const pt = /^\s*pt/i.test(request.headers.get("Accept-Language") ?? "");
    if (pathname === "/") return page("eskyflix", pt ? "O servidor est\u00e1 funcionando." : "The server is running.");
    const invite = pathname.match(/^\/i\/([A-Z0-9]{8})$/);
    if (invite) return pt ? page("Voc\u00ea foi convidado para o eskyflix", "Abra o eskyflix, escolha <b>Tenho um c\u00f3digo</b> e digite:", invite[1]) : page("You're invited to eskyflix", "Open eskyflix, choose <b>I have a code</b> and type it in:", invite[1]);
    if (pathname === "/icon.png") return new Response(Uint8Array.from(atob(ICON), (c) => c.charCodeAt(0)), { headers: { "Content-Type": "image/png", "Cache-Control": "public, max-age=604800", ...CORS } });
    const sub = pathname.match(/^\/s\/([0-9a-f]{40})\/(.+)$/);
    if (sub) return subsOf(hub(env), sub[1], decodeURIComponent(sub[2]));
    if (pathname === "/cover") return pass(new URL(request.url).searchParams.get("u") ?? "", CORS);
    const calendar = pathname.match(/^\/calendar\/([0-9a-f]{40})\.ics$/);
    if (calendar) return calendarOf(hub(env), calendar[1]);
    const room = pathname.match(/^\/v1\/room\/([0-9a-f]{24})$/);
    if (room) return enterRoom(request, env, room[1]);
    const file = pathname.match(/^\/app\/(?:(stable|beta)\/)?([A-Za-z0-9][\w.-]{0,80})$/);
    if (file) return appFile(hub(env), file[1], file[2]);
    if (!pathname.startsWith("/api/") && !pathname.startsWith("/v1/")) return json({ error: "Not found" }, 404);
    // Where a session is from, roughly, as Cloudflare sees it. Nobody can send their own.
    const inside = new Request(request);
    inside.headers.set("X-Esky-Country", String(request.cf?.country ?? "").slice(0, 2));
    return hub(env).fetch(inside);
  }
};
const hub = (env) => env.HUB.get(env.HUB.idFromName("main"));
const roomOf = (env, id, where) => env.ROOM.get(env.ROOM.idFromName(id), where ? { locationHint: where } : undefined);
const NEAR = { EU: "weur", NA: "enam", SA: "sam", AS: "apac", OC: "oc", AF: "afr" };
const roomId = async (code) => (await sha(`esky:${code}`)).slice(0, 24);
/** Only people with an account get to a room's door, and they have to know its code. */
async function enterRoom(request, env, id) {
  if (request.headers.get("Upgrade") !== "websocket") return json({ error: "Use a WebSocket" }, 426);
  const [, token, code = "", make = ""] = (request.headers.get("Sec-WebSocket-Protocol") ?? "").split(",").map((s) => s.trim());
  const me = await hub(env).passOf(token);
  if (!me) return json({ error: "Sign in again" }, 401);
  if (!/^[A-Z0-9]{10}$/.test(code) || await roomId(code) !== id) return json({ error: "That room code isn't right" }, 403);
  const inside = new Request(request);
  inside.headers.set("X-Esky-User", encodeURIComponent(JSON.stringify(me)));
  inside.headers.set("X-Esky-Code", code);
  inside.headers.set("X-Esky-Make", make === "make" ? "1" : "0");
  inside.headers.delete("Sec-WebSocket-Protocol");
  return roomOf(env, id, NEAR[request.cf?.continent]).fetch(inside);
}

// ---------- Updates ----------
// The owner's app signs them, and every app checks that signature again. This only hands them out.
const KINDS = { js: "text/javascript", css: "text/css", json: "application/json", png: "image/png", jpg: "image/jpeg", sig: "application/octet-stream" };
async function appFile(hubs, channel, name) {
  const data = await hubs.released(channel ?? null, name);
  if (!data) return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
  return new Response(data, { headers: { "Content-Type": KINDS[name.split(".").pop()] ?? "application/octet-stream", "Cache-Control": "no-store", ...CORS } });
}

// ---------- Subtitles, asked for the way the app asks every source ----------
const SUBS = { id: "flix.esky.subs", version: "1.0.0", name: "eskyflix", description: "Subtitles", resources: ["subtitles"], types: ["movie", "series"], idPrefixes: ["tt"], catalogs: [] };
async function subsOf(hubs, key, path) {
  const head = { ...CORS, "Content-Type": "application/json", "Cache-Control": "public, max-age=3600" };
  if (!await hubs.subsKey(key)) return json({ error: "Not found" }, 404);
  if (path === "manifest.json") return new Response(JSON.stringify(SUBS), { headers: head });
  const asked = path.match(/^subtitles\/(movie|series)\/(tt\d{5,10})(?::(\d{1,4}):(\d{1,5}))?(?:\/(.*))?\.json$/);
  if (asked) {
    const extra = new URLSearchParams(asked[5] ?? "");
    return new Response(JSON.stringify({ subtitles: await hubs.subsFor(asked[1], asked[2], asked[3], asked[4], extra.get("filename") ?? "", key) }), { headers: head });
  }
  const file = path.match(/^f\/([\w./-]{3,200})\.srt$/);
  const text = file && await hubs.subsText(file[1]);
  return text ? new Response(text, { headers: { ...CORS, "Content-Type": "application/x-subrip; charset=utf-8", "Cache-Control": "public, max-age=604800" } }) : json({ error: "Not found" }, 404);
}

// ---------- The calendar other apps subscribe to ----------
const ics = (v) => String(v ?? "").replace(/\\/g, "\\\\").replace(/[\r\n]+/g, " ").replace(/([,;])/g, "\\$1");
/** Lines over 75 bytes are folded, or strict calendars refuse the file. */
function fold(line) {
  const out = [];
  let now = "", size = 0;
  for (const c of line) { const n = new TextEncoder().encode(c).length; if (size + n > 73) { out.push(now); now = " "; size = 1; } now += c; size += n; }
  return [...out, now].join("\r\n");
}
async function calendarOf(hubs, key) {
  const shows = await hubs.showsOf(key);
  if (!shows) return new Response("Not found", { status: 404 });
  const groups = [];
  for (let i = 0; i < shows.length && groups.length < 10; i += 50) groups.push(shows.slice(i, i + 50));
  const found = (await Promise.all(groups.map(async (ids) => { try { const r = await fetch(`https://v3-cinemeta.strem.io/catalog/series/calendar-videos/calendarVideosIds=${ids.map(encodeURIComponent).join(",")}.json`, { signal: AbortSignal.timeout(12e3), cf: { cacheTtl: 3600 } }); return (await r.json()).metasDetailed ?? []; } catch { return null; } }))).flat();
  // A calendar that gets an error keeps what it has; one that gets an empty file forgets it.
  if (found.length && found.every((one) => one === null)) return new Response("Try again later", { status: 503, headers: { "Retry-After": "3600" } });
  const from = Date.now() - 30 * 864e5, to = Date.now() + 200 * 864e5, two = (n) => String(n).padStart(2, "0");
  const stamp = (ms) => new Date(ms).toISOString().replace(/[-:]|\.\d+/g, "");
  const events = found.filter(Boolean).flatMap((m) => (m.videos ?? []).map((v) => ({ m, v, at: Date.parse(v.released ?? v.firstAired) })).filter(({ at }) => at > from && at < to)).sort((a, b) => a.at - b.at).slice(0, 2000);
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//eskyflix//Calendar//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH", "X-WR-CALNAME:eskyflix", "X-APPLE-CALENDAR-COLOR:#FD285A", "REFRESH-INTERVAL;VALUE=DURATION:PT6H", "X-PUBLISHED-TTL:PT6H",
    ...events.flatMap(({ m, v, at }) => {
      const season = v.season, episode = v.episode ?? v.number, name = v.name ?? v.title ?? "";
      return ["BEGIN:VEVENT", `UID:${ics(v.id)}@eskyflix`, `DTSTAMP:${stamp(Date.now())}`, `DTSTART:${stamp(at)}`, `DTEND:${stamp(at + 36e5)}`, `SUMMARY:${ics(`${m.name}${season != null && episode != null ? ` S${two(season)}E${two(episode)}` : ""}`)}`, `DESCRIPTION:${ics(name)}`, "TRANSP:TRANSPARENT", "END:VEVENT"];
    }), "END:VCALENDAR"];
  return new Response(lines.map(fold).join("\r\n") + "\r\n", { headers: { "Content-Type": "text/calendar; charset=utf-8", "Content-Disposition": "inline; filename=eskyflix.ics", "Cache-Control": "private, max-age=3600" } });
}

function page(title, text, code = "") {
  return new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="robots" content="noindex"><title>${title}</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:radial-gradient(120% 90% at 50% 0,#2a1219,#121014 48%,#0b0b0f);color:#f5f5f7;font:17px/1.5 -apple-system,Inter,system-ui,sans-serif;text-align:center}main{padding:32px;max-width:420px}h1{font-size:30px;letter-spacing:-.03em;margin:0 0 10px}p{color:#ebebf5b0;margin:0}b{color:#fff}code{display:block;margin:26px 0 0;padding:18px;border-radius:18px;background:#ffffff14;font:600 30px/1 ui-monospace,Menlo,monospace;letter-spacing:.16em;user-select:all}</style>
<main><h1>${title}</h1><p>${text}</p>${code && `<code>${code}</code>`}</main>`, { headers: { "Content-Type": "text/html;charset=utf-8", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'", "Referrer-Policy": "no-referrer" } });
}

class Refused extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
const need = (ok, message, status) => { if (!ok) throw new Refused(message, status); };
const text = (value, max, name = "Text") => {
  const clean = typeof value === "string" ? value.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim() : "";
  need(clean, `${name} is missing`);
  need(clean.length <= max, `${name} is too long`);
  return clean;
};
const hex = (bytes) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
const random = (bytes = 16) => hex(crypto.getRandomValues(new Uint8Array(bytes)));
const sha = async (value) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const code = (n = 8) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => ALPHABET[b % ALPHABET.length]).join("");
const same = (a, b) => {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
};
const USERNAME = /^[a-z0-9][a-z0-9._-]{1,23}$/;
const KEY = /^[0-9a-f]{64}$/; // what the app makes out of a password; the password itself never leaves the device
const PHOTO = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;
const bytesOf = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer;
const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
const day = (ms) => new Date(ms).toISOString().slice(0, 10);

/** What a title needs to be drawn anywhere. */
function titleOf(t) {
  need(t && typeof t === "object", "Title is missing");
  const url = (v) => typeof v === "string" && /^https:\/\//.test(v) && v.length < 600 ? v : undefined;
  return { id: text(t.id, 80, "Title"), type: text(t.type, 20, "Type"), name: text(t.name, 200, "Name"), poster: url(t.poster), background: url(t.background), year: typeof t.year === "string" ? t.year.slice(0, 20) : undefined };
}

/** For a night at the movies: a show comes with the episode. */
const optionOf = (t) => ({ ...titleOf(t), video: typeof t.video === "string" && t.video.length < 120 ? t.video : undefined, label: typeof t.label === "string" ? t.label.slice(0, 120) : undefined });
/** What can be found, hidden in the app. */
const EGGS = ["caqui", "film", "infection", "night", "sleepy", "konami", "popcorn", "combo", "search", "khaki", "zidani", "sixseven", "fizz", "game", "critic", "marathon", "still", "polyglot", "house", "premiere", "eight", "record", "insomnia", "hundred", "platinum", "friday", "credits", "call", "contrary", "last", "world", "archaeo"];
const CLOSED = "eskyflix is under maintenance";

const OWN_PARTS = ["eskyflix.plugin.js", "glass-layout.plugin.js", "glass-engine.plugin.js"];

export class Hub extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    ctx.blockConcurrencyWhile(async () => this.migrate());
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }
  migrate() {
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, hash TEXT NOT NULL, salt TEXT NOT NULL, role TEXT NOT NULL, name TEXT NOT NULL, color TEXT, photo TEXT, pin TEXT, hidden INTEGER DEFAULT 0, created INTEGER NOT NULL, modified INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS docs(user TEXT, key TEXT, value TEXT, modified INTEGER, PRIMARY KEY(user,key)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user TEXT NOT NULL, device TEXT, created INTEGER, seen INTEGER) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS invites(code TEXT PRIMARY KEY, by TEXT, created INTEGER, expires INTEGER, used TEXT) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS library(user TEXT, id TEXT, mtime INTEGER, data TEXT, PRIMARY KEY(user,id)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY, room TEXT, user TEXT, ts INTEGER, kind TEXT, body TEXT);
      CREATE INDEX IF NOT EXISTS messages_room ON messages(room,id);
      CREATE TABLE IF NOT EXISTS reads(user TEXT, room TEXT, last INTEGER, PRIMARY KEY(user,room)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS lists(id TEXT PRIMARY KEY, name TEXT, owner TEXT, created INTEGER) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS list_people(list TEXT, user TEXT, PRIMARY KEY(list,user)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS list_titles(list TEXT, id TEXT, title TEXT, by TEXT, ts INTEGER, PRIMARY KEY(list,id)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS comments(id INTEGER PRIMARY KEY, title TEXT, user TEXT, ts INTEGER, text TEXT, spoiler INTEGER);
      CREATE INDEX IF NOT EXISTS comments_title ON comments(title,id);
      CREATE TABLE IF NOT EXISTS polls(id TEXT PRIMARY KEY, by TEXT, name TEXT, at INTEGER, options TEXT, closed INTEGER DEFAULT 0, created INTEGER) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS votes(poll TEXT, user TEXT, option TEXT, PRIMARY KEY(poll,user)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS going(poll TEXT, user TEXT, yes INTEGER, seat INTEGER, PRIMARY KEY(poll,user)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS eggs(user TEXT, id TEXT, ts INTEGER, PRIMARY KEY(user,id)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS stars(user TEXT, title TEXT, n INTEGER, ts INTEGER, PRIMARY KEY(user,title)) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS stars_title ON stars(title);
      CREATE TABLE IF NOT EXISTS scores(user TEXT PRIMARY KEY, n INTEGER, ts INTEGER) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS watched(user TEXT, day TEXT, id TEXT, seconds INTEGER, title TEXT, hours TEXT, PRIMARY KEY(user,day,id)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS notices(id INTEGER PRIMARY KEY, user TEXT, ts INTEGER, kind TEXT, data TEXT, read INTEGER DEFAULT 0);
      CREATE INDEX IF NOT EXISTS notices_user ON notices(user,id);
      CREATE TABLE IF NOT EXISTS reports(id INTEGER PRIMARY KEY, user TEXT, ts INTEGER, text TEXT, info TEXT, done INTEGER DEFAULT 0);
      CREATE TABLE IF NOT EXISTS friends(user TEXT, other TEXT, nick TEXT, muted INTEGER DEFAULT 0, off INTEGER DEFAULT 0, PRIMARY KEY(user,other)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS plugins(name TEXT PRIMARY KEY, title TEXT, version TEXT, hash TEXT, sig TEXT, code TEXT, ts INTEGER) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS addons(url TEXT PRIMARY KEY, data TEXT NOT NULL, everyone INTEGER, ts INTEGER) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS releases(build INTEGER PRIMARY KEY, version TEXT, app INTEGER, channel TEXT, manifest BLOB, sig BLOB, ts INTEGER, off INTEGER DEFAULT 0);
      CREATE TABLE IF NOT EXISTS release_files(build INTEGER, name TEXT, data BLOB, PRIMARY KEY(build,name)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS works(user TEXT, key TEXT, kind TEXT, state TEXT, n INTEGER, fav REAL, star INTEGER, note TEXT, cover TEXT, auto INTEGER DEFAULT 0, data TEXT, added INTEGER, ts INTEGER, PRIMARY KEY(user,key)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS words(key TEXT PRIMARY KEY, value TEXT, ts INTEGER) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS config(key TEXT PRIMARY KEY, value TEXT) WITHOUT ROWID;
    `);
    // An invite is kept for good once used: it says which account came from it.
    for (const column of ["usedAt INTEGER", "note TEXT", "account TEXT", "off INTEGER DEFAULT 0"]) this.grow("invites", column);
    this.grow("sessions", "country TEXT");
    this.grow("users", "calendar TEXT");
    this.grow("users", "frame TEXT");
    this.grow("polls", "code TEXT");
    // The owner's add-ons used to be handed to new accounts as one list. Now each one is on for everyone, or not.
    const handed = this.config("addons");
    if (handed) {
      for (const a of JSON.parse(handed)) if (!a.flags?.protected && !a.flags?.official) this.run("INSERT OR IGNORE INTO addons VALUES(?,?,1,?)", a.transportUrl, JSON.stringify(a), Date.now());
      this.run("DELETE FROM config WHERE key='addons'");
    }
    // What eskyflix is made of is never a plugin: an older copy of it would take the place of the app's own.
    this.run(`DELETE FROM plugins WHERE name IN (${OWN_PARTS.map((n) => `'${n}'`).join(",")})`);
    // Accounts used to start as everyone's friends. Those made after this moment, with nothing said between them yet, start over.
    if (!this.config("strangers")) {
      for (const u of this.all("SELECT id,created FROM users WHERE created>1798812000000")) for (const o of this.all("SELECT id FROM users WHERE created<?", u.created)) {
        if (this.one("SELECT 1 FROM friends WHERE user=? AND other=? OR user=? AND other=?", u.id, o.id, o.id, u.id) || this.one("SELECT 1 FROM messages WHERE room=?", this.dm(u.id, o.id))) continue;
        this.strangers(u.id, o.id);
      }
      this.run("INSERT OR REPLACE INTO config VALUES('strangers','1')");
    }
  }
  /** Adds a column to a table of an older version. */
  grow(table, column) { try { this.sql.exec(`ALTER TABLE ${table} ADD COLUMN ${column}`); } catch { /* it is there */ } }
  all(query, ...args) { return this.sql.exec(query, ...args).toArray(); }
  one(query, ...args) { return this.all(query, ...args)[0] ?? null; }
  run(query, ...args) { this.sql.exec(query, ...args); }
  /** While the owner keeps it closed, only the owner gets in. */
  closed() { return this.config("closed") === "1"; }
  config(key) { return this.one("SELECT value FROM config WHERE key=?", key)?.value ?? null; }

  async fetch(request) {
    const url = new URL(request.url);
    try {
      if (url.pathname === "/v1/live") return await this.live(request);
      if (url.pathname === "/v1/status") return json({ ok: true, version: VERSION, people: this.one("SELECT COUNT(*) n FROM users").n, online: this.online().size, closed: this.closed(), now: Date.now() });
      need(request.method === "POST", "Use POST", 405);
      const raw = await request.text();
      need(raw.length < (url.pathname === "/v1/adminRelease" ? 2.4e7 : 6e6), "That's too big", 413);
      let body;
      try { body = JSON.parse(raw || "{}"); } catch { need(false, "Not JSON"); }
      if (url.pathname.startsWith("/api/")) {
        const call = this.core[url.pathname.slice(5)];
        return json(call ? { result: await call.call(this, body, request) } : { result: null, error: { message: "Not available", code: 404 } });
      }
      const name = url.pathname.slice(4);
      const open = Object.hasOwn(this.open, name) ? this.open[name] : null;
      if (open) return json(await open.call(this, body, request) ?? { ok: true });
      const call = Object.hasOwn(this.calls, name) ? this.calls[name] : null;
      need(call, "Not found", 404);
      const me = await this.who(body.token);
      if (name.startsWith("admin")) need(me.role === "admin", "Only the owner can do that", 403);
      return json(await call.call(this, body, me) ?? { ok: true });
    } catch (error) {
      if (!(error instanceof Refused)) console.error(url.pathname, error);
      const message = error instanceof Refused ? error.message : "Something went wrong";
      // The app's core reads errors from a 200 answer.
      return url.pathname.startsWith("/api/") ? json({ error: { message, code: error.status === 401 ? 1 : 2 } }) : json({ error: message }, error.status ?? 500);
    }
  }

  // ---------- Asked by the worker itself ----------
  async passOf(token) { try { const u = await this.who(token); return { id: u.id, name: u.name, color: u.color }; } catch { return null; } }
  /** The shows behind a calendar's address, or null if nobody has it. */
  showsOf(key) {
    const u = this.one("SELECT id FROM users WHERE calendar=?", key);
    if (!u) return null;
    return this.all("SELECT data FROM library WHERE user=? ORDER BY mtime DESC", u.id).map((r) => JSON.parse(r.data)).filter((i) => i.type === "series" && /^tt\d+$/.test(i._id) && (!i.removed || i.temp)).map((i) => i._id).slice(0, 500);
  }

  // More subtitles than the add-ons have. The address is a secret of this server, and comes with everyone's add-ons.
  subsSecret() { let key = this.config("subsKey"); if (!key) this.run("INSERT OR REPLACE INTO config VALUES('subsKey',?)", key = random(20)); return key; }
  subsKey(key) { return key === this.subsSecret(); }
  subs() { return subsFrom(this.env, { subdl: this.config("subdl"), wyzie: this.config("wyzie") }); }
  async subsFor(type, imdb, season, episode, filename, key) {
    const s = season == null ? null : Number(season), e = episode == null ? null : Number(episode), which = `subs:${this.config("subdl") ? "d" : ""}${this.config("wyzie") ? "w" : ""}:${imdb}:${s ?? ""}:${e ?? ""}`;
    const list = await this.known(which, 2, async () => {
      let tvdb = null;
      if (s != null && this.config("tmdb")) try { tvdb = await this.tvdbOf(imdb); } catch { /* without it */ }
      return this.subs().find(type, imdb, s, e, tvdb);
    }) ?? [];
    const seen = new Map(), out = [];
    for (const one of list.map((x) => ({ ...x, like: likeness(x.name, filename) })).sort((a, b) => b.like - a.like)) {
      // A handful of each language: the best matches for this very file.
      if ((seen.get(one.lang) ?? 0) >= 8) continue;
      seen.set(one.lang, (seen.get(one.lang) ?? 0) + 1);
      let file = one.file;
      if (!file) { file = `link/${(await sha(one.link)).slice(0, 24)}`; this.keep(`sublink:${file}`, one.link); }
      out.push({ id: `${one.from}|${file}`, lang: one.lang, url: `https://${this.config("host") ?? "eskyflix-updates.business-danylom.workers.dev"}/s/${key}/f/${file}.srt` });
    }
    return out;
  }
  async tvdbOf(imdb) {
    const old = this.kept(`tvdb:${imdb}`, 120);
    if (old !== null) return old || null;
    const secret = this.config("tmdb"), ask = async (path) => { const u = new URL(`https://api.themoviedb.org/3/${path}`); if (secret.length < 60) u.searchParams.set("api_key", secret); return (await fetch(u, { headers: secret.length < 60 ? {} : { Authorization: `Bearer ${secret}` }, signal: AbortSignal.timeout(6e3) })).json(); };
    const number = (await ask(`find/${imdb}?external_source=imdb_id`)).tv_results?.[0]?.id;
    return this.keep(`tvdb:${imdb}`, String(number ? (await ask(`tv/${number}/external_ids`)).tvdb_id ?? "" : "")) || null;
  }
  async subsText(file) {
    const old = this.kept(`subtext:${file}`, 60);
    if (old !== null) return old;
    try {
      const zip = file.match(/^subdl\/([\w.-]+)(?:\/(\d+)x(\d+))?$/), link = zip ? `https://dl.subdl.com/subtitle/${zip[1]}.zip` : this.kept(`sublink:${file}`, 30);
      if (!link) return null;
      let data = await this.subs().text(link);
      if (data[0] === 0x50 && data[1] === 0x4b) data = (await unzip(data, ofEpisode(zip?.[2] == null ? null : Number(zip[2]), Number(zip?.[3])))).data;
      const text = readable(data).replace(/^\uFEFF/, "");
      if (!/-->|^\[Script Info\]|Dialogue:/m.test(text) || text.length > 1.5e6) return null;
      return this.keep(`subtext:${file}`, text);
    } catch (error) { console.warn("subtext", error.message); return null; }
  }

  /** A file of the newest version a channel has. Early testers get whatever is newest. */
  latest(channel) { return this.one(`SELECT * FROM releases WHERE off=0 ${channel === "beta" ? "" : "AND channel='stable'"} ORDER BY build DESC LIMIT 1`); }
  released(channel, name) {
    if (!channel) { const all = JSON.parse(this.config("installer") ?? "null"); return all && { "app.json": bytesOf(all.data), "app.sig": bytesOf(all.sig) }[name] || null; }
    const r = this.latest(channel);
    if (!r) return null;
    if (name === "manifest.json") return r.manifest;
    if (name === "manifest.sig") return r.sig;
    return this.one("SELECT data FROM release_files WHERE build=? AND name=?", r.build, name)?.data ?? null;
  }

  // ---------- Accounts ----------
  async who(token) {
    need(typeof token === "string" && token.length === 64, "Sign in again", 401);
    const hash = await sha(token);
    const row = this.one("SELECT s.token, s.seen, s.device, u.* FROM sessions s JOIN users u ON u.id=s.user WHERE s.token=?", hash);
    need(row, "Sign in again", 401);
    need(row.role === "admin" || !this.closed(), CLOSED, 503);
    if (Date.now() - row.seen > 36e5) this.run("UPDATE sessions SET seen=? WHERE token=?", Date.now(), hash);
    return row;
  }
  async session(user, device, request) {
    const token = random(32);
    this.run("INSERT INTO sessions(token,user,device,created,seen,country) VALUES(?,?,?,?,?,?)", await sha(token), user, String(device ?? "").slice(0, 60), Date.now(), Date.now(), request?.headers.get("X-Esky-Country") || null);
    return token;
  }
  /** Ends sessions, and the open lines that belong to them. */
  cut(user, keep = null, only = null) {
    for (const { token } of this.all("SELECT token FROM sessions WHERE user=?", user)) {
      const s = token.slice(0, 16);
      if (s === keep || only && s !== only) continue;
      this.run("DELETE FROM sessions WHERE token=?", token);
      for (const one of this.sockets()) if (one.user === user && one.s === s) try { one.ws.send(JSON.stringify({ t: "bye" })); one.ws.close(4001, "Signed out"); } catch { /* it is closing */ }
    }
  }
  tries = new Map();
  slow(key, max = 8) {
    const now = Date.now();
    const at = this.tries.get(key);
    const fresh = !at || now > at.until ? { n: 0, until: now + 3e5 } : at;
    need(fresh.n < max, "Too many tries. Wait a few minutes", 429);
    fresh.n += 1;
    this.tries.set(key, fresh);
    if (this.tries.size > 500) for (const [k, v] of this.tries) if (now > v.until) this.tries.delete(k);
    return () => this.tries.delete(key);
  }
  async check(username, key) {
    const name = String(username ?? "").trim().toLowerCase();
    const passed = this.slow(`in:${name}`);
    const user = this.one("SELECT * FROM users WHERE username=?", name);
    const hash = await sha(`${user?.salt ?? "-"}:${key}`);
    need(user && KEY.test(key ?? "") && same(hash, user.hash), "Wrong username or password", 403);
    passed();
    return user;
  }
  async create({ username, key, name, role = "friend" }) {
    const login = String(username ?? "").trim().toLowerCase();
    need(USERNAME.test(login), "Use 2 to 24 letters, numbers, dots or dashes for the username");
    need(KEY.test(key ?? ""), "Choose a password");
    need(!this.one("SELECT 1 FROM users WHERE username=?", login), "That username is taken");
    const id = random(8), salt = random(16), now = Date.now();
    this.run("INSERT INTO users(id,username,hash,salt,role,name,created,modified) VALUES(?,?,?,?,?,?,?,?)", id, login, await sha(`${salt}:${key}`), salt, role, text(name || username, 24, "Name"), now, now);
    for (const o of this.all("SELECT id FROM users WHERE id<>?", id)) this.strangers(id, o.id);
    return this.one("SELECT * FROM users WHERE id=?", id);
  }
  person(u) { return { id: u.id, username: u.username, name: u.name, color: u.color, photo: u.photo, role: u.role, frame: u.frame ?? "" }; }
  self(u) {
    const docs = Object.fromEntries(this.all("SELECT key,value,modified FROM docs WHERE user=? AND key NOT IN ('addons')", u.id).map((d) => [d.key, { value: JSON.parse(d.value), modified: d.modified }]));
    const standard = u.role === "admin" ? null : this.config("defaults");
    return { ...this.person(u), pin: u.pin ? JSON.parse(u.pin) : null, hidden: Boolean(u.hidden), docs, modified: u.modified, ...(standard ? { standard: JSON.parse(standard) } : {}) };
  }
  /** The shape the app's core expects of an account. */
  coreUser(u) {
    return { _id: u.id, email: u.username, fbId: null, appleId: null, avatar: null, lastModified: new Date(u.modified).toISOString(), dateRegistered: new Date(u.created).toISOString(), trakt: null, premium_expire: null, parent_id: null, gdpr_consent: { tos: true, privacy: true, marketing: false, from: null } };
  }
  /** An account's own add-ons, with those the owner turned on for everyone and without those turned off. The owner has just their own. */
  addonsOf(id) {
    const ownDoc = (user) => this.one("SELECT value,modified FROM docs WHERE user=? AND key='addons'", user), own = ownDoc(id);
    const user = this.one("SELECT role FROM users WHERE id=?", id);
    if (!user || user.role === "admin") return own;
    const set = this.all("SELECT * FROM addons WHERE everyone IS NOT NULL ORDER BY ts"), on = set.filter((r) => r.everyone).map((r) => JSON.parse(r.data));
    if (!own && !on.length) return null;
    const first = () => { const boss = this.one("SELECT id FROM users WHERE role='admin'"), list = boss && ownDoc(boss.id); return list ? JSON.parse(list.value).filter((a) => a.flags?.official) : []; };
    return { value: JSON.stringify([...this.ownOnly(own ? JSON.parse(own.value) : first()), ...on]), modified: Math.max(own?.modified ?? 0, ...set.map((r) => r.ts)) };
  }
  /** What is the owner's to give or take isn't kept in anybody's own list. */
  ownOnly(list) {
    const set = this.all("SELECT * FROM addons WHERE everyone IS NOT NULL"), urls = new Set(set.map((r) => r.url)), ids = new Set(set.filter((r) => r.everyone).map((r) => JSON.parse(r.data).manifest?.id));
    return list.filter((a) => !urls.has(a.transportUrl) && !ids.has(a.manifest?.id));
  }

  // ---------- What the app's core asks of an account ----------
  core = {
    async login({ email, password }) {
      const user = await this.check(email, password);
      return { authKey: await this.session(user.id, "eskyflix"), user: this.coreUser(user) };
    },
    async loginWithToken({ token }) {
      const user = await this.who(token);
      return { authKey: token, user: this.coreUser(user) };
    },
    async logout({ authKey }) {
      if (typeof authKey === "string") this.run("DELETE FROM sessions WHERE token=?", await sha(authKey));
      return { success: true };
    },
    async getUser({ authKey }) { return this.coreUser(await this.who(authKey)); },
    async saveUser({ authKey }) { await this.who(authKey); return { success: true }; },
    async addonCollectionGet({ authKey }) {
      const me = await this.who(authKey);
      const own = this.addonsOf(me.id);
      need(own, "No add-ons yet");
      return { addons: [...JSON.parse(own.value).filter((a) => a.manifest?.id !== SUBS.id), { transportUrl: `https://${this.config("host") ?? "eskyflix-updates.business-danylom.workers.dev"}/s/${this.subsSecret()}/manifest.json`, manifest: SUBS, flags: { official: true, protected: true } }], lastModified: new Date(own.modified).toISOString() };
    },
    async addonCollectionSet({ authKey, addons, addAddon, removeAddon }) {
      const me = await this.who(authKey);
      let list = JSON.parse(this.addonsOf(me.id)?.value ?? "[]");
      if (Array.isArray(addons)) list = addons;
      else if (addAddon) list = [...list.filter((a) => a.transportUrl !== addAddon.transportUrl), addAddon];
      else if (removeAddon) list = list.filter((a) => a.transportUrl !== (removeAddon.transportUrl ?? removeAddon));
      list = list.filter((a) => a?.manifest?.id !== SUBS.id);
      need(list.length <= 200, "Too many add-ons");
      this.put(me.id, "addons", me.role === "admin" ? list : this.ownOnly(list));
      this.tell([me.id], { t: "sync", what: "addons" }, authKey);
      return { success: true };
    },
    async datastoreMeta({ authKey, collection }) {
      const me = await this.who(authKey);
      return collection === "libraryItem" ? this.all("SELECT id,mtime FROM library WHERE user=?", me.id).map((r) => [r.id, r.mtime]) : [];
    },
    async datastoreGet({ authKey, collection, ids = [], all }) {
      const me = await this.who(authKey);
      if (collection !== "libraryItem") return [];
      if (all) return this.all("SELECT data FROM library WHERE user=?", me.id).map((r) => JSON.parse(r.data));
      return ids.slice(0, 5000).map((id) => this.one("SELECT data FROM library WHERE user=? AND id=?", me.id, String(id))).filter(Boolean).map((r) => JSON.parse(r.data));
    },
    async datastorePut({ authKey, collection, changes = [] }) {
      const me = await this.who(authKey);
      if (collection === "libraryItem") this.putLibrary(me.id, changes, authKey);
      return { success: true };
    },
    async events() { return null; },
    async getModal() { return null; },
    async getNotification() { return null; }
  };
  putLibrary(user, items, from) {
    need(Array.isArray(items) && items.length <= 20000, "Too many titles");
    let changed = 0;
    for (const item of items) {
      const mtime = Date.parse(item?._mtime), id = item?._id;
      if (typeof id !== "string" || !id || id.length > 200 || !Number.isFinite(mtime)) continue;
      const data = JSON.stringify(item);
      if (data.length > 20000) continue;
      const old = this.one("SELECT mtime FROM library WHERE user=? AND id=?", user, id);
      if (old && old.mtime >= mtime) continue;
      this.run("INSERT OR REPLACE INTO library VALUES(?,?,?,?)", user, id, mtime, data);
      changed += 1;
    }
    if (changed) this.tell([user], { t: "sync", what: "library" }, from);
    return changed;
  }
  put(user, key, value) {
    const data = JSON.stringify(value);
    need(data.length < 1.5e6, "That's too big");
    this.run("INSERT OR REPLACE INTO docs VALUES(?,?,?,?)", user, key, data, Date.now());
  }

  // ---------- Before signing in ----------
  open = {
    async hello() { return { version: VERSION, empty: !this.one("SELECT 1 FROM users"), discord: this.config("discord"), closed: this.closed() }; },
    async join({ invite, username, key, name, device }, request) {
      const first = !this.one("SELECT 1 FROM users");
      need(first || !this.closed(), CLOSED, 503);
      const from = request.headers.get("CF-Connecting-IP") ?? "-";
      let row = null;
      if (!first) {
        const passed = this.slow(`join:${from}`, 20);
        // Taken in one go, so that two people can never share a code. It is given back if the account can't be made.
        row = this.one("UPDATE invites SET used='-' WHERE code=? AND used IS NULL AND COALESCE(off,0)=0 AND expires>? RETURNING *", String(invite ?? "").trim().toUpperCase().replace(/[^A-Z0-9]/g, ""), Date.now());
        need(row, "That code isn't valid. Ask the owner for a new one", 403);
        passed();
      }
      let user;
      try { user = await this.create({ username, key, name, role: first ? "admin" : "friend" }); }
      catch (error) { if (row) this.run("UPDATE invites SET used=NULL WHERE code=?", row.code); throw error; }
      if (row) {
        this.run("UPDATE invites SET used=?, usedAt=?, account=? WHERE code=?", user.id, Date.now(), user.username, row.code);
        this.notify(row.by, "joined", { user: user.id });
      }
      this.tell(null, { t: "people" });
      return { token: await this.session(user.id, device, request), me: this.self(user) };
    },
    async signin({ username, key, device }, request) {
      const user = await this.check(username, key);
      need(user.role === "admin" || !this.closed(), CLOSED, 503);
      return { token: await this.session(user.id, device, request), me: this.self(user) };
    }
  };

  // ---------- Live ----------
  async live(request) {
    need(request.headers.get("Upgrade") === "websocket", "Use a WebSocket", 426);
    const [, token, device = ""] = (request.headers.get("Sec-WebSocket-Protocol") ?? "").split(",").map((s) => s.trim());
    const me = await this.who(token);
    this.run("UPDATE sessions SET seen=?, country=COALESCE(?,country) WHERE token=?", Date.now(), request.headers.get("X-Esky-Country") || null, me.token);
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1], [me.id]);
    pair[1].serializeAttachment({ user: me.id, s: me.token.slice(0, 16), device: decodeURIComponent(device).slice(0, 60), w: null, at: Date.now() });
    const everyone = this.sockets().filter((s) => s.ws !== pair[1]);
    pair[1].send(JSON.stringify({ t: "hello", you: me.id, online: [...this.online()], watching: everyone.filter((s) => s.w && (s.user === me.id || !this.isHidden(s.user) && !this.apart(me.id, s.user))).map(({ user, device: from, w, s }) => ({ user, device: from, w, s })) }));
    this.tell(null, { t: "online", user: me.id, on: true });
    return new Response(null, { status: 101, webSocket: pair[0], headers: { "Sec-WebSocket-Protocol": "esky" } });
  }
  sockets() { return this.ctx.getWebSockets().map((ws) => ({ ws, ...ws.deserializeAttachment() })); }
  online() { return new Set(this.sockets().map((s) => s.user)); }
  isHidden(user) { return Boolean(this.one("SELECT hidden FROM users WHERE id=?", user)?.hidden); }
  /** Sends to these people, or to everyone. `from` is the session that already knows. */
  tell(users, message, from = null) {
    const data = JSON.stringify(message);
    const go = (skip) => {
      for (const { ws, user, s } of this.sockets()) if ((!users || users.includes(user)) && s !== skip) try { ws.send(data); } catch { /* it is closing */ }
    };
    if (typeof from === "string" && from.length === 64) this.ctx.waitUntil(sha(from).then((h) => go(h.slice(0, 16))));
    else go(from);
  }
  async webSocketMessage(ws, raw) {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    const at = ws.deserializeAttachment();
    if (m.t === "watching") {
      let w = null;
      if (m.w) try {
        w = { ...titleOf(m.w), video: String(m.w.video ?? "").slice(0, 120), label: String(m.w.label ?? "").slice(0, 120), time: Number(m.w.time) || 0, duration: Number(m.w.duration) || 0, paused: Boolean(m.w.paused), room: String(m.w.room ?? "").slice(0, 80) || undefined, at: Date.now() };
      } catch { return; }
      if (w && Number(m.seconds) > 0) this.log(at.user, w, Math.min(90, Math.round(Number(m.seconds))), Array.isArray(m.genres) ? m.genres.slice(0, 5).map((g) => String(g).slice(0, 30)) : [], Number(m.hour));
      ws.serializeAttachment({ ...at, w });
      const note = { t: "watching", user: at.user, device: at.device, s: at.s, w };
      if (this.isHidden(at.user)) this.tell([at.user], note, at.s);
      else this.tell(this.circle(at.user), note, at.s);
    } else if (m.t === "ping") {
      // How long the last answer took, measured by the app itself.
      ws.serializeAttachment({ ...at, ms: Math.max(0, Math.min(60000, Math.round(Number(m.ms)) || 0)), v: String(m.v ?? "").slice(0, 12) });
    } else if (m.t === "typing" && typeof m.to === "string") {
      this.tell([m.to], { t: "typing", user: at.user });
    } else if (m.t === "pause" && typeof m.s === "string") {
      for (const one of this.sockets()) if (one.user === at.user && one.s === m.s) one.ws.send(JSON.stringify({ t: "pause" }));
    }
  }
  async webSocketClose(ws) {
    const at = ws.deserializeAttachment();
    const left = this.sockets().some((s) => s.user === at.user && s.ws !== ws);
    this.run("UPDATE sessions SET seen=? WHERE user=? AND substr(token,1,16)=?", Date.now(), at.user, at.s);
    if (at.w) this.tell(this.circle(at.user), { t: "watching", user: at.user, device: at.device, s: at.s, w: null });
    if (!left) this.tell(null, { t: "online", user: at.user, on: false });
  }
  webSocketError(ws) { return this.webSocketClose(ws); }
  room(party) { return roomOf(this.env, party.slice(6)); }
  log(user, w, seconds, genres, hour) {
    const today = day(Date.now());
    const old = this.one("SELECT seconds,hours FROM watched WHERE user=? AND day=? AND id=?", user, today, w.id);
    const hours = old ? JSON.parse(old.hours) : {};
    if (hour >= 0 && hour < 24) hours[hour] = (hours[hour] ?? 0) + seconds;
    this.run("INSERT OR REPLACE INTO watched VALUES(?,?,?,?,?,?)", user, today, w.id, (old?.seconds ?? 0) + seconds, JSON.stringify({ type: w.type, name: w.name, poster: w.poster, background: w.background, genres }), JSON.stringify(hours));
  }
  notify(user, kind, data) {
    this.run("INSERT INTO notices(user,ts,kind,data) VALUES(?,?,?,?)", user, Date.now(), kind, JSON.stringify(data));
    this.run("DELETE FROM notices WHERE user=? AND id NOT IN (SELECT id FROM notices WHERE user=? ORDER BY id DESC LIMIT 100)", user, user);
    this.tell([user], { t: "notice" });
  }
  people() { return this.all("SELECT * FROM users ORDER BY created").map((u) => this.person(u)); }
  /** off: 0 wants to be a friend, 1 ended it, 2 never asked. They are friends when both have 0, or no row from before. */
  strangers(a, b) { for (const [x, y] of [[a, b], [b, a]]) this.run("INSERT OR REPLACE INTO friends VALUES(?,?,NULL,0,2)", x, y); }
  apart(a, b) { return Boolean(this.one("SELECT 1 FROM friends WHERE off<>0 AND (user=? AND other=? OR user=? AND other=?)", a, b, b, a)); }
  winnerOf(titles, votes) { const count = {}; for (const v of votes) count[v.option] = (count[v.option] ?? 0) + 1; return titles.slice().sort((a, b) => (count[b.id] ?? 0) - (count[a.id] ?? 0))[0]; }
  circle(me) {
    const away = new Set(this.all("SELECT user,other FROM friends WHERE off<>0 AND (user=? OR other=?)", me, me).map((r) => r.user === me ? r.other : r.user));
    return this.all("SELECT id FROM users").map((u) => u.id).filter((id) => !away.has(id));
  }
  close(me, id) { const u = this.friend(id); need(!this.apart(me.id, u.id), "You're not friends", 403); return u; }
  bond(me, other, change) {
    const old = this.one("SELECT * FROM friends WHERE user=? AND other=?", me, other) ?? { nick: null, muted: 0, off: 0 };
    const now = { ...old, ...change };
    this.run("INSERT OR REPLACE INTO friends VALUES(?,?,?,?,?)", me, other, now.nick, now.muted, now.off);
  }
  friend(id) { const u = this.one("SELECT * FROM users WHERE id=?", String(id ?? "")); need(u, "That person isn't here any more", 404); return u; }
  dm(a, b) { return `dm:${[a, b].sort().join(":")}`; }
  mayRead(room, me) { return typeof room === "string" && (/^party:[0-9a-f]{24}$/.test(room) || room.startsWith("dm:") && room.slice(3).split(":").includes(me.id)); }
  message(r) { return { id: r.id, room: r.room, user: r.user, ts: r.ts, kind: r.kind, body: JSON.parse(r.body) }; }
  mine(list, me) { const row = this.one("SELECT l.* FROM lists l JOIN list_people p ON p.list=l.id WHERE l.id=? AND p.user=?", String(list ?? ""), me.id); need(row, "That list isn't here any more", 404); return row; }
  listPeople(list) { return this.all("SELECT user FROM list_people WHERE list=?", list).map((r) => r.user); }

  // ---------- Words in Portuguese ----------
  kept(key, days) { const r = this.one("SELECT value,ts FROM words WHERE key=?", key); return r && Date.now() - r.ts < days * 864e5 ? r.value : null; }
  keep(key, value) { this.run("INSERT OR REPLACE INTO words VALUES(?,?,?)", key, value, Date.now()); return value; }
  working = new Map();
  /** One question at a time for the same thing, however many people ask. */
  once(key, work) {
    if (!this.working.has(key)) this.working.set(key, work().finally(() => this.working.delete(key)));
    return this.working.get(key);
  }
  async tmdb(id, type, spot) {
    const key = `tmdb:${id}:${spot}`, old = this.kept(key, 30);
    if (old !== null) return old;
    const season = spot.split(":")[0];
    await this.once(`tmdb:${id}:${season}`, async () => {
      const secret = this.config("tmdb"), ask = async (path) => {
        const u = new URL(`https://api.themoviedb.org/3/${path}`);
        u.searchParams.set("language", "pt-BR");
        if (secret.length < 60) u.searchParams.set("api_key", secret);
        const r = await fetch(u, { headers: secret.length < 60 ? {} : { Authorization: `Bearer ${secret}` }, signal: AbortSignal.timeout(8e3) });
        if (!r.ok) throw new Error(`TMDB ${r.status}`);
        return r.json();
      };
      let number = this.kept(`tmdb:${id}`, 90);
      if (number === null || !spot) {
        const found = await ask(`find/${id}?external_source=imdb_id`), one = (type === "series" ? found.tv_results : found.movie_results)?.[0];
        number = this.keep(`tmdb:${id}`, String(one?.id ?? ""));
        this.keep(`tmdb:${id}:`, one?.overview ?? "");
      }
      if (!spot) return;
      const list = number ? (await ask(`tv/${number}/season/${season}`)).episodes ?? [] : [];
      for (const e of list) { this.keep(`tmdb:${id}:${season}:${e.episode_number}:name`, /^epis[oó]dio \d+$/i.test(e.name ?? "") ? "" : e.name ?? ""); this.keep(`tmdb:${id}:${season}:${e.episode_number}:text`, e.overview ?? ""); }
      if (this.kept(key, 30) === null) this.keep(key, "");
    });
    return this.kept(key, 30);
  }
  /** An upright picture of a title without any words on it. */
  async upright(id, type) {
    const key = `art:${id}`, old = this.kept(key, 45);
    if (old !== null) return old;
    return this.once(key, async () => {
      const secret = this.config("tmdb"), ask = async (path) => {
        const u = new URL(`https://api.themoviedb.org/3/${path}`);
        if (secret.length < 60) u.searchParams.set("api_key", secret);
        const r = await fetch(u, { headers: secret.length < 60 ? {} : { Authorization: `Bearer ${secret}` }, signal: AbortSignal.timeout(8e3) });
        if (r.status === 404) return {};
        if (!r.ok) throw new Error(`TMDB ${r.status}`);
        return r.json();
      };
      let number = this.kept(`tmdb:${id}`, 90);
      if (number === null) { const found = await ask(`find/${id}?external_source=imdb_id`); number = this.keep(`tmdb:${id}`, String((type === "series" ? found.tv_results : found.movie_results)?.[0]?.id ?? "")); }
      const all = number ? (await ask(`${type === "series" ? "tv" : "movie"}/${number}/images?include_image_language=null`)).posters ?? [] : [];
      const best = all.filter((p) => !p.iso_639_1 && p.width >= 500 && Math.abs(p.aspect_ratio - .667) < .03).sort((a, b) => b.vote_average * Math.log2(2 + b.vote_count) - a.vote_average * Math.log2(2 + a.vote_count))[0];
      return this.keep(key, /^\/[\w.-]+$/.test(best?.file_path ?? "") ? best.file_path : "");
    });
  }
  async translated(en) {
    const key = `pt:${(await sha(en)).slice(0, 32)}`, old = this.kept(key, 3650);
    if (old !== null) return old || null;
    if (!this.env.AI || Date.now() < (this.tired ?? 0)) return null;
    return this.once(key, async () => {
      const ways = [
        async () => {
          const r = await this.env.AI.run("@cf/mistralai/mistral-small-3.1-24b-instruct", { temperature: 0.2, max_tokens: 900, messages: [{ role: "system", content: "You translate film and series descriptions from English to natural Brazilian Portuguese. Keep the names of people, characters and places. Answer with the translation alone: no quotes, no notes, no English." }, { role: "user", content: en }] });
          return String(r?.response ?? r?.choices?.[0]?.message?.content ?? "").trim();
        },
        async () => String((await this.env.AI.run("@cf/meta/m2m100-1.2b", { text: en, source_lang: "english", target_lang: "portuguese" }))?.translated_text ?? "").trim()
      ];
      for (const way of ways) try {
        const pt = await way();
        // Something three times as long isn't a translation.
        if (pt && pt.length < en.length * 3 + 40) return this.keep(key, pt);
      } catch (error) {
        console.warn("translate", error.message);
        // The day's free share is used up: the originals stay until later.
        if (/4006|neurons|limit|quota/i.test(error.message)) { this.tired = Date.now() + 18e5; return null; }
      }
      return null;
    });
  }

  // ---------- Profiles ----------
  shelf() { return shelf(this.env, { tmdb: this.config("tmdb"), sgdb: this.config("sgdb"), fanart: this.config("fanart") }); }
  /** An answer from outside is kept, so that the next one who asks has it at once. */
  async known(key, days, work) {
    const old = this.kept(key, days);
    if (old !== null) return JSON.parse(old);
    return this.once(key, async () => {
      const got = await work();
      if (got && (!Array.isArray(got) || got.length)) this.keep(key, JSON.stringify(got));
      return got;
    });
  }
  work(r) { return { key: r.key, kind: r.kind, state: r.state, n: r.n, fav: r.fav, star: r.star, note: r.note, cover: r.cover, auto: Boolean(r.auto), added: r.added, ts: r.ts, ...JSON.parse(r.data) }; }

  // ---------- Signed in ----------
  calls = {
    me(_, me) { return this.self(me); },
    save({ name, color, photo, pin, hidden, docs, frame }, me) {
      if (frame !== undefined) this.run("UPDATE users SET frame=? WHERE id=?", typeof frame === "string" && /^[\w-]{1,20}$/.test(frame) ? frame : null, me.id);
      if (name !== undefined) this.run("UPDATE users SET name=? WHERE id=?", text(name, 24, "Name"), me.id);
      if (color !== undefined) this.run("UPDATE users SET color=? WHERE id=?", /^#[0-9a-f]{6}$/i.test(color) ? color : null, me.id);
      if (photo !== undefined) {
        need(photo === null || typeof photo === "string" && photo.length < 400000 && PHOTO.test(photo), "That photo can't be used");
        this.run("UPDATE users SET photo=? WHERE id=?", photo, me.id);
      }
      if (pin !== undefined) {
        need(pin === null || /^[0-9a-f]{32}$/.test(pin?.salt) && KEY.test(pin?.hash), "That PIN can't be used");
        this.run("UPDATE users SET pin=? WHERE id=?", pin && JSON.stringify({ salt: pin.salt, hash: pin.hash }), me.id);
      }
      if (hidden !== undefined) this.run("UPDATE users SET hidden=? WHERE id=?", hidden ? 1 : 0, me.id);
      for (const [key, value] of Object.entries(docs ?? {})) if (["layout", "settings", "play", "subtitles", "defaults"].includes(key)) this.put(me.id, key, value);
      this.run("UPDATE users SET modified=? WHERE id=?", Date.now(), me.id);
      this.tell([me.id], { t: "sync", what: "me" }, me.token.slice(0, 16));
      if (name !== undefined || photo !== undefined || color !== undefined || frame !== undefined) this.tell(null, { t: "people" });
      return this.self(this.friend(me.id));
    },
    async password({ key, next }, me) {
      await this.check(me.username, key);
      need(KEY.test(next ?? ""), "Choose a password");
      const salt = random(16);
      this.run("UPDATE users SET hash=?, salt=? WHERE id=?", await sha(`${salt}:${next}`), salt, me.id);
      this.cut(me.id, me.token.slice(0, 16));
    },
    devices(_, me) { return { devices: this.all("SELECT token,device,created,seen FROM sessions WHERE user=? ORDER BY seen DESC LIMIT 50", me.id).map((s) => ({ id: s.token.slice(0, 16), device: s.device, created: s.created, seen: s.seen, here: s.token === me.token })) }; },
    signout({ id }, me) { this.cut(me.id, null, id ? String(id) : me.token.slice(0, 16)); },
    people(_, me) {
      const mine = new Map(this.all("SELECT * FROM friends WHERE user=?", me.id).map((f) => [f.other, f])), near = new Set(this.circle(me.id));
      // Who never had anything to do with them isn't listed. An account is found by typing its username.
      const asked = new Set(this.all("SELECT user FROM friends WHERE other=? AND off=0", me.id).map((f) => f.user));
      const met = (p) => near.has(p.id) || me.role === "admin" || mine.has(p.id) && mine.get(p.id).off !== 2 || asked.has(p.id) || Boolean(this.one("SELECT 1 FROM messages WHERE room=?", this.dm(me.id, p.id)));
      return { people: this.people().filter(met).map((p) => ({ ...p, nick: mine.get(p.id)?.nick ?? null, muted: Boolean(mine.get(p.id)?.muted), friend: near.has(p.id), removed: mine.get(p.id)?.off === 1, asked: asked.has(p.id) && !near.has(p.id) })), unread: this.all("SELECT m.room, COUNT(*) n FROM messages m LEFT JOIN reads r ON r.room=m.room AND r.user=? WHERE m.room LIKE 'dm:%' AND instr(m.room,?)>0 AND m.user<>? AND m.id>COALESCE(r.last,0) GROUP BY m.room", me.id, me.id, me.id), last: this.all("SELECT * FROM messages WHERE id IN (SELECT MAX(id) FROM messages WHERE room LIKE 'dm:%' AND instr(room,?)>0 GROUP BY room)", me.id).map((r) => this.message(r)) };
    },
    friendSet({ user, nick, muted }, me) {
      const u = this.friend(user);
      this.bond(me.id, u.id, { ...nick !== undefined ? { nick: nick ? text(nick, 24, "Nickname") : null } : {}, ...muted !== undefined ? { muted: muted ? 1 : 0 } : {} });
      this.tell([me.id], { t: "people" });
    },
    friendRemove({ user }, me) {
      const u = this.friend(user);
      need(u.id !== me.id, "That's you");
      this.bond(me.id, u.id, { off: 1 });
      // Each leaves the lists the other one made.
      for (const l of this.all("SELECT id,owner FROM lists WHERE owner IN (?,?)", me.id, u.id)) this.run("DELETE FROM list_people WHERE list=? AND user=?", l.id, l.owner === me.id ? u.id : me.id);
      this.tell([me.id, u.id], { t: "people" });
      this.tell([me.id, u.id], { t: "lists" });
    },
    friendAdd({ username }, me) {
      this.slow(`friend:${me.id}`, 60);
      const u = this.one("SELECT * FROM users WHERE username=?", String(username ?? "").trim().toLowerCase().replace(/^@/, ""));
      need(u, "Nobody here has that username", 404);
      need(u.id !== me.id, "That's you");
      const was = this.apart(me.id, u.id);
      this.bond(me.id, u.id, { off: 0 });
      const waiting = this.apart(me.id, u.id);
      if (waiting) this.notify(u.id, "friend", { user: me.id, username: me.username });
      this.tell([me.id, u.id], { t: "people" });
      return { name: u.name, waiting, already: !was };
    },
    upload({ library, addons, ifEmpty }, me) { if (Array.isArray(addons) && addons.length && !(ifEmpty && this.addonsOf(me.id))) this.put(me.id, "addons", addons.slice(0, 200)); return { saved: this.putLibrary(me.id, library ?? [], me.token.slice(0, 16)) }; },

    // Messages
    async messages({ room, before }, me) {
      need(this.mayRead(room, me), "You can't read that", 403);
      if (room.startsWith("party:")) need(await this.room(room).may(me.id, "read"), "You're not in that room", 403);
      return { messages: this.all("SELECT * FROM messages WHERE room=? AND id<? ORDER BY id DESC LIMIT 60", room, Number(before) || Number.MAX_SAFE_INTEGER).reverse().map((r) => this.message(r)) };
    },
    async send({ to, room, kind, body }, me) {
      const where = to ? this.dm(me.id, this.close(me, to).id) : room;
      need(this.mayRead(where, me), "You can't write there", 403);
      need(to || where.startsWith("party:"), "You can't write there", 403);
      this.slow(`send:${me.id}`, 400);
      if (!to) need(await this.room(where).may(me.id, "chat"), "The host turned off messages for you", 403);
      const shapes = {
        text: () => ({ text: text(body?.text, 2000, "Message") }),
        gif: () => { const ok = (u) => typeof u === "string" && /^https:\/\/([\w-]+\.)*(giphy\.com|klipy\.com|klipy\.co)\//.test(u) && u.length < 1000; need(ok(body?.url), "That GIF can't be sent"); return { url: body.url, w: Number(body.w) || 200, h: Number(body.h) || 150, from: body.from === "klipy" ? "klipy" : "giphy" }; },
        title: () => ({ title: titleOf(body?.title), text: typeof body?.text === "string" ? body.text.slice(0, 500) : "" }),
        scene: () => { const at = (v) => Math.max(0, Math.min(2e5, Math.round(Number(v)) || 0)), from = at(body?.from); return { title: titleOf(body?.title), video: text(body?.video, 120, "Scene"), label: typeof body?.label === "string" ? body.label.slice(0, 120) : "", from, to: Math.min(from + 600, Math.max(from + 3, at(body?.to))), text: typeof body?.text === "string" ? body.text.slice(0, 500) : "", still: /^data:image\/jpeg;base64,[A-Za-z0-9+/=]{100,60000}$/.test(body?.still ?? "") ? body.still : undefined }; },
        ask: () => ({ title: body?.title ? titleOf(body.title) : null, invite: typeof body?.invite === "string" ? body.invite.slice(0, 600) : "", want: body?.want === "join" ? "join" : "together" })
      };
      need(Object.hasOwn(shapes, kind), "That can't be sent");
      const data = JSON.stringify(shapes[kind]());
      const id = this.one("INSERT INTO messages(room,user,ts,kind,body) VALUES(?,?,?,?,?) RETURNING id", where, me.id, Date.now(), kind, data).id;
      const sent = this.message(this.one("SELECT * FROM messages WHERE id=?", id));
      this.run("INSERT OR REPLACE INTO reads VALUES(?,?,?)", me.id, where, id);
      // A call to watch together rings the bell as well.
      if (to && kind === "ask") {
        this.run("DELETE FROM notices WHERE user=? AND kind IN ('room','join') AND json_extract(data,'$.user')=?", to, me.id);
        if (sent.body.want === "join" || sent.body.invite) this.notify(to, sent.body.want === "join" ? "join" : "room", { user: me.id, title: sent.body.title, invite: sent.body.invite, message: sent.id });
      }
      if (to) this.tell([me.id, to], { t: "message", message: sent });
      else this.ctx.waitUntil(this.room(where).relay({ t: "message", message: sent }));
      if (where.startsWith("party:")) this.run("DELETE FROM messages WHERE room LIKE 'party:%' AND ts<?", Date.now() - 2 * 864e5);
      return sent;
    },
    unsend({ id }, me) {
      const row = this.one("SELECT * FROM messages WHERE id=? AND user=?", Number(id), me.id);
      need(row, "That message isn't here any more", 404);
      this.run("DELETE FROM messages WHERE id=?", row.id);
      const gone = { t: "unsent", id: row.id, room: row.room };
      if (row.room.startsWith("dm:")) this.tell(row.room.slice(3).split(":"), gone);
      else this.ctx.waitUntil(this.room(row.room).relay(gone));
    },
    read({ room, last }, me) { need(this.mayRead(room, me), "You can't read that", 403); this.run("INSERT OR REPLACE INTO reads VALUES(?,?,?)", me.id, room, Number(last) || 0); },
    async gifs({ q }, me) {
      this.slow(`gif:${me.id}`, 300);
      const giphy = this.config("giphy"), klipy = this.config("klipy");
      need(giphy || klipy, "GIFs aren't set up yet", 404);
      const query = String(q ?? "").trim().slice(0, 50);
      const get = async (url, read) => { try { const r = await fetch(url); return r.ok ? read(await r.json()) : []; } catch { return []; } };
      const lists = await Promise.all([
        giphy ? get(`https://api.giphy.com/v1/gifs/${query ? "search" : "trending"}?api_key=${encodeURIComponent(giphy)}&limit=24&rating=pg-13&q=${encodeURIComponent(query)}`, (b) => (b.data ?? []).map((g) => ({ from: "giphy", small: g.images?.fixed_width?.url, url: g.images?.downsized_medium?.url || g.images?.original?.url, w: Number(g.images?.fixed_width?.width), h: Number(g.images?.fixed_width?.height), text: g.title }))) : [],
        klipy ? get(`https://api.klipy.com/api/v1/${encodeURIComponent(klipy)}/gifs/${query ? "search" : "trending"}?per_page=24&page=1&customer_id=${me.id}&q=${encodeURIComponent(query)}`, (b) => (b.data?.data ?? []).map((g) => { const f = g.file ?? {}; const s = (f.sm ?? f.xs ?? f.md)?.gif ?? {}, m = (f.md ?? f.hd ?? f.sm)?.gif ?? {}; return { from: "klipy", small: s.url, url: m.url, w: s.width, h: s.height, text: g.title }; })) : []
      ]);
      const mixed = [];
      for (let i = 0; i < 24; i += 1) for (const list of lists) if (list[i]?.url && list[i].small) mixed.push(list[i]);
      return { gifs: mixed, from: [giphy && "GIPHY", klipy && "KLIPY"].filter(Boolean) };
    },

    // Comments
    comments({ title }, me) { const near = new Set(this.circle(me.id)); return { comments: this.all("SELECT * FROM comments WHERE title=? ORDER BY id DESC LIMIT 200", String(title ?? "")).filter((c) => near.has(c.user)) }; },
    comment({ title, text: words, spoiler }, me) {
      this.slow(`comment:${me.id}`, 60);
      const t = titleOf(title);
      const row = this.one("INSERT INTO comments(title,user,ts,text,spoiler) VALUES(?,?,?,?,?) RETURNING *", t.id, me.id, Date.now(), text(words, 1000, "Comment"), spoiler ? 1 : 0);
      for (const { user } of this.all("SELECT DISTINCT user FROM comments WHERE title=? AND user<>?", t.id, me.id)) if (!this.apart(user, me.id)) this.notify(user, "comment", { user: me.id, title: t });
      this.tell(null, { t: "comment", title: t.id });
      return row;
    },
    uncomment({ id }, me) { const row = this.one("SELECT * FROM comments WHERE id=?", Number(id)); need(row && (row.user === me.id || me.role === "admin"), "You can't delete that", 403); this.run("DELETE FROM comments WHERE id=?", row.id); this.tell(null, { t: "comment", title: row.title }); },

    // Shared lists
    lists(_, me) {
      return { lists: this.all("SELECT l.* FROM lists l JOIN list_people p ON p.list=l.id WHERE p.user=? ORDER BY l.created", me.id).map((l) => ({ ...l, people: this.listPeople(l.id), titles: this.all("SELECT * FROM list_titles WHERE list=? ORDER BY ts DESC", l.id).map((t) => ({ ...JSON.parse(t.title), by: t.by, ts: t.ts })) })) };
    },
    listNew({ name }, me) { need(this.all("SELECT 1 FROM lists WHERE owner=?", me.id).length < 50, "That's a lot of lists. Delete one first"); const id = random(8); this.run("INSERT INTO lists VALUES(?,?,?,?)", id, text(name, 60, "Name"), me.id, Date.now()); this.run("INSERT INTO list_people VALUES(?,?)", id, me.id); this.tell([me.id], { t: "lists" }); return { id }; },
    listName({ id, name }, me) { const l = this.mine(id, me); this.run("UPDATE lists SET name=? WHERE id=?", text(name, 60, "Name"), l.id); this.tell(this.listPeople(l.id), { t: "lists" }); },
    listInvite({ id, user }, me) { const l = this.mine(id, me), who = this.close(me, user); this.run("INSERT OR IGNORE INTO list_people VALUES(?,?)", l.id, who.id); this.notify(who.id, "list", { user: me.id, list: l.id, name: l.name }); this.tell(this.listPeople(l.id), { t: "lists" }); },
    listLeave({ id, user }, me) {
      const l = this.mine(id, me), who = user ?? me.id;
      need(who === me.id || l.owner === me.id, "Only who made the list can do that", 403);
      const people = this.listPeople(l.id);
      if (who === l.owner) for (const table of ["list_people", "list_titles"]) this.run(`DELETE FROM ${table} WHERE list=?`, l.id);
      if (who === l.owner) this.run("DELETE FROM lists WHERE id=?", l.id);
      else this.run("DELETE FROM list_people WHERE list=? AND user=?", l.id, who);
      this.tell(people, { t: "lists" });
    },
    listAdd({ id, title }, me) { const l = this.mine(id, me), t = titleOf(title); need(this.one("SELECT COUNT(*) n FROM list_titles WHERE list=?", l.id).n < 500, "This list is full"); this.run("INSERT OR IGNORE INTO list_titles VALUES(?,?,?,?,?)", l.id, t.id, JSON.stringify(t), me.id, Date.now()); this.tell(this.listPeople(l.id), { t: "lists" }); },
    listRemove({ id, title }, me) { const l = this.mine(id, me); this.run("DELETE FROM list_titles WHERE list=? AND id=?", l.id, String(title)); this.tell(this.listPeople(l.id), { t: "lists" }); },

    // What is hidden in the app, and who found how much of it
    egg({ id }, me) { need(EGGS.includes(id), "There is no such thing", 404); this.run("INSERT OR IGNORE INTO eggs VALUES(?,?,?)", me.id, id, Date.now()); this.tell(this.circle(me.id), { t: "eggs" }); return { found: this.one("SELECT COUNT(*) n FROM eggs WHERE user=?", me.id).n, of: EGGS.length }; },
    eggs(_, me) { const near = this.circle(me.id).filter((u) => u !== me.id); return { of: EGGS.length, seconds: this.one("SELECT SUM(seconds) n FROM watched WHERE user=?", me.id).n ?? 0, given: this.one("SELECT COUNT(*) n FROM stars WHERE user=?", me.id).n, mine: this.all("SELECT id,ts FROM eggs WHERE user=? ORDER BY ts", me.id), friends: near.map((u) => { const ids = this.all("SELECT id FROM eggs WHERE user=?", u).map((e) => e.id); return { user: u, n: ids.length, platinum: ids.includes("platinum") }; }) }; },
    score({ n }, me) { const now = Math.round(Number(n)); need(now > 0 && now < 1e6, "That can't be"); this.slow(`score:${me.id}`, 200); this.run("INSERT INTO scores VALUES(?,?,?) ON CONFLICT(user) DO UPDATE SET n=excluded.n, ts=excluded.ts WHERE excluded.n>scores.n", me.id, now, Date.now()); return this.calls.scores.call(this, {}, me); },
    scores(_, me) { const near = new Set(this.circle(me.id)); near.add(me.id); return { scores: this.all("SELECT user,n FROM scores ORDER BY n DESC LIMIT 200").filter((one) => near.has(one.user)).slice(0, 10) }; },

    // Stars for a title, from one to ten halves. Friends see what they come to together.
    rate({ title, n }, me) {
      const id = text(title, 80, "Title"), now = Math.round(Number(n) || 0);
      need(now >= 0 && now <= 10, "From half a star to five");
      this.slow(`rate:${me.id}`, 200);
      if (now) this.run("INSERT OR REPLACE INTO stars VALUES(?,?,?,?)", me.id, id, now, Date.now()); else this.run("DELETE FROM stars WHERE user=? AND title=?", me.id, id);
      this.tell(this.circle(me.id), { t: "stars", title: id });
      return { given: this.one("SELECT COUNT(*) n FROM stars WHERE user=?", me.id).n };
    },
    rates({ titles }, me) {
      const near = new Set(this.circle(me.id)), out = {};
      near.add(me.id);
      for (const id of (Array.isArray(titles) ? titles : []).slice(0, 60).map(String)) { const all = this.all("SELECT user,n FROM stars WHERE title=? ORDER BY ts DESC", id.slice(0, 80)).filter((one) => near.has(one.user)); if (all.length) out[id] = all; }
      return { rates: out };
    },

    // Movie night
    polls(_, me) {
      const near = new Set(this.circle(me.id)), all = this.all("SELECT * FROM polls WHERE created>? ORDER BY created DESC LIMIT 100", Date.now() - 60 * 864e5).filter((p) => near.has(p.by)).slice(0, 20);
      // The vote ends by itself when the doors open.
      for (const p of all) if (!p.closed && p.at && p.at - 6e5 < Date.now()) { this.run("UPDATE polls SET closed=1 WHERE id=?", p.id); p.closed = 1; }
      return { now: Date.now(), polls: all.map((p) => { const options = JSON.parse(p.options), votes = this.all("SELECT user,option FROM votes WHERE poll=?", p.id); return { ...p, options, votes, winner: p.closed ? this.winnerOf(options, votes).id : null, going: this.all("SELECT user,yes,seat FROM going WHERE poll=?", p.id) }; }) };
    },
    pollNew({ name, at, options }, me) {
      need(Array.isArray(options) && options.length > 0 && options.length <= 10, "Pick 1 to 10 titles");
      const when = Number(at) || null, letters = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
      need(options.length > 1 || when, "Choose when it starts");
      const id = random(8), titles = options.map(optionOf), code = [...crypto.getRandomValues(new Uint8Array(10))].map((b) => letters[b % letters.length]).join("");
      this.run("INSERT INTO polls(id,by,name,at,options,created,closed,code) VALUES(?,?,?,?,?,?,?,?)", id, me.id, text(name || "Movie night", 60, "Name"), when, JSON.stringify(titles), Date.now(), titles.length === 1 ? 1 : 0, code);
      if (when) this.run("INSERT INTO going VALUES(?,?,1,1)", id, me.id);
      for (const other of this.circle(me.id)) if (other !== me.id) this.notify(other, titles.length === 1 ? "session" : "poll", { user: me.id, poll: id, name: name || "Movie night", ...(titles.length === 1 ? { title: titles[0], at: when } : {}) });
      this.tell(null, { t: "polls" });
      return { id };
    },
    /** Whether somebody comes. Whoever said so first sits further in front. */
    going({ poll, yes }, me) {
      const p = this.one("SELECT * FROM polls WHERE id=?", String(poll));
      need(p && p.at && new Set(this.circle(me.id)).has(p.by), "That night isn't on any more", 404);
      const old = this.one("SELECT seat FROM going WHERE poll=? AND user=?", p.id, me.id), seat = old?.seat ?? (this.one("SELECT MAX(seat) n FROM going WHERE poll=?", p.id).n ?? 0) + 1;
      this.run("INSERT OR REPLACE INTO going VALUES(?,?,?,?)", p.id, me.id, yes ? 1 : 0, seat);
      this.tell(this.circle(p.by), { t: "polls" });
      return { seat };
    },
    vote({ poll, option }, me) {
      const p = this.one("SELECT * FROM polls WHERE id=?", String(poll));
      need(p && !p.closed, "That vote is over");
      need(JSON.parse(p.options).some((t) => t.id === option), "That's not one of the options");
      this.run("INSERT OR REPLACE INTO votes VALUES(?,?,?)", p.id, me.id, option);
      this.tell(null, { t: "polls" });
    },
    pollEnd({ poll, remove }, me) {
      const p = this.one("SELECT * FROM polls WHERE id=?", String(poll));
      need(p && (p.by === me.id || me.role === "admin"), "Only who started the vote can do that", 403);
      if (remove) { this.run("DELETE FROM votes WHERE poll=?", p.id); this.run("DELETE FROM going WHERE poll=?", p.id); this.run("DELETE FROM polls WHERE id=?", p.id); }
      else {
        this.run("UPDATE polls SET closed=1 WHERE id=?", p.id);
        const winner = this.winnerOf(JSON.parse(p.options), this.all("SELECT option FROM votes WHERE poll=?", p.id));
        for (const one of this.circle(p.by)) if (one !== me.id) this.notify(one, "winner", { poll: p.id, name: p.name, title: winner });
      }
      this.tell(null, { t: "polls" });
    },

    // Wrapped
    wrapped({ year }, me) {
      const y = /^\d{4}$/.test(String(year)) ? String(year) : String(new Date().getUTCFullYear());
      const rows = this.all("SELECT day,id,seconds,title,hours FROM watched WHERE user=? AND day LIKE ? ORDER BY day", me.id, `${y}-%`).map((r) => ({ day: r.day, id: r.id, seconds: r.seconds, title: JSON.parse(r.title), hours: JSON.parse(r.hours) }));
      const others = this.all("SELECT user, SUM(seconds) seconds FROM watched WHERE day LIKE ? GROUP BY user", `${y}-%`);
      const twins = this.all("SELECT b.user, COUNT(DISTINCT b.id) n FROM watched a JOIN watched b ON a.id=b.id AND b.user<>a.user WHERE a.user=? AND a.day LIKE ? AND b.day LIKE ? GROUP BY b.user ORDER BY n DESC", me.id, `${y}-%`, `${y}-%`);
      const near = new Set(this.circle(me.id));
      return { year: y, rows, others: others.filter((o) => near.has(o.user) && !this.isHidden(o.user) || o.user === me.id), twins: twins.filter((o) => near.has(o.user) && !this.isHidden(o.user)) };
    },

    /** Takes a title out of what was watched, and hands it back for whoever changes their mind. */
    forget({ title }, me) {
      const id = text(title, 80, "Title"), rows = this.all("SELECT day,id,seconds,title,hours FROM watched WHERE user=? AND id=? ORDER BY day DESC LIMIT 400", me.id, id);
      this.run("DELETE FROM watched WHERE user=? AND id=?", me.id, id);
      return { rows };
    },
    remember({ rows }, me) {
      need(Array.isArray(rows) && rows.length <= 400, "Too many at once");
      for (const w of rows) if (/^\d{4}-\d\d-\d\d$/.test(w?.day) && typeof w.id === "string") this.run("INSERT OR IGNORE INTO watched VALUES(?,?,?,?,?,?)", me.id, w.day, w.id.slice(0, 80), Number(w.seconds) || 0, String(w.title).slice(0, 3000), String(w.hours).slice(0, 1000));
    },

    /** The address of this account's calendar. `fresh` makes a new one, and the old one stops working. */
    calendar({ fresh }, me) {
      let key = this.one("SELECT calendar FROM users WHERE id=?", me.id).calendar;
      if (!key || fresh) this.run("UPDATE users SET calendar=? WHERE id=?", key = random(20), me.id);
      return { path: `/calendar/${key}.ics`, shows: this.showsOf(key).length };
    },

    // Plugins the owner sends to everybody. The apps only run what the owner's own key has signed.
    plugins() { return { plugins: this.all("SELECT name,title,version,hash,sig,ts FROM plugins ORDER BY name") }; },
    plugin({ name }) { const p = this.one("SELECT name,hash,sig,code FROM plugins WHERE name=?", String(name ?? "")); need(p, "That plugin isn't here any more", 404); return p; },

    /** Descriptions in Portuguese: from TMDB when there is a key for it, and translated here otherwise. */
    async words({ items }, me) {
      need(Array.isArray(items) && items.length <= 30, "Too many at once");
      this.slow(`words:${me.id}`, 600);
      const out = await Promise.all(items.map(async (one) => {
        const en = typeof one?.text === "string" ? one.text.trim().slice(0, 2000) : "";
        if (!en) return null;
        const id = /^tt\d{5,10}$/.test(one.id ?? "") ? one.id : null, type = one.type === "series" ? "series" : "movie";
        const spot = id && Number.isSafeInteger(one.season) && Number.isSafeInteger(one.episode) ? `${one.season}:${one.episode}:${one.part === "name" ? "name" : "text"}` : "";
        if (id && this.config("tmdb")) try { const found = await this.tmdb(id, type, spot); if (found) return found; } catch (error) { console.warn("tmdb", error.message); }
        // A machine makes a mess of the names of episodes.
        return one.part === "name" ? null : this.translated(en);
      }));
      return { words: out };
    },

    // Profiles: who they are, and the films, music, games and books of theirs
    async profile({ user }, me) {
      const u = !user || user === me.id ? this.friend(me.id) : this.close(me, user), mine = u.id === me.id;
      const doc = JSON.parse(this.one("SELECT value FROM docs WHERE user=? AND key='profile'", u.id)?.value ?? "{}");
      const works = this.all("SELECT * FROM works WHERE user=? ORDER BY ts DESC LIMIT 4000", u.id).filter((w) => mine || !u.hidden || !w.auto).map((w) => this.work(w));
      const stars = Object.fromEntries(this.all("SELECT title,n FROM stars WHERE user=?", u.id).map((s) => [s.title, s.n]));
      return { person: this.person(u), since: u.created, about: doc, works, stars, seconds: u.hidden && !mine ? null : this.one("SELECT SUM(seconds) n FROM watched WHERE user=?", u.id).n ?? 0, eggs: this.one("SELECT COUNT(*) n FROM eggs WHERE user=?", u.id).n, of: EGGS.length };
    },
    profileSave({ about }, me) {
      need(about && typeof about === "object", "Nothing to save");
      const old = JSON.parse(this.one("SELECT value FROM docs WHERE user=? AND key='profile'", me.id)?.value ?? "{}"), line = (v, n) => typeof v === "string" ? v.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, "").trim().slice(0, n) : "";
      const now = { ...old };
      if ("bio" in about) now.bio = line(about.bio, 300);
      if ("pronouns" in about) now.pronouns = line(about.pronouns, 30);
      if ("line" in about) now.line = line(about.line, 120);
      if ("color" in about) now.color = /^#[0-9a-f]{6}$/i.test(about.color ?? "") ? about.color : null;
      if ("sort" in about && about.sort && typeof about.sort === "object") now.sort = Object.fromEntries(Object.entries(about.sort).filter(([k, v]) => ["film", "music", "game", "book"].includes(k) && ["recent", "top", "manual"].includes(v)));
      this.put(me.id, "profile", now);
      this.tell(this.circle(me.id), { t: "profile", user: me.id });
      return { about: now };
    },
    /** One or many, and only what is said about them changes. */
    workPut({ items }, me) {
      need(Array.isArray(items) && items.length <= 200, "Too many at once");
      need(this.one("SELECT COUNT(*) n FROM works WHERE user=?", me.id).n + items.length <= 6000, "That's a lot already");
      const url = (v) => typeof v === "string" && /^https:\/\//.test(v) && v.length < 700 ? v : undefined, str = (v, n) => typeof v === "string" ? v.slice(0, n) : undefined, now = Date.now();
      for (const w of items) {
        const key = String(w?.key ?? ""), kind = key.split(":")[0];
        if (!/^(film|music|game|book):[\w:.-]{1,90}$/.test(key)) continue;
        const old = this.one("SELECT * FROM works WHERE user=? AND key=?", me.id, key);
        // What the app put there by itself never changes what the person said.
        if (w.auto && old && !old.auto) { if (!old.state) this.run("UPDATE works SET state='done' WHERE user=? AND key=?", me.id, key); continue; }
        const data = { ...old ? JSON.parse(old.data) : {} };
        for (const [k, v] of Object.entries({ name: str(w.name, 200), by: str(w.by, 160), year: str(w.year, 12), poster: url(w.poster), wide: url(w.wide), type: str(w.type, 12), sort: str(w.sort, 12), lang: str(w.lang, 40), country: str(w.country, 120), preview: url(w.preview), minutes: Number(w.minutes) || undefined, real: typeof w.real === "boolean" ? w.real : undefined, genres: Array.isArray(w.genres) ? w.genres.filter((g) => typeof g === "string").slice(0, 6).map((g) => g.slice(0, 40)) : undefined })) if (v !== undefined) data[k] = v;
        if (!data.name) continue;
        const pick = (k, clean) => k in w ? clean(w[k]) : old?.[k] ?? null;
        this.run("INSERT OR REPLACE INTO works(user,key,kind,state,n,fav,star,note,cover,auto,data,added,ts) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)", me.id, key, kind,
          pick("state", (v) => ["done", "now", "next", "dropped"].includes(v) ? v : null), pick("n", (v) => { const n = Math.round(Number(v)); return n >= 1 && n <= 10 ? n : null; }),
          pick("fav", (v) => Number.isFinite(v) ? v : null), pick("star", (v) => Number.isInteger(v) && v >= 0 && v < 12 ? v : null), pick("note", (v) => typeof v === "string" && v.trim() ? v.trim().slice(0, 600) : null),
          pick("cover", (v) => url(v) ?? (typeof v === "string" && v.length < 160000 && PHOTO.test(v) ? v : null)), w.auto ? 1 : 0, JSON.stringify(data), old?.added ?? now, Number(w.ts) > 0 && w.auto ? Math.min(now, Number(w.ts)) : now);
      }
      this.tell(this.circle(me.id), { t: "profile", user: me.id });
    },
    workOff({ keys }, me) { for (const k of Array.isArray(keys) ? keys.slice(0, 300) : []) this.run("DELETE FROM works WHERE user=? AND key=?", me.id, String(k)); this.tell(this.circle(me.id), { t: "profile", user: me.id }); },
    async find({ kind, q }, me) {
      const words = text(q, 120, "Search"), on = this.shelf();
      need(Object.hasOwn(on.find, kind), "Not available");
      this.slow(`find:${me.id}`, 400);
      return { found: await this.known(`find:${kind}:${this.config("sgdb") && kind === "game" ? "g" : ""}${words.toLowerCase()}`, 7, () => on.find[kind](words)) ?? [] };
    },
    async about({ key, name }, me) {
      const [kind, at, id] = String(key ?? "").split(":"), on = this.shelf();
      need(Object.hasOwn(on.more, kind) && /^[a-z]{2}$/.test(at) && /^\w{1,40}$/.test(id), "Not available");
      this.slow(`about:${me.id}`, 400);
      return { about: await this.known(`about:${key}`, 30, () => on.more[kind](at, id, String(name ?? "").slice(0, 160))) };
    },
    async covers({ key, name, by, type }, me) {
      const [kind, at, id] = String(key ?? "").split(":"), on = this.shelf(), n = String(name ?? "").slice(0, 160), b = String(by ?? "").slice(0, 120);
      need(Object.hasOwn(on.covers, kind) && /^\w{1,40}$/.test(id ?? at), "Not available");
      this.slow(`covers:${me.id}`, 200);
      const with2 = `${this.config("sgdb") ? "g" : ""}${this.config("fanart") ? "f" : ""}${this.config("tmdb") ? "t" : ""}`;
      const all = await this.known(`covers:${with2}:${key}`, 14, () => kind === "film" ? on.covers.film(at, type) : kind === "music" ? on.covers.music(key, n, b) : kind === "game" ? on.covers.game(at, id, n) : on.covers.book(at, id, n, b));
      const had = new Set();
      return { covers: (all ?? []).filter((c) => c?.url && !had.has(c.url) && had.add(c.url)).slice(0, 220) };
    },

    /** Subtitles out of another language, a stretch of them at a time so that each line knows its neighbours. */
    async subLines({ name, lines }, me) {
      need(Array.isArray(lines) && lines.length > 0 && lines.length <= 70 && lines.every((l) => typeof l === "string" && l.length <= 400), "Too many at once");
      const key = `sub:${(await sha(JSON.stringify(lines))).slice(0, 32)}`, old = this.kept(key, 3650);
      if (old !== null) return { lines: JSON.parse(old) };
      this.slow(`subs:${me.id}`, 260);
      need(this.env.AI && Date.now() >= (this.tired ?? 0), "That's enough translating for today. Try again tomorrow", 429);
      return { lines: await this.once(key, async () => {
        const asked = lines.map((l, i) => `${i + 1}| ${l.replace(/\s*\n\s*/g, " / ")}`).join("\n"), out = new Array(lines.length).fill(null);
        try {
          const r = await this.env.AI.run("@cf/mistralai/mistral-small-3.1-24b-instruct", { temperature: 0.15, max_tokens: 3600, messages: [
            { role: "system", content: `You translate film subtitles into natural, spoken Brazilian Portuguese${name ? `, for "${String(name).slice(0, 120)}"` : ""}. Every line starts with its number and a bar. Answer with the same numbers and bars, one line each, nothing else, and never join or skip lines. " / " marks a line break: keep it where it reads well. Keep names, and keep it as short as what people can read.` },
            { role: "user", content: asked }
          ] });
          for (const l of String(r?.response ?? r?.choices?.[0]?.message?.content ?? "").split("\n")) { const m = l.match(/^\s*(\d{1,3})\s*\|\s?(.*)$/); if (m && m[1] >= 1 && m[1] <= lines.length && m[2].trim()) out[m[1] - 1] = m[2].trim().replace(/\s*\/\s*/g, "\n"); }
        } catch (error) {
          console.warn("subLines", error.message);
          if (/4006|neurons|limit|quota/i.test(error.message)) { this.tired = Date.now() + 18e5; need(false, "That's enough translating for today. Try again tomorrow", 429); }
        }
        need(out.filter(Boolean).length >= lines.length * .6, "The translation didn't work. Try again", 502);
        const all = out.map((l, i) => l ?? lines[i]);
        this.keep(key, JSON.stringify(all));
        return all;
      }) };
    },

    /** Pictures for the front page. */
    async art({ items }, me) {
      need(Array.isArray(items) && items.length <= 20, "Too many at once");
      this.slow(`art:${me.id}`, 300);
      if (!this.config("tmdb")) return { art: null };
      return { art: await Promise.all(items.map(async (one) => { if (!/^tt\d{5,10}$/.test(one?.id ?? "")) return ""; try { return await this.upright(one.id, one.type === "series" ? "series" : "movie"); } catch (error) { console.warn("art", error.message); return null; } })) };
    },

    // The bell
    notices(_, me) { return { notices: this.all("SELECT * FROM notices WHERE user=? ORDER BY id DESC LIMIT 60", me.id).map((n) => ({ ...n, data: JSON.parse(n.data) })) }; },
    noticesRead(_, me) { this.run("UPDATE notices SET read=1 WHERE user=? AND read=0", me.id); },

    report({ text: words, info }, me) {
      this.slow(`report:${me.id}`, 10);
      this.run("INSERT INTO reports(user,ts,text,info) VALUES(?,?,?,?)", me.id, Date.now(), text(words, 2000, "Report"), JSON.stringify(info ?? {}).slice(0, 20000));
      for (const a of this.all("SELECT id FROM users WHERE role='admin'")) this.notify(a.id, "report", { user: me.id });
    },

    // Backup of a profile
    export(_, me) {
      return { eskyflix: 1, at: Date.now(), me: this.self(me), addons: JSON.parse(this.addonsOf(me.id)?.value ?? "[]"), library: this.all("SELECT data FROM library WHERE user=?", me.id).map((r) => JSON.parse(r.data)), watched: this.all("SELECT day,id,seconds,title,hours FROM watched WHERE user=?", me.id) };
    },
    import({ data }, me) {
      need(data?.eskyflix === 1 && Array.isArray(data.library), "That's not an eskyflix backup");
      const saved = this.putLibrary(me.id, data.library, null);
      if (Array.isArray(data.addons) && data.addons.length) this.put(me.id, "addons", data.addons.slice(0, 200));
      for (const key of ["layout", "settings", "play", "subtitles"]) if (data.me?.docs?.[key]) this.put(me.id, key, data.me.docs[key].value);
      for (const w of (data.watched ?? []).slice(0, 20000)) if (/^\d{4}-\d\d-\d\d$/.test(w.day) && typeof w.id === "string") this.run("INSERT OR IGNORE INTO watched VALUES(?,?,?,?,?,?)", me.id, w.day, w.id.slice(0, 80), Number(w.seconds) || 0, String(w.title).slice(0, 3000), String(w.hours).slice(0, 1000));
      this.tell([me.id], { t: "sync", what: "all" });
      return { saved };
    },

    // The owner
    /** Everything the owner's dashboard shows. What someone hides from friends is hidden here as well. */
    adminOverview() {
      // The apps measure their ping when somebody looks, so that the server can rest in between.
      if (Date.now() - (this.asked ?? 0) > 8000) { this.asked = Date.now(); this.tell(null, { t: "ping?" }); }
      const live = this.sockets();
      const from = new Map(this.all("SELECT * FROM invites WHERE used IS NOT NULL").map((i) => [i.used, i]));
      const hours = new Map(this.all("SELECT user, SUM(seconds) n FROM watched GROUP BY user").map((r) => [r.user, r.n]));
      const titles = new Map(this.all("SELECT user, COUNT(*) n FROM library GROUP BY user").map((r) => [r.user, r.n]));
      return { closed: this.closed(),
        now: Date.now(),
        people: this.all("SELECT * FROM users ORDER BY created").map((u) => {
          const sessions = this.all("SELECT token,device,created,seen,country FROM sessions WHERE user=? ORDER BY seen DESC LIMIT 20", u.id).map((s) => {
            const on = live.find((l) => l.user === u.id && l.s === s.token.slice(0, 16));
            return { id: s.token.slice(0, 16), device: s.device, created: s.created, seen: on ? Date.now() : s.seen, country: s.country, online: Boolean(on), ms: on?.ms ?? null, version: on?.v ?? null };
          });
          const w = u.hidden ? null : live.filter((l) => l.user === u.id && l.w).sort((a, b) => b.w.at - a.w.at)[0]?.w;
          const invite = from.get(u.id);
          return { ...this.person(u), created: u.created, hidden: Boolean(u.hidden), sessions, seen: Math.max(u.created, ...sessions.map((s) => s.seen)), watching: w ? { name: w.name, label: w.label, paused: w.paused } : null, hours: Math.round((hours.get(u.id) ?? 0) / 360) / 10, titles: titles.get(u.id) ?? 0, invite: invite ? { code: invite.code, note: invite.note } : null };
        }),
        invites: this.all("SELECT * FROM invites ORDER BY created DESC LIMIT 300").map((i) => ({ code: i.code, note: i.note, created: i.created, expires: i.expires, user: i.used && i.used !== "-" ? i.used : null, usedAt: i.usedAt, account: i.account, here: Boolean(i.used && this.one("SELECT 1 FROM users WHERE id=?", i.used)), state: i.used ? "used" : i.off ? "off" : i.expires < Date.now() ? "late" : "open" }))
      };
    },
    adminInviteNew({ note }, me) {
      this.slow(`invite:${me.id}`, 60);
      const one = code();
      this.run("INSERT INTO invites(code,by,created,expires,used,note) VALUES(?,?,?,?,NULL,?)", one, me.id, Date.now(), Date.now() + 7 * 864e5, typeof note === "string" && note.trim() ? text(note, 40, "Note") : null);
      return { code: one };
    },
    adminInviteOff({ code: one }) { this.run("UPDATE invites SET off=1 WHERE code=? AND used IS NULL", String(one ?? "")); },
    adminSignOut({ user, id }, me) { const u = this.friend(user); this.cut(u.id, u.id === me.id ? me.token.slice(0, 16) : null, id ? String(id) : null); },
    async adminPassword({ user, key }) { const u = this.friend(user); need(KEY.test(key ?? ""), "Choose a password"); const salt = random(16); this.run("UPDATE users SET hash=?, salt=? WHERE id=?", await sha(`${salt}:${key}`), salt, u.id); this.cut(u.id); },
    adminRemove({ user }, me) {
      const u = this.friend(user);
      need(u.id !== me.id, "You can't remove yourself");
      this.cut(u.id);
      this.run("DELETE FROM friends WHERE user=? OR other=?", u.id, u.id);
      for (const { id } of this.all("SELECT id FROM lists WHERE owner=?", u.id)) { this.run("DELETE FROM list_people WHERE list=?", id); this.run("DELETE FROM list_titles WHERE list=?", id); this.run("DELETE FROM lists WHERE id=?", id); }
      for (const table of ["sessions", "docs", "library", "reads", "list_people", "comments", "votes", "going", "eggs", "stars", "scores", "watched", "notices", "reports", "works"]) this.run(`DELETE FROM ${table} WHERE user=?`, u.id);
      this.run("DELETE FROM messages WHERE room LIKE 'dm:%' AND instr(room,?)>0", u.id);
      this.run("DELETE FROM users WHERE id=?", u.id);
      for (const s of this.sockets()) if (s.user === u.id) s.ws.close(4001, "Removed");
      this.tell(null, { t: "people" });
    },
    adminConfig({ set }, me) {
      for (const key of ["giphy", "klipy", "tmdb", "discord", "sgdb", "fanart", "subdl", "wyzie"]) if (set && key in set) {
        need(set[key] === null || typeof set[key] === "string" && /^[\w.-]{8,400}$/.test(set[key].trim()), "That key doesn't look right");
        this.run("INSERT OR REPLACE INTO config VALUES(?,?)", key, set[key] ? set[key].trim() : null);
      }
      return { giphy: Boolean(this.config("giphy")), klipy: Boolean(this.config("klipy")), tmdb: Boolean(this.config("tmdb")), sgdb: Boolean(this.config("sgdb")), fanart: Boolean(this.config("fanart")), subdl: Boolean(this.config("subdl")), wyzie: Boolean(this.config("wyzie")), discord: this.config("discord") };
    },
    /** The owner's choices are what everybody starts with. Each app keeps what its own person changed. */
    adminDefaults({ values }) {
      need(values && typeof values === "object" && !Array.isArray(values) && Object.entries(values).every(([k, v]) => /^(lay|set|play|mpv|loc)\.[\w-]{1,60}$/.test(k) && ["string", "number", "boolean"].includes(typeof v) || v === null), "Those settings can't be read");
      const data = JSON.stringify(values);
      need(data.length < 5e4, "That's too big");
      if (data === this.config("defaults")) return;
      this.run("INSERT OR REPLACE INTO config VALUES('defaults',?)", data);
      this.tell(null, { t: "sync", what: "me" });
    },
    // Add-ons the owner has, or keeps turned off, and whether everyone gets them
    adminAddons() { return { addons: this.all("SELECT * FROM addons ORDER BY ts").map((r) => ({ url: r.url, addon: JSON.parse(r.data), everyone: r.everyone === null ? null : Boolean(r.everyone) })) }; },
    adminAddon({ addon, everyone }) {
      need(typeof addon?.transportUrl === "string" && /^https?:\/\//.test(addon.transportUrl) && addon.transportUrl.length < 6000 && typeof addon.manifest?.id === "string", "That isn't an add-on");
      need(!addon.flags?.protected, "That one is part of the app");
      const data = JSON.stringify({ transportUrl: addon.transportUrl, manifest: addon.manifest, flags: { official: Boolean(addon.flags?.official), protected: false } }), old = this.one("SELECT * FROM addons WHERE url=?", addon.transportUrl);
      need(data.length < 3e5, "That's too big");
      need(old || this.one("SELECT COUNT(*) n FROM addons").n < 200, "Too many add-ons");
      const now = everyone === undefined ? old?.everyone ?? null : everyone ? 1 : 0;
      this.run("INSERT OR REPLACE INTO addons VALUES(?,?,?,?)", addon.transportUrl, data, now, old && everyone === undefined ? old.ts : Date.now());
      if (everyone === undefined) return;
      // Those who had it in a list of their own lose it there too, so that off is off.
      for (const d of this.all("SELECT d.user,d.value FROM docs d JOIN users u ON u.id=d.user WHERE d.key='addons' AND u.role<>'admin'")) { const list = JSON.parse(d.value), kept = this.ownOnly(list); if (kept.length !== list.length) this.put(d.user, "addons", kept); }
      this.tell(null, { t: "sync", what: "addons" });
    },
    adminAddonForget({ url }) { this.run("DELETE FROM addons WHERE url=? AND COALESCE(everyone,0)=0", String(url ?? "")); },
    async adminPluginPush({ name, title, version, code: source, sig }) {
      need(/^[\w][\w .()\[\]-]{0,80}\.plugin\.js$/.test(name ?? ""), "That file name can't be used");
      need(!OWN_PARTS.includes(name), "That one is part of eskyflix. Everybody has it already");
      need(typeof source === "string" && source.length > 0 && source.length < 1.6e6, "That plugin is too big to send");
      need(typeof sig === "string" && /^[A-Za-z0-9+/=]{80,100}$/.test(sig), "That plugin isn't signed");
      this.run("INSERT OR REPLACE INTO plugins VALUES(?,?,?,?,?,?,?)", name, String(title ?? name).slice(0, 80), String(version ?? "").slice(0, 20), await sha(source), sig, source, Date.now());
      this.tell(null, { t: "plugins" });
    },
    adminPluginOff({ name }) { this.run("DELETE FROM plugins WHERE name=?", String(name ?? "")); this.tell(null, { t: "plugins" }); },
    /** What was sent out, newest first. */
    adminReleases() {
      return { releases: this.all("SELECT build,version,app,channel,manifest,ts,off FROM releases ORDER BY build DESC LIMIT 30").map(({ manifest, ...r }) => ({ ...r, notes: JSON.parse(new TextDecoder().decode(manifest)).notes ?? null })), installer: JSON.parse(this.config("installer") ?? "null")?.about ?? null };
    },
    async adminRelease({ manifest, sig, files, channel }) {
      need(B64.test(manifest ?? "") && B64.test(sig ?? "") && files && typeof files === "object", "That update isn't signed");
      const raw = bytesOf(manifest);
      let m;
      try { m = JSON.parse(new TextDecoder().decode(raw)); } catch { need(false, "That update can't be read"); }
      need(Number.isSafeInteger(m.build) && m.build > 0 && Number.isSafeInteger(m.app), "That update can't be read");
      need(m.build > (this.one("SELECT MAX(build) n FROM releases").n ?? 0), "A newer version was sent already");
      const names = Object.keys(m.files ?? {});
      need(names.length && names.length <= 60 && names.every((n) => /^[A-Za-z0-9][\w.-]{0,80}$/.test(n) && B64.test(files[n] ?? "")), "Some files of that update are missing");
      const all = await Promise.all(names.map(async (n) => { const data = bytesOf(files[n]); need(hex(await crypto.subtle.digest("SHA-256", data)) === m.files[n], `${n} was changed on the way`); need(data.byteLength < 1.9e6, `${n} is too big`); return [n, data]; }));
      for (const [n, data] of all) this.run("INSERT OR REPLACE INTO release_files VALUES(?,?,?)", m.build, n, data);
      this.run("INSERT INTO releases(build,version,app,channel,manifest,sig,ts) VALUES(?,?,?,?,?,?,?)", m.build, String(m.version ?? "").slice(0, 20), m.app, channel === "beta" ? "beta" : "stable", raw, bytesOf(sig), Date.now());
      this.run("DELETE FROM release_files WHERE build NOT IN (SELECT build FROM releases ORDER BY build DESC LIMIT 5)");
      this.tell(null, { t: "update" });
    },
    /** From the early testers to everyone, or back out of the way. */
    adminReleaseSet({ build, channel, off }) {
      const r = this.one("SELECT * FROM releases WHERE build=?", Number(build));
      need(r, "That version isn't here any more", 404);
      if (channel) this.run("UPDATE releases SET channel=? WHERE build=?", channel === "beta" ? "beta" : "stable", r.build);
      if (off !== undefined) this.run("UPDATE releases SET off=? WHERE build=?", off ? 1 : 0, r.build);
      this.tell(null, { t: "update" });
    },
    /** The whole app, for what the small updates can't change. Only its address is kept here. */
    adminInstaller({ data, sig }) {
      need(B64.test(data ?? "") && B64.test(sig ?? "") && data.length < 20000, "That isn't signed");
      const about = JSON.parse(new TextDecoder().decode(bytesOf(data)));
      this.run("INSERT OR REPLACE INTO config VALUES('installer',?)", JSON.stringify({ data, sig, about: { version: String(about.version ?? ""), app: Number(about.app) || 0 } }));
      this.tell(null, { t: "update" });
    },
    /** Off the air and back. Whoever has it open hears of it at once. */
    adminClosed({ on }) { this.run("INSERT OR REPLACE INTO config VALUES('closed',?)", on ? "1" : "0"); this.tell(null, { t: "closed", on: Boolean(on) }); return { closed: this.closed() }; },
    adminReports() { return { reports: this.all("SELECT * FROM reports ORDER BY id DESC LIMIT 100") }; },
    adminReportDone({ id }) { this.run("DELETE FROM reports WHERE id=?", Number(id)); }
  };
}
