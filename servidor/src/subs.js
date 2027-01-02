// More places with subtitles. What is found goes to the app the way any source's answers do.
const LANGS = { BR_PT: "pob", "PT-BR": "pob", PB: "pob", POB: "pob", PT: "por", EN: "eng", ES: "spa", JA: "jpn", FR: "fre" };
const langOf = (v) => LANGS[String(v ?? "").toUpperCase().replace(" ", "_")] ?? null;
const words = (v) => new Set(String(v ?? "").toLowerCase().replace(/\.(srt|mkv|mp4|avi|ass)$/g, "").split(/[^a-z0-9]+/).filter((w) => w.length > 1));
/** How much two names of files have in common: the same cut has the same times. */
export function likeness(a, b) {
  const x = words(a), y = words(b);
  if (!x.size || !y.size) return 0;
  let n = 0;
  for (const w of x) if (y.has(w)) n += /^(bluray|web|webrip|webdl|hdtv|remux|dvdrip|x26[45]|h26[45]|hevc|amzn|nf|dsnp|hmax|proper|extended|uncut|imax|\d{3,4}p)$/.test(w) ? 2 : 1;
  return n / Math.sqrt(x.size * y.size);
}
export function subsFrom(env, keys) {
  const get = async (url, options = {}) => {
    const r = await fetch(env.FAKE ? `${env.FAKE}/?u=${encodeURIComponent(url)}` : url, { ...options, headers: { "User-Agent": "eskyflix v2.0", Accept: "application/json", ...options.headers }, signal: AbortSignal.timeout(9e3) });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`${new URL(url).hostname} ${r.status}`);
    return r.json();
  };
  const quiet = (name, work) => work.catch((error) => { console.warn("subs", name, error.message); return []; });
  return {
    async find(type, imdb, season, episode, tvdb) {
      const show = season != null, all = [];
      if (keys.subdl) all.push(quiet("subdl", (async () => {
        const u = new URL("https://api.subdl.com/api/v1/subtitles");
        for (const [k, v] of Object.entries({ api_key: keys.subdl, imdb_id: imdb, type: show ? "tv" : "movie", ...show ? { season_number: season, episode_number: episode } : {}, languages: "BR_PT,PT,EN", subs_per_page: 30 })) u.searchParams.set(k, v);
        const got = await get(u.href);
        return (got?.subtitles ?? []).filter((s) => /^\/subtitle\/[\w.-]+\.zip$/.test(s.url ?? "")).map((s) => ({ from: "SubDL", lang: langOf(s.language ?? s.lang), name: s.release_name || s.name || "", file: `subdl/${s.url.slice(10, -4)}${show ? `/${season}x${episode}` : ""}` }));
      })()));
      if (keys.wyzie) all.push(quiet("wyzie", (async () => {
        const u = new URL("https://sub.wyzie.io/search");
        for (const [k, v] of Object.entries({ id: imdb, ...show ? { season, episode } : {}, language: "pb,pt,en", key: keys.wyzie })) u.searchParams.set(k, v);
        const got = await get(u.href);
        return (Array.isArray(got) ? got : []).filter((s) => /^https:\/\/[\w.-]*wyzie\.(io|ru)\//.test(s.url ?? "")).map((s) => ({ from: "Wyzie", lang: /brazil/i.test(s.display ?? "") ? "pob" : langOf(s.language), name: s.release ?? s.fileName ?? s.media ?? "", link: s.url }));
      })()));
      if (show && tvdb) all.push(quiet("gestdown", (async () => {
        const found = await get(`https://api.gestdown.info/shows/external/tvdb/${tvdb}`), id = found?.shows?.[0]?.id;
        if (!id) return [];
        return (await Promise.all([["Portuguese (Brazilian)", "pob"], ["Portuguese", "por"], ["English", "eng"]].map(async ([name, lang]) => ((await get(`https://api.gestdown.info/subtitles/get/${id}/${season}/${episode}/${encodeURIComponent(name)}`))?.matchingSubtitles ?? []).filter((s) => s.completed !== false && /^\/subtitles\/download\/[\w-]+$/.test(s.downloadUri ?? "")).map((s) => ({ from: "Addic7ed", lang, name: s.version ?? "", link: `https://api.gestdown.info${s.downloadUri}` }))))).flat();
      })()));
      return (await Promise.all(all)).flat().filter((s) => s.lang);
    },
    /** The text itself, out of whatever it came in, as UTF-8. */
    async text(link) {
      const r = await fetch(env.FAKE ? `${env.FAKE}/?u=${encodeURIComponent(link)}` : link, { headers: { "User-Agent": "eskyflix v2.0" }, signal: AbortSignal.timeout(15e3) });
      if (!r.ok) throw new Error(`${new URL(link).hostname} ${r.status}`);
      const data = new Uint8Array(await r.arrayBuffer());
      if (data.byteLength > 1.2e7) throw new Error("too big");
      return data;
    }
  };
}
/** Reads a ZIP: what is in it, and then only the one that is wanted. */
export async function unzip(data, pick) {
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength), names = [];
  let end = data.length - 22;
  while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end -= 1;
  if (end < 0) throw new Error("not a zip");
  let at = v.getUint32(end + 16, true);
  for (let n = v.getUint16(end + 10, true); n > 0 && v.getUint32(at, true) === 0x02014b50; n -= 1) {
    const size = v.getUint16(at + 28, true);
    names.push({ name: new TextDecoder().decode(data.subarray(at + 46, at + 46 + size)), how: v.getUint16(at + 10, true), packed: v.getUint32(at + 20, true), full: v.getUint32(at + 24, true), from: v.getUint32(at + 42, true) });
    at += 46 + size + v.getUint16(at + 30, true) + v.getUint16(at + 32, true);
  }
  const one = pick(names.filter((f) => /\.(srt|vtt|ass|ssa|sub)$/i.test(f.name) && f.full > 20 && f.full < 6e6 && !/__MACOSX/.test(f.name)));
  if (!one) throw new Error("nothing in it");
  const start = one.from + 30 + v.getUint16(one.from + 26, true) + v.getUint16(one.from + 28, true), raw = data.subarray(start, start + one.packed);
  return { name: one.name, data: one.how === 0 ? raw : new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer()) };
}
export const readable = (data) => {
  if (data[0] === 0xff && data[1] === 0xfe) return new TextDecoder("utf-16le").decode(data);
  if (data[0] === 0xfe && data[1] === 0xff) return new TextDecoder("utf-16be").decode(data);
  try { return new TextDecoder("utf-8", { fatal: true }).decode(data); } catch { return new TextDecoder("windows-1252").decode(data); }
};
export const ofEpisode = (season, episode) => (files) => season == null ? files.sort((a, b) => b.full - a.full)[0] : files.find((f) => new RegExp(`s0*${season}[ ._-]*e0*${episode}(?!\\d)|(?<!\\d)0*${season}x0*${episode}(?!\\d)`, "i").test(f.name)) ?? (files.length === 1 ? files[0] : null);
