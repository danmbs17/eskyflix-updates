// Runs against a local server: npx wrangler dev --port 8787, then npm test. Needs an empty database.
import assert from "node:assert/strict";
const B = process.env.SERVER ?? "http://127.0.0.1:8787";
const key = async (u, p) => { const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(p), "PBKDF2", false, ["deriveBits"]); return Buffer.from(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: new TextEncoder().encode(`eskyflix:${u}`), iterations: 1000 }, k, 256)).toString("hex"); };
const call = async (name, body = {}) => { const r = await fetch(`${B}/v1/${name}`, { method: "POST", body: JSON.stringify(body) }); return { status: r.status, ...(await r.json()) }; };
const core = async (name, body = {}) => (await fetch(`${B}/api/${name}`, { method: "POST", body: JSON.stringify(body) })).json();
let n = 0;
const ok = (name) => console.log(`ok ${++n} ${name}`);
const live = (token) => new Promise((done, fail) => { const ws = new WebSocket(`${B.replace("http", "ws")}/v1/live`, ["esky", token, "Mac"]); const got = []; ws.onmessage = (e) => got.push(JSON.parse(e.data)); ws.onopen = () => done({ ws, got, wait: async (t) => { for (let i = 0; i < 60; i += 1) { const m = got.find((x) => x.t === t); if (m) { got.splice(got.indexOf(m), 1); return m; } await new Promise((r) => setTimeout(r, 50)); } throw new Error(`no ${t}: ${JSON.stringify(got)}`); } }); ws.onerror = fail; });

assert.equal((await call("hello")).empty, true);
const dan = await call("join", { username: "Dan", key: await key("dan", "a"), name: "Dan", device: "Mac" });
assert.equal(dan.me.role, "admin"); ok("the first account owns the server");
assert.equal((await call("join", { username: "eve", key: await key("eve", "x"), name: "Eve" })).status, 403); ok("nobody gets in without an invite");
const { code } = await call("adminInviteNew", { token: dan.token, note: "Ana" });
const ana = await call("join", { invite: code.toLowerCase(), username: "ana", key: await key("ana", "b"), name: "Ana" });
assert.equal(ana.me.role, "friend"); ok("an invite makes a friend, not an owner");
assert.equal((await call("join", { invite: code, username: "bob", key: await key("bob", "b"), name: "Bob" })).status, 403); ok("an invite works once");
assert.equal((await call("signin", { username: "ana", key: await key("ana", "wrong") })).status, 403);
assert.equal((await call("signin", { username: "nobody", key: await key("n", "w") })).error, "Wrong username or password"); ok("wrong passwords say nothing more");
assert.equal((await call("invite", { token: ana.token })).status, 404); assert.equal((await call("adminInviteNew", { token: ana.token })).status, 403);
const other = (await call("adminInviteNew", { token: dan.token })).code;
const race = await Promise.all(["r1", "r2", "r3"].map(async (u) => call("join", { invite: other, username: u, key: await key(u, "r"), name: u })));
assert.deepEqual(race.map((r) => r.status).sort(), [200, 403, 403]); ok("three people with one code at once: one gets in");
const taken = (await call("adminInviteNew", { token: dan.token })).code;
assert.equal((await call("join", { invite: taken, username: "ana", key: await key("ana", "q"), name: "Ana" })).status, 400);
await call("adminInviteOff", { token: dan.token, code: taken }); assert.equal((await call("join", { invite: taken, username: "zoe", key: await key("zoe", "q"), name: "Zoe" })).status, 403); ok("a cancelled code lets nobody in");
let look = await call("adminOverview", { token: dan.token });
assert.equal(look.people.find((p) => p.username === "ana").invite.code, code); assert.equal(look.invites.find((i) => i.code === code).account, "ana"); assert.equal(look.invites.find((i) => i.code === taken).state, "off"); ok("each account shows the code it came from");
const racer = race.find((r) => r.status === 200); await call("adminRemove", { token: dan.token, user: racer.me.id }); assert.equal((await call("me", { token: racer.token })).status, 401);
look = await call("adminOverview", { token: dan.token }); assert.deepEqual((({ state, here }) => ({ state, here }))(look.invites.find((i) => i.code === other)), { state: "used", here: false }); assert.equal((await call("join", { invite: other, username: "r9", key: await key("r9", "r"), name: "R" })).status, 403); ok("a deleted account does not give its code back");
for (const name of ["adminOverview", "adminInviteOff", "adminSignOut", "adminPassword", "adminRemove", "adminConfig", "adminReports", "adminReportDone"]) assert.equal((await call(name, { token: ana.token, user: dan.me.id, username: "zed", key: await key("zed", "z"), set: { giphy: "x".repeat(20) } })).status, 403);
ok("only the owner runs the server");
assert.equal((await call("me", { token: "0".repeat(64) })).status, 401);
for (const name of ["constructor", "__proto__", "toString"]) assert.equal((await call(name, { token: dan.token })).status, 404); ok("no way in without a session");

