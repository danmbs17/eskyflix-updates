// Runs against a local server: npx wrangler dev --port 8787, then npm test. Needs an empty database.
import assert from "node:assert/strict";
const B = process.env.SERVER ?? "http://127.0.0.1:8787";
const key = async (u, p) => { const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(p), "PBKDF2", false, ["deriveBits"]); return Buffer.from(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: new TextEncoder().encode(`eskyflix:${u}`), iterations: 1000 }, k, 256)).toString("hex"); };
const call = async (name, body = {}) => { const r = await fetch(`${B}/v1/${name}`, { method: "POST", body: JSON.stringify(body) }); return { status: r.status, ...(await r.json()) }; };
const coreAll = async (name, body = {}) => (await fetch(`${B}/api/${name}`, { method: "POST", body: JSON.stringify(body) })).json();
const core = async (...a) => { const r = await coreAll(...a); const box = r?.result?.addons ? r.result : r?.addons ? r : null; if (box) box.addons = box.addons.filter((x) => x.manifest?.id !== "flix.esky.subs"); return r; };
let n = 0;
const ok = (name) => console.log(`ok ${++n} ${name}`);
const live = (token) => new Promise((done, fail) => { const ws = new WebSocket(`${B.replace("http", "ws")}/v1/live`, ["esky", token, "Mac"]); const got = []; ws.onmessage = (e) => got.push(JSON.parse(e.data)); ws.onopen = () => done({ ws, got, wait: async (t) => { for (let i = 0; i < 60; i += 1) { const m = got.find((x) => x.t === t); if (m) { got.splice(got.indexOf(m), 1); return m; } await new Promise((r) => setTimeout(r, 50)); } throw new Error(`no ${t}: ${JSON.stringify(got)}`); } }); ws.onerror = fail; });

assert.equal((await call("hello")).empty, true);
const dan = await call("join", { username: "Dan", key: await key("dan", "a"), name: "Dan", device: "Mac" });
assert.equal(dan.me.role, "admin"); ok("the first account owns the server");
assert.equal((await call("join", { username: "eve", key: await key("eve", "x"), name: "Eve" })).status, 403); ok("nobody gets in without an invite");
const { code } = await call("adminInviteNew", { token: dan.token, note: "Ana" });
const ana = await call("join", { invite: code.toLowerCase(), username: "ana", key: await key("ana", "b"), name: "Ana" });
assert.equal(ana.me.role, "friend"); ok("an invite makes an ordinary account, not an owner");
const seenBy = async (who) => (await call("people", { token: who.token })).people;
assert.deepEqual((await seenBy(ana)).map((p) => p.username), ["ana"]); assert.equal((await seenBy(dan)).find((p) => p.username === "ana").friend, false); ok("a new account starts with no friends, and sees nobody");
assert.equal((await call("send", { token: ana.token, to: dan.me.id, kind: "text", body: { text: "hi" } })).status >= 400, true);
assert.equal((await call("friendAdd", { token: ana.token, username: "dan" })).waiting, true);
assert.equal((await seenBy(dan)).find((p) => p.username === "ana").asked, true); assert.equal((await seenBy(ana)).find((p) => p.username === "dan").friend, false); ok("asking is not enough");
assert.equal((await call("friendAdd", { token: dan.token, username: "ana" })).waiting, false);
assert.equal((await seenBy(ana)).find((p) => p.username === "dan").friend, true); ok("friends once both want it");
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

