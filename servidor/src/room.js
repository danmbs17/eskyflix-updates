// A room for watching together. Each one is an object of its own, made close to whoever opens it, so that it answers fast.
// It keeps one truth: what plays, where it was at a given moment of the room's clock, and who may change that.
import { DurableObject } from "cloudflare:workers";

export const RIGHTS = ["pause", "seek", "choose", "chat", "react", "invite"];
const START = { pause: true, seek: true, choose: false, chat: true, react: true, invite: true };
const EMPTY_MS = 15 * 60e3; // how long an empty room waits for somebody to come back
const HOLD_MS = 20e3; // nobody waits longer than this for the slowest one
const clean = (v, max) => String(v ?? "").slice(0, max);
const number = (v, low, high) => { const n = Number(v); return Number.isFinite(n) ? Math.min(high, Math.max(low, n)) : null; };
const https = (v) => typeof v === "string" && /^https:\/\//.test(v) && v.length < 600 ? v : undefined;

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.r = null;
    ctx.blockConcurrencyWhile(async () => { this.r = (await ctx.storage.get("room")) ?? null; });
  }
  keep() { this.ctx.waitUntil(this.ctx.storage.put("room", this.r)); }
  sockets() { return this.ctx.getWebSockets().filter((ws) => ws.readyState === 1).map((ws) => ({ ws, ...ws.deserializeAttachment() })); }
  here() { return new Set(this.sockets().map((s) => s.user)); }
  send(ws, m) { try { ws.send(JSON.stringify(m)); } catch { /* it is closing */ } }
  all(m, skip = null) { const data = JSON.stringify(m); for (const { ws } of this.sockets()) if (ws !== skip) try { ws.send(data); } catch { /* it is closing */ } }
  mayDo(user, what) { const r = this.r; return Boolean(r) && (r.host === user || (r.people[user]?.may ?? r.rules)[what] === true); }

  // ---------- From the accounts' side of the server ----------
  /** Whether somebody in the room may do this. Nobody outside it may do anything. */
  may(user, what) { return Boolean(this.r) && this.here().has(user) && (what === "read" || this.mayDo(user, what)); }
  relay(message) { this.all(message); }

  async fetch(request) {
    const me = JSON.parse(decodeURIComponent(request.headers.get("X-Esky-User") ?? "null"));
    const code = request.headers.get("X-Esky-Code") ?? "", make = request.headers.get("X-Esky-Make") === "1";
    const pair = new WebSocketPair();
    const no = (why) => { pair[1].accept(); pair[1].send(JSON.stringify({ t: "gone", why })); pair[1].close(4004, why); return new Response(null, { status: 101, webSocket: pair[0], headers: { "Sec-WebSocket-Protocol": "esky" } }); };
    if (!this.r) {
      if (!make) return no("That room isn't open any more");
      this.r = { code, host: me.id, created: Date.now(), rules: { ...START }, wait: true, locked: false, people: {}, out: [], title: null, want: "pause", pos: 0, at: Date.now(), rate: 1, hold: null, rev: 1 };
    }
    const r = this.r;
    if (r.out.includes(me.id)) return no("The host removed you from that room");
    const known = Boolean(r.people[me.id]);
    if (r.locked && !known && me.id !== r.host) return no("That room is locked");
    if (!known && Object.keys(r.people).length >= 30) return no("That room is full");
    r.people[me.id] = { ...r.people[me.id], name: me.name, color: me.color, joined: r.people[me.id]?.joined ?? Date.now() };
    this.ctx.acceptWebSocket(pair[1]);
    const fresh = !this.here().has(me.id);
    pair[1].serializeAttachment({ user: me.id, video: "", ready: false, stall: false, coming: false, rtt: null, diff: null });
    await this.ctx.storage.deleteAlarm();
    this.keep();
    this.state();
    if (fresh && known === false) this.all({ t: "came", user: me.id }, pair[1]);
    return new Response(null, { status: 101, webSocket: pair[0], headers: { "Sec-WebSocket-Protocol": "esky" } });
  }

  // ---------- The clock and the play head ----------
  /** Where the play head is at a moment of the room's clock. */
  head(at = Date.now()) { const r = this.r; return r.want === "play" && !r.hold ? r.pos + Math.max(0, at - r.at) / 1e3 * r.rate : r.pos; }
  /** Far enough ahead for the order to reach everybody before it has to happen. */
  lead() { const slowest = Math.max(0, ...this.sockets().filter((s) => s.video === this.r.title?.video).map((s) => s.rtt ?? 80)); return Math.round(Math.min(600, slowest / 2 + 90)); }
  go() {
    const r = this.r;
    r.hold = null;
    r.want = "play";
    r.at = Date.now() + this.lead();
    r.rev += 1;
  }
  stop(pos, hold = null) {
    const r = this.r;
    r.pos = pos;
    r.at = Date.now();
    r.hold = hold;
    r.rev += 1;
  }
  /** Who the others are waiting for. */
  late() { const v = this.r.title?.video; return this.sockets().filter((s) => s.coming || s.video === v && (!s.ready || s.stall)); }
  /** Everybody has their picture: off it goes. */
  settle() {
    const r = this.r;
    if (!r?.hold) return false;
    const late = this.late(), over = Date.now() - r.hold.since > HOLD_MS, somebody = this.sockets().some((s) => s.video === r.title?.video && s.ready);
    if (!somebody || late.length && !over) return false;
    for (const s of this.sockets()) if (s.coming) this.mark(s.ws, { coming: false });
    if (r.hold.then === "play") this.go();
    else { r.hold = null; r.rev += 1; }
    return true;
  }
  mark(ws, some) { ws.serializeAttachment({ ...ws.deserializeAttachment(), ...some }); }
  /** What everybody sees of the room. */
  view() {
    const r = this.r, by = new Map();
    for (const s of this.sockets()) { const old = by.get(s.user); if (!old || s.video && !old.video) by.set(s.user, s); }
    const waiting = r.hold ? [...new Set(this.late().map((s) => s.user))] : [];
    return {
      code: r.code, host: r.host, rules: r.rules, wait: r.wait, locked: r.locked, title: r.title, want: r.want, pos: r.pos, at: r.at, rate: r.rate, rev: r.rev, by: r.by ?? null,
      hold: r.hold ? { since: r.hold.since, then: r.hold.then, for: waiting } : null, now: Date.now(),
      people: [...by.values()].map((s) => ({ id: s.user, name: r.people[s.user]?.name ?? "", color: r.people[s.user]?.color ?? null, may: r.people[s.user]?.may ?? null, joined: r.people[s.user]?.joined ?? 0, here: s.video === r.title?.video && Boolean(r.title), coming: s.coming, ready: s.ready, stall: s.stall, rtt: s.rtt, diff: s.diff })).sort((a, b) => (b.id === r.host) - (a.id === r.host) || a.joined - b.joined)
    };
  }
  state() { this.told = Date.now(); this.all({ t: "room", room: this.view() }); }

  webSocketMessage(ws, raw) {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    // First of all, because every millisecond here is an error in somebody's clock.
    if (m.t === "clock") { this.send(ws, { t: "clock", a: m.a, b: Date.now() }); return; }
    const r = this.r, at = ws.deserializeAttachment(), me = at.user, host = r?.host === me;
    if (!r || !r.people[me]) return ws.close(4004, "Closed");
    const may = (what) => { if (this.mayDo(me, what)) return true; this.send(ws, { t: "no", what }); this.send(ws, { t: "room", room: this.view() }); return false; };
    const pos = m.pos == null ? null : number(m.pos, 0, 1e6);
    switch (m.t) {
      case "title": {
        if (!may("choose")) return;
        const video = clean(m.video, 120), t = m.title ?? {};
        if (!video || !t.id) return;
        if (r.title?.video !== video || m.again === true) {
          r.title = { id: clean(t.id, 80), type: clean(t.type, 20), name: clean(t.name, 200), poster: https(t.poster), background: https(t.background), year: clean(t.year, 20), video, label: clean(m.label, 120), by: me, at: Date.now() };
          for (const s of this.sockets()) this.mark(s.ws, s.ws === ws ? { coming: false, video, ready: false, stall: false } : { coming: true, ready: false, stall: false });
          r.by = me;
          this.stop(pos ?? 0, { since: Date.now(), then: "play" });
          r.want = "play";
          this.alarmIn(HOLD_MS);
        } else if (pos !== null && r.by === me && r.hold) {
          // Whoever chose it has found where they left off. The others go there too.
          for (const s of this.sockets()) if (s.video === video && s.ws !== ws) this.mark(s.ws, { ready: false });
          r.pos = pos;
          r.rev += 1;
        }
        // The same file for everybody means the same picture at the same second.
        r.title.file = m.file && typeof m.file === "object" ? { hash: /^[0-9a-f]{40}$/i.test(m.file.hash) ? m.file.hash.toLowerCase() : undefined, index: Number.isInteger(m.file.index) ? m.file.index : undefined, name: clean(m.file.name, 300) || undefined, group: clean(m.file.group, 200) || undefined } : r.title.file;
        break;
      }
      case "play":
        if (!may("pause") || !r.title) return;
        r.by = me;
        r.want = "play";
        if (pos !== null) r.pos = pos;
        if (r.hold) r.hold.then = "play";
        else if (r.wait && this.late().length) this.stop(r.pos, { since: Date.now(), then: "play" }), this.alarmIn(HOLD_MS);
        else this.go();
        break;
      case "pause":
        if (!may("pause") || !r.title) return;
        r.by = me;
        this.stop(pos ?? this.head());
        r.want = "pause";
        break;
      case "seek": {
        if (!may("seek") || !r.title || pos === null) return;
        r.by = me;
        const then = r.hold?.then ?? r.want;
        // Everybody goes there first, and then on together.
        for (const s of this.sockets()) if (s.video === r.title.video) this.mark(s.ws, { ready: false });
        this.stop(pos, { since: Date.now(), then });
        this.alarmIn(HOLD_MS);
        break;
      }
      case "rate": {
        const rate = Math.round((number(m.rate, 0.25, 3) ?? 0) * 20) / 20;
        if (!may("seek") || !rate || !r.title) return;
        r.pos = this.head();
        r.at = Math.max(r.at, Date.now());
        r.rate = rate;
        r.rev += 1;
        break;
      }
      case "me": {
        const video = clean(m.video, 120), on = Boolean(video) && video === r.title?.video;
        const next = { video, ready: on && m.ready === true && (m.rev === undefined || m.rev === r.rev || !r.hold), stall: on && m.stall === true, coming: at.coming && !on && m.away !== true, rtt: number(m.rtt, 0, 1e4), diff: number(m.diff, -1e4, 1e4) };
        this.mark(ws, next);
        const changed = ["video", "ready", "stall", "coming"].some((k) => at[k] !== next[k]);
        // Somebody's picture ran dry: the others stop with them.
        if (r.wait && next.stall && !at.stall && r.want === "play" && !r.hold && Date.now() > r.at) { this.stop(this.head(), { since: Date.now(), then: "play", dry: true }); this.alarmIn(HOLD_MS); }
        else if (!this.settle() && !changed && Date.now() - (this.told ?? 0) < 1900) return;
        return this.keepIf(changed), this.state();
      }
      case "react": if (this.mayDo(me, "react")) this.all({ t: "react", user: me, e: clean(m.e, 40) }, ws); return;
      case "leave":
        delete r.people[me];
        this.left(ws, me, true);
        ws.close(4000, "Left");
        return;
      // ---------- The host's own ----------
      case "rules": if (!host) return; for (const k of RIGHTS) if (typeof m.rules?.[k] === "boolean") r.rules[k] = m.rules[k]; break;
      case "may": {
        const who = host && m.user !== r.host ? r.people[m.user] : null;
        if (!who) return;
        if (m.may === null) delete who.may;
        else { who.may = { ...r.rules, ...who.may }; for (const k of RIGHTS) if (typeof m.may?.[k] === "boolean") who.may[k] = m.may[k]; }
        break;
      }
      case "set": if (!host) return; if (typeof m.wait === "boolean") r.wait = m.wait; if (typeof m.locked === "boolean") r.locked = m.locked; if (!r.wait && r.hold?.dry) this.go(); break;
      case "host": if (!host || !r.people[m.user] || !this.here().has(m.user)) return; r.host = m.user; delete r.people[m.user].may; break;
      case "kick":
        if (!host || m.user === r.host || !r.people[m.user]) return;
        delete r.people[m.user];
        r.out.push(m.user);
        for (const s of this.sockets()) if (s.user === m.user) { this.send(s.ws, { t: "gone", why: "The host removed you from the room" }); s.ws.close(4003, "Removed"); }
        this.settle();
        break;
      case "close": if (!host) return; return this.end("The host closed the room");
      default: return;
    }
    this.keep();
    this.state();
  }
  keepIf(changed) { if (changed) this.keep(); }
  alarmIn(ms) { this.ctx.waitUntil(this.ctx.storage.setAlarm(Date.now() + ms + 50)); }
  async alarm() {
    if (!this.r) return;
    if (!this.sockets().length) { this.r = null; return this.ctx.storage.deleteAll(); }
    if (this.settle()) { this.keep(); this.state(); }
    else if (this.r.hold && this.late().length) this.alarmIn(3e3);
  }
  async end(why) {
    this.all({ t: "gone", why });
    for (const { ws } of this.sockets()) ws.close(4004, why);
    this.r = null;
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }
  left(ws, user, meant = false) {
    const r = this.r;
    if (!r) return;
    const others = this.sockets().filter((s) => s.ws !== ws);
    if (!others.length) {
      if (meant) { this.r = null; this.ctx.waitUntil(this.ctx.storage.deleteAlarm().then(() => this.ctx.storage.deleteAll())); return; }
      // The play head rests until somebody is back.
      if (r.want === "play") { r.pos = this.head(); r.want = "pause"; r.at = Date.now(); r.hold = null; r.rev += 1; }
      this.keep();
      this.ctx.waitUntil(this.ctx.storage.setAlarm(Date.now() + EMPTY_MS));
      return;
    }
    if (others.some((s) => s.user === user)) return;
    // Whoever has been here longest takes over from a host who leaves for good.
    if (meant && r.host === user) { r.host = others.map((s) => s.user).sort((a, b) => (r.people[a]?.joined ?? 0) - (r.people[b]?.joined ?? 0))[0]; delete r.people[r.host]?.may; }
    this.all({ t: "left", user, name: r.people[user]?.name }, ws);
    this.settle();
    this.keep();
    const data = JSON.stringify({ t: "room", room: { ...this.view(), people: this.view().people.filter((p) => p.id !== user) } });
    for (const s of others) try { s.ws.send(data); } catch { /* it is closing */ }
  }
  webSocketClose(ws, code) { const at = ws.deserializeAttachment(); if (code !== 4000) this.left(ws, at.user); try { ws.close(); } catch { /* closed already */ } }
  webSocketError(ws) { const at = ws.deserializeAttachment(); this.left(ws, at.user); }
}