// Stremio's core
const login = await core("login", { type: "Auth", email: "ana", password: await key("ana", "b"), facebook: false });
assert.equal(login.result.user.email, "ana"); assert.equal(login.result.user.premium_expire, null);
const auth = login.result.authKey;
const item = (id, mtime, extra = {}) => ({ _id: id, name: id, type: "movie", poster: null, removed: false, temp: false, _mtime: mtime, _ctime: mtime, state: { timeOffset: 5, ...extra } });
const A = await live(ana.token), D = await live(dan.token);
await A.wait("hello"); await D.wait("hello");
await core("datastorePut", { authKey: auth, collection: "libraryItem", changes: [item("tt1", "2026-01-02T00:00:00Z"), item("tt2", "2026-01-01T00:00:00Z")] });
assert.equal((await A.wait("sync")).what, "library");
await core("datastorePut", { authKey: auth, collection: "libraryItem", changes: [item("tt1", "2025-01-01T00:00:00Z", { timeOffset: 1 })] });
assert.deepEqual((await core("datastoreMeta", { authKey: auth, collection: "libraryItem" })).result.map((r) => r[0]).sort(), ["tt1", "tt2"]);
assert.equal((await core("datastoreGet", { authKey: auth, collection: "libraryItem", ids: ["tt1"], all: false })).result[0].state.timeOffset, 5); ok("the library syncs and the newest change wins");
assert.equal((await core("datastoreMeta", { authKey: dan.token, collection: "libraryItem" })).result.length, 0); ok("libraries are kept apart");
assert.ok((await core("addonCollectionGet", { authKey: auth })).error);
await core("addonCollectionSet", { authKey: auth, addons: [{ transportUrl: "https://a/manifest.json", manifest: { name: "A" } }] });
assert.equal((await core("addonCollectionGet", { authKey: auth })).result.addons.length, 1); ok("add-ons sync");

// Live
D.ws.send(JSON.stringify({ t: "watching", seconds: 60, genres: ["Drama"], hour: 21, w: { id: "tt1", type: "movie", name: "One", video: "tt1", time: 10, duration: 100 } }));
let w = await A.wait("watching"); assert.equal(w.w.name, "One"); assert.equal(w.user, dan.me.id); ok("friends see what you're watching");
await call("save", { token: dan.token, hidden: true });
D.ws.send(JSON.stringify({ t: "watching", w: { id: "tt9", type: "movie", name: "Secret", video: "tt9" } }));
await new Promise((r) => setTimeout(r, 300)); assert.ok(!A.got.some((m) => m.t === "watching")); await call("save", { token: dan.token, hidden: false }); ok("hidden means hidden");
await call("send", { token: dan.token, to: ana.me.id, kind: "text", body: { text: "oi" } });
const m = (await A.wait("message")).message; assert.equal(m.body.text, "oi");
assert.equal((await call("people", { token: ana.token })).unread[0].n, 1);
await call("read", { token: ana.token, room: m.room, last: m.id }); assert.equal((await call("people", { token: ana.token })).unread.length, 0);
const bob = await call("join", { invite: (await call("adminInviteNew", { token: dan.token })).code, username: "bob", key: await key("bob", "c"), name: "Bob" }); const bobU = bob.me;
assert.equal((await call("messages", { token: bob.token, room: m.room })).status, 403); assert.equal((await call("send", { token: bob.token, room: m.room, kind: "text", body: { text: "x" } })).status, 403); ok("nobody else reads your messages");
assert.equal((await call("send", { token: dan.token, to: ana.me.id, kind: "gif", body: { url: "https://evil.test/x.gif" } })).status, 400);
assert.equal((await call("unsend", { token: ana.token, id: m.id })).status, 404); ok("GIFs come from GIPHY and KLIPY only; messages are their writer's");
await call("send", { token: dan.token, to: ana.me.id, kind: "title", body: { title: { id: "tt1", type: "movie", name: "One", poster: "javascript:alert(1)" } } });
assert.equal((await A.wait("message")).message.body.title.poster, undefined); ok("a title can be sent");