// What the app's core asks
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
{
  const get = async (who) => ((await core("addonCollectionGet", { authKey: who.token })).result?.addons ?? []).map((a) => a.manifest.name), one = (name) => ({ transportUrl: `https://${name}/manifest.json`, manifest: { id: name, name }, flags: { official: false, protected: false } });
  await core("addonCollectionSet", { authKey: ana.token, addons: [one("Hers"), one("Both")] });
  const danHas = await get(dan);
  assert.equal((await call("adminAddon", { token: ana.token, addon: one("X"), everyone: true })).status, 403);
  await call("adminAddon", { token: dan.token, addon: one("Given"), everyone: true }); await call("adminAddon", { token: dan.token, addon: one("Both"), everyone: true }); await call("adminAddon", { token: dan.token, addon: one("Shelf") });
  assert.deepEqual(await get(ana), ["Hers", "Given", "Both"]); assert.deepEqual(await get(dan), danHas); ok("an add-on for everyone reaches the others, and not the owner's own list");
  await core("addonCollectionSet", { authKey: ana.token, addons: [one("Hers"), one("Given"), one("Both"), one("New")] });
  await call("adminAddon", { token: dan.token, addon: one("Given"), everyone: false }); await call("adminAddon", { token: dan.token, addon: one("Both"), everyone: false });
  assert.deepEqual(await get(ana), ["Hers", "New"]); ok("turned off, it is gone for everyone");
  for (const n of ["Given", "Both", "Shelf"]) await call("adminAddonForget", { token: dan.token, url: one(n).transportUrl });
  assert.deepEqual(await get(ana), ["Hers", "New"]); assert.equal((await call("adminAddons", { token: dan.token })).addons.length, 0); ok("and stays gone once it is forgotten");
}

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
// A night at the movies: one title is a ticket, and the winner of a vote is one too
assert.equal((await call("polls", { token: ana.token })).polls[0].winner, "tt1");
assert.equal((await call("pollNew", { token: dan.token, options: [{ id: "tt3", type: "movie", name: "Three" }] })).status, 400);
const night = await call("pollNew", { token: dan.token, name: "Estreia", at: Date.now() + 36e5, options: [{ id: "tt3", type: "series", name: "Three", video: "tt3:1:2", label: "S1 E2" }] });
{ const p = (await call("polls", { token: ana.token })).polls.find((x) => x.id === night.id); assert.equal(p.winner, "tt3"); assert.equal(p.options[0].video, "tt3:1:2"); assert.match(p.code, /^[A-Z0-9]{10}$/); assert.deepEqual(p.going.map((g) => g.yes), [1]); }
assert.equal((await call("going", { token: ana.token, poll: night.id, yes: true })).seat, 2); assert.equal((await call("going", { token: ana.token, poll: night.id, yes: false })).seat, 2);
assert.equal((await call("going", { token: ana.token, poll: poll.id, yes: true })).status, 404);
// Scenes
{ const sent = await call("send", { token: dan.token, to: ana.id ?? ana.me?.id ?? ana.user, kind: "scene", body: { title: { id: "tt1", type: "movie", name: "One" }, video: "tt1", from: 61.4, to: 5, still: "javascript:1" } }); assert.equal(sent.body?.from, 61); assert.equal(sent.body.to, 64); assert.equal(sent.body.still, undefined); }
// Easter eggs
assert.equal((await call("egg", { token: dan.token, id: "nope" })).status, 404); assert.deepEqual([(await call("egg", { token: dan.token, id: "caqui" })).found, (await call("egg", { token: dan.token, id: "caqui" })).found], [1, 1]);
{ const e = await call("eggs", { token: ana.token }); assert.equal(e.of, 32); assert.equal(e.mine.length, 0); assert.equal(e.friends.find((f) => f.n)?.n, 1); }
console.log("movie night, scenes and eggs: all good");
// Stars, scores and pictures
await call("rate", { token: dan.token, title: "tt1", n: 9 }); await call("score", { token: dan.token, n: 120 }); await call("score", { token: dan.token, n: 40 });
console.log("rates", JSON.stringify(await call("rates", { token: ana.token, titles: ["tt1"] })), "scores", JSON.stringify(await call("scores", { token: ana.token })), "art", JSON.stringify(await call("art", { token: ana.token, items: [{ id: "tt1000001", type: "movie" }] })));
// Maintenance
console.log("closed", JSON.stringify(await call("adminClosed", { token: ana.token, on: true })).slice(0, 90));
await call("adminClosed", { token: dan.token, on: true }); assert.equal((await call("me", { token: ana.token })).status, 503); assert.equal((await call("me", { token: dan.token })).status, 200); await call("adminClosed", { token: dan.token, on: false }); assert.equal((await call("me", { token: ana.token })).status, 200); ok("maintenance closes it for everybody but the owner");
assert.ok((await call("notices", { token: ana.token })).notices.some((x) => x.kind === "winner" && x.data.title.id === "tt1")); ok("movie night: one vote each, the winner is announced");
const wr = await call("wrapped", { token: dan.token }); assert.equal(wr.rows[0].seconds, 60); ok("Wrapped counts");

assert.equal((await call("adminDefaults", { token: ana.token, values: { "lay.trailers": false } })).status, 403);
await call("adminDefaults", { token: dan.token, values: { "lay.trailers": false, "set.subtitlesSize": 120 } });
assert.equal((await call("me", { token: ana.token })).standard["set.subtitlesSize"], 120); assert.equal((await call("me", { token: dan.token })).standard, undefined); ok("the owner's choices are everybody's defaults");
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

// Watching together
const roomCode = "ABCDEFGH23", id24 = async (c) => Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`esky:${c}`))).toString("hex").slice(0, 24);
const rid = await id24(roomCode);
const enter = (token, c, id, make = "") => new Promise((done, fail) => {
  const ws = new WebSocket(`${B.replace("http", "ws")}/v1/room/${id}`, ["esky", token, c, ...make ? [make] : []]), got = [], one = { ws, got, room: null, say: (m2) => ws.send(JSON.stringify(m2)) };
  one.until = async (f, name = "") => { for (let i = 0; i < 100; i += 1) { if (one.room && f(one.room)) return one.room; await new Promise((r) => setTimeout(r, 30)); } throw new Error(`room never ${name || f}: ${JSON.stringify(one.room)}`); };
  one.wait = async (t) => { for (let i = 0; i < 100; i += 1) { const x = got.find((y) => y.t === t); if (x) { got.splice(got.indexOf(x), 1); return x; } await new Promise((r) => setTimeout(r, 30)); } throw new Error(`no ${t}`); };
  ws.onmessage = (e) => { const x = JSON.parse(e.data); if (x.t === "room") one.room = x.room; got.push(x); };
  ws.onopen = () => done(one); ws.onerror = () => fail(new Error("refused"));
});
await assert.rejects(enter("0".repeat(64), roomCode, rid, "make")); await assert.rejects(enter(ana.token, "WRONGCODE2", rid)); ok("rooms are for accounts that know the code");
assert.equal((await (await enter(ana.token, roomCode, rid)).wait("gone")).t, "gone"); ok("a code alone opens no room");
const H = await enter(dan.token, roomCode, rid, "make"); await H.until((r) => r.people.length === 1);
const G = await enter(ana.token, roomCode, rid); await G.until((r) => r.people.length === 2); assert.equal(G.room.host, dan.me.id);
assert.equal(G.room.people.find((p) => p.id === ana.me.id).name, "Ana"); ok("everybody goes by the name of their account");
G.say({ t: "title", title: { id: "tt7", type: "movie", name: "Seven" }, video: "tt7" }); await G.wait("no"); assert.equal(H.room.title, null); ok("a guest can't choose what plays unless the host says so");
H.say({ t: "title", title: { id: "tt7", type: "movie", name: "Seven" }, video: "tt7", pos: 30, file: { hash: "a".repeat(40), index: 1 } });
await G.until((r) => r.title?.video === "tt7"); assert.ok(G.room.hold); assert.equal(G.room.title.file.hash, "a".repeat(40));
H.say({ t: "me", video: "tt7", ready: true, rev: H.room.rev, rtt: 40 }); await new Promise((r) => setTimeout(r, 200)); assert.ok(G.room.hold, "waits"); assert.deepEqual(H.room.hold.for, [ana.me.id]);
G.say({ t: "me", video: "tt7", ready: true, rev: G.room.rev, rtt: 90 }); await H.until((r) => !r.hold && r.want === "play"); await G.until((r) => !r.hold);
assert.equal(H.room.at, G.room.at); assert.ok(H.room.at > H.room.now); assert.equal(H.room.pos, 30); ok("nobody starts before everybody is ready, and then at the same moment");
await new Promise((r) => setTimeout(r, 400));
G.say({ t: "pause", pos: 30.4 }); await H.until((r) => r.want === "pause"); assert.equal(H.room.pos, 30.4); assert.equal(H.room.by, ana.me.id);
H.say({ t: "may", user: ana.me.id, may: { pause: false, chat: false, choose: true } }); await G.until((r) => r.people.find((p) => p.id === ana.me.id).may?.pause === false);
G.got.length = 0; G.say({ t: "play", pos: 30.4 }); assert.equal((await G.wait("no")).what, "pause"); assert.equal(H.room.want, "pause");
G.say({ t: "may", user: ana.me.id, may: { pause: true } }); G.say({ t: "kick", user: dan.me.id }); await new Promise((r) => setTimeout(r, 200)); assert.equal(H.room.people.length, 2); assert.equal(H.room.people[1].may.pause, false); ok("the host decides what each guest may do, and guests can't");
assert.equal((await call("send", { token: ana.token, room: `party:${rid}`, kind: "text", body: { text: "oi" } })).status, 403);
await call("send", { token: dan.token, room: `party:${rid}`, kind: "text", body: { text: "oi" } }); assert.equal((await G.wait("message")).message.body.text, "oi");
assert.equal((await call("messages", { token: bob.token, room: `party:${rid}` })).status, 403); ok("the room's chat follows its rules and stays inside");
H.say({ t: "play", pos: 30.4 }); await G.until((r) => r.want === "play" && !r.hold); await new Promise((r) => setTimeout(r, 300));
G.say({ t: "me", video: "tt7", ready: true, stall: true, rtt: 90 }); await H.until((r) => r.hold?.for.includes(ana.me.id)); assert.ok(H.room.pos > 30.4);
G.say({ t: "me", video: "tt7", ready: true, stall: false, rtt: 90 }); await H.until((r) => !r.hold); ok("when somebody's picture runs dry the others wait");
H.say({ t: "seek", pos: 600 }); await G.until((r) => r.hold && r.pos === 600); const rev = G.room.rev;
G.say({ t: "me", video: "tt7", ready: true, rev: rev - 1 }); H.say({ t: "me", video: "tt7", ready: true, rev }); await new Promise((r) => setTimeout(r, 200)); assert.ok(H.room.hold, "an answer from before the jump doesn't count");
G.say({ t: "me", video: "tt7", ready: true, rev }); await H.until((r) => !r.hold && r.want === "play"); ok("jumps wait for everybody too");
H.say({ t: "set", locked: true }); await G.until((r) => r.locked); assert.match((await (await enter(bob.token, roomCode, rid)).wait("gone")).why, /locked/); H.say({ t: "set", locked: false });
const K = await enter(bob.token, roomCode, rid); await K.until((r) => r.people.length === 3); H.say({ t: "kick", user: bobU.id }); await K.wait("gone"); assert.match((await (await enter(bob.token, roomCode, rid)).wait("gone")).why, /removed/); ok("locked rooms and removed guests stay that way");
H.say({ t: "clock", a: 5 }); assert.ok(Math.abs((await H.wait("clock")).b - Date.now()) < 50);
H.say({ t: "leave" }); await G.until((r) => r.host === ana.me.id && r.people.length === 1); G.say({ t: "close" }); await G.wait("gone"); ok("the room passes on to who stays");