// Lists, comments, votes
const { id: list } = await call("listNew", { token: dan.token, name: "Ver juntos" });
assert.equal((await call("listAdd", { token: ana.token, id: list, title: { id: "tt1", type: "movie", name: "One" } })).status, 404);
await call("listInvite", { token: dan.token, id: list, user: ana.me.id }); await call("listAdd", { token: ana.token, id: list, title: { id: "tt1", type: "movie", name: "One" } });
assert.equal((await call("lists", { token: dan.token })).lists[0].titles[0].by, ana.me.id);
assert.equal((await call("listLeave", { token: ana.token, id: list, user: dan.me.id })).status, 403); ok("lists are for who's invited");
const c = await call("comment", { token: ana.token, title: { id: "tt1", type: "movie", name: "One" }, text: "<b>bom</b>" });
assert.equal((await call("comments", { token: dan.token, title: "tt1" })).comments.length, 1); assert.equal((await call("uncomment", { token: bob.token, id: c.id })).status, 403); ok("comments");
const poll = await call("pollNew", { token: dan.token, name: "Sexta", options: [{ id: "tt1", type: "movie", name: "One" }, { id: "tt2", type: "movie", name: "Two" }] });
await call("vote", { token: ana.token, poll: poll.id, option: "tt2" }); await call("vote", { token: ana.token, poll: poll.id, option: "tt1" }); assert.equal((await call("vote", { token: ana.token, poll: poll.id, option: "tt7" })).status, 400);
assert.equal((await call("polls", { token: dan.token })).polls[0].votes.length, 1); assert.equal((await call("pollEnd", { token: ana.token, poll: poll.id })).status, 403); await call("pollEnd", { token: dan.token, poll: poll.id });
assert.ok((await call("notices", { token: ana.token })).notices.some((x) => x.kind === "winner" && x.data.title.id === "tt1")); ok("movie night: one vote each, the winner is announced");
const wr = await call("wrapped", { token: dan.token }); assert.equal(wr.rows[0].seconds, 60); ok("Wrapped counts");

// Nicknames and friendships
await call("friendSet", { token: dan.token, user: ana.me.id, nick: "Aninha", muted: true });
let seen = (await call("people", { token: dan.token })).people.find((p) => p.id === ana.me.id); assert.equal(seen.nick, "Aninha"); assert.equal(seen.muted, true); assert.equal(seen.friend, true);
assert.equal((await call("people", { token: ana.token })).people.find((p) => p.id === ana.me.id).nick, null); ok("a nickname is only for who gave it");
await call("friendRemove", { token: ana.token, user: dan.me.id });
assert.equal((await call("send", { token: dan.token, to: ana.me.id, kind: "text", body: { text: "x" } })).status, 403);
assert.equal((await call("people", { token: dan.token })).people.find((p) => p.id === ana.me.id).friend, false);
A.got.length = 0; D.ws.send(JSON.stringify({ t: "watching", w: { id: "tt5", type: "movie", name: "Five", video: "tt5" } })); await new Promise((r) => setTimeout(r, 300)); assert.ok(!A.got.some((m) => m.t === "watching")); ok("someone removed sees and sends nothing");
assert.equal((await call("friendAdd", { token: dan.token, username: "ana" })).waiting, true);
assert.equal((await call("friendAdd", { token: ana.token, username: "@Dan" })).waiting, false);
assert.equal((await call("people", { token: dan.token })).people.find((p) => p.id === ana.me.id).friend, true); ok("friends again when both want it");

// The dashboard
D.ws.send(JSON.stringify({ t: "ping", ms: 42, v: "1.5.0" })); await new Promise((r) => setTimeout(r, 200));
look = await call("adminOverview", { token: dan.token }); const mine = look.people.find((p) => p.username === "dan"); assert.ok(mine.sessions.some((s) => s.online && s.ms === 42 && s.version === "1.5.0"));
await call("save", { token: dan.token, hidden: true }); assert.equal((await call("adminOverview", { token: dan.token })).people.find((p) => p.username === "dan").watching, null); await call("save", { token: dan.token, hidden: false }); ok("the dashboard shows who is on, and how fast");
const spare = await call("signin", { username: "ana", key: await key("ana", "b") }); const S = await live(spare.token); await call("signout", { token: spare.token }); await S.wait("bye"); assert.equal((await call("me", { token: ana.token })).status, 200); ok("signing out closes the line of that device only");

// Backup, devices, removal
const copy = await call("export", { token: ana.token }); assert.equal(copy.library.length, 2); assert.ok(!JSON.stringify(copy).includes("hash\":\"") || copy.me.pin === null);
assert.equal((await call("import", { token: bob.token, data: copy })).saved, 2); ok("backup and restore");
await call("password", { token: ana.token, key: await key("ana", "b"), next: await key("ana", "new") }); assert.equal((await call("signin", { username: "ana", key: await key("ana", "b") })).status, 403); assert.ok((await core("getUser", { authKey: auth })).error); assert.equal((await call("me", { token: ana.token })).status, 200); ok("a new password signs the other devices out");
await call("adminRemove", { token: dan.token, user: bobU.id }); assert.equal((await call("me", { token: bob.token })).status, 401); ok("removing someone removes their sessions");
let last; for (let i = 0; i < 12; i += 1) last = await call("signin", { username: "ana", key: await key("ana", `t${i}`) }); assert.equal(last.status, 429); ok("guessing passwords is slowed down");
console.log("all good"); process.exit(0);