// The calendar and the plugins
const cal = await call("calendar", { token: ana.token }); assert.match(cal.path, /^\/calendar\/[0-9a-f]{40}\.ics$/); assert.equal((await call("calendar", { token: ana.token })).path, cal.path);
const file = await fetch(B + cal.path); assert.equal(file.status, 200); assert.match(await file.text(), /^BEGIN:VCALENDAR\r\n/); assert.equal((await fetch(`${B}/calendar/${"0".repeat(40)}.ics`)).status, 404);
assert.notEqual((await call("calendar", { token: ana.token, fresh: true })).path, cal.path); assert.equal((await fetch(B + cal.path)).status, 404); ok("a calendar has a secret address that can be changed");
const plug = { name: "x.plugin.js", title: "X", version: "1", code: "console.log(1)", sig: "A".repeat(88) };
assert.equal((await call("adminPluginPush", { ...plug, token: ana.token })).status, 403); await call("adminPluginPush", { ...plug, token: dan.token }); assert.equal((await call("plugins", { token: ana.token })).plugins[0].name, "x.plugin.js"); assert.equal((await call("plugin", { token: ana.token, name: "x.plugin.js" })).code, plug.code);
await call("adminPluginOff", { token: dan.token, name: "x.plugin.js" }); assert.equal((await call("plugins", { token: ana.token })).plugins.length, 0); ok("only the owner sends plugins");
assert.equal((await call("adminPluginPush", { ...plug, name: "glass-layout.plugin.js", token: dan.token })).status, 400); ok("no plugin takes the place of the app's own parts");

// Profiles
if (process.env.FAKE) {
  const kid = (await call("find", { token: ana.token, kind: "music", q: "kid a" })).found; assert.equal(kid[0].name, "Kid A"); assert.match(kid[0].poster, /1000x1000bb/); assert.ok(kid.some((m) => m.sort === "song" && m.preview));
  const games = (await call("find", { token: ana.token, kind: "game", q: "portal" })).found; assert.deepEqual(games.map((g) => g.name), ["Portal 2", "Bloodborne"]);
  const books = (await call("find", { token: ana.token, kind: "book", q: "blood" })).found; assert.equal(books[0].by, "Cormac McCarthy"); assert.ok(books.some((m) => m.sort === "manga" && m.by === "Eiichiro Oda"));
  const song = (await call("about", { token: ana.token, key: kid[0].key, name: "Kid A" })).about; assert.equal(song.tracks[0].name, "Idioteque");
  assert.equal((await call("about", { token: ana.token, key: "game:st:620", name: "Portal 2" })).about.text.pt, 'Um jogo "novo"');
  assert.ok((await call("covers", { token: ana.token, key: kid[0].key, name: "Kid A", by: "Radiohead" })).covers.length >= 4);
  assert.equal((await call("covers", { token: ana.token, key: "book:ol:OL1W", name: "Blood Meridian", by: "Cormac McCarthy" })).covers.filter((c) => c.from === "Open Library").length, 2);
  await call("adminConfig", { token: dan.token, set: { sgdb: "abcdefgh12345678" } }); assert.equal((await call("find", { token: ana.token, kind: "game", q: "bloodborne" })).found[0].key, "game:sg:44"); assert.equal((await call("covers", { token: ana.token, key: "game:sg:44", name: "Bloodborne" })).covers.find((c) => c.from === "SteamGridDB").by, "zé");
  await call("workPut", { token: ana.token, items: [{ ...kid[0], state: "done", n: 9, fav: 1, star: 0 }, { key: "film:tt0111161", kind: "film", name: "Um Sonho de Liberdade", state: "done", auto: true }, { key: "../x", name: "no" }] });
  let card = await call("profile", { token: ana.token }); assert.equal(card.works.length, 2); assert.equal(card.works.find((w) => w.kind === "music").n, 9);
  await call("workPut", { token: ana.token, items: [{ key: kid[0].key, cover: "https://e-cdns-images.dzcdn.net/x.jpg" }, { key: kid[0].key, auto: true, name: "Outra" }] }); card = await call("profile", { token: ana.token }); const one = card.works.find((w) => w.kind === "music"); assert.equal(one.cover, "https://e-cdns-images.dzcdn.net/x.jpg"); assert.equal(one.n, 9); assert.equal(one.name, "Kid A");
  await call("profileSave", { token: ana.token, about: { bio: "oi", color: "#ff0000", sort: { film: "top", x: "y" }, hack: 1 } }); card = await call("profile", { token: dan.token, user: ana.me.id }); assert.deepEqual(card.about, { bio: "oi", color: "#ff0000", sort: { film: "top" } });
  await call("save", { token: ana.token, frame: "neon" }); assert.equal((await call("me", { token: ana.token })).frame, "neon");
  await call("workOff", { token: ana.token, keys: ["film:tt0111161"] }); assert.equal((await call("profile", { token: ana.token })).works.length, 1);
  assert.equal((await fetch(`${B}/cover?u=${encodeURIComponent("https://example.com/a.png")}`)).status, 403); ok("profiles: looking up, covers, keeping, and only from known places");
}

if (process.env.FAKE) {
  await call("adminConfig", { token: dan.token, set: { subdl: "abcdefgh12345678", wyzie: "wyzie-abcdefgh" } });
  const all2 = await coreAll("addonCollectionGet", { authKey: ana.token }), list = all2.result?.addons ?? all2.addons, mine2 = list.at(-1); assert.equal(mine2.manifest.id, "flix.esky.subs");
  const at = new URL(mine2.transportUrl).pathname.replace("manifest.json", ""); assert.equal((await (await fetch(`${B}${at}manifest.json`)).json()).resources[0], "subtitles"); assert.equal((await fetch(`${B}/s/${"0".repeat(40)}/manifest.json`)).status, 404);
  const subs = (await (await fetch(`${B}${at}subtitles/movie/tt0111161/${encodeURIComponent("filename=Film.2020.1080p.BluRay.x264-AAA.mkv&videoSize=1")}.json`)).json()).subtitles; assert.equal(subs[0].lang, "pob"); assert.match(subs[0].id, /^SubDL\|subdl\/22-2/); assert.ok(subs.some((s) => s.id.startsWith("Wyzie")));
  const text = await (await fetch(B + new URL(subs[0].url).pathname)).text(); assert.match(text, /-->/); assert.match(text, /Ol\u00e1/); ok("more subtitles, the best match first, out of a zip and in the right letters");
}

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
