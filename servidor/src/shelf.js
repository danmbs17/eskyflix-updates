// What people keep on their profiles: where films, albums, games and books are looked up, and every cover there is of them.
const AGENT = { "User-Agent": "eskyflix/2.0 (private app; eskyflix-updates.business-danylom.workers.dev)", Accept: "application/json" };
const clip = (v, n) => typeof v === "string" ? v.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&#39;/g, "'").trim().slice(0, n) : "";
const yearOf = (v) => String(v ?? "").match(/\b(1[5-9]|20)\d\d\b/)?.[0] ?? "";
const big = (url) => String(url ?? "").replace(/\/\d+x\d+bb(-\d+)?\.(jpg|png)$/, "/1000x1000bb.jpg");
const plainName = (v) => String(v ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

export function shelf(env, keys) {
  const get = async (url, options = {}) => {
    const to = env.FAKE ? `${env.FAKE}/?u=${encodeURIComponent(url)}` : url;
    const r = await fetch(to, { ...options, headers: { ...AGENT, ...options.headers }, signal: AbortSignal.timeout(9e3), cf: { cacheTtl: 86400, cacheEverything: !options.method } });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`${new URL(url).hostname} ${r.status}`);
    return r.json();
  };
  const quiet = (work) => work.catch((error) => { console.warn("shelf", error.message); return null; });
  const grids = (path) => keys.sgdb ? get(`https://www.steamgriddb.com/api/v2/${path}`, { headers: { Authorization: `Bearer ${keys.sgdb}` } }) : null;
  const tmdb = (path) => {
    if (!keys.tmdb) return null;
    const u = new URL(`https://api.themoviedb.org/3/${path}`);
    if (keys.tmdb.length < 60) u.searchParams.set("api_key", keys.tmdb);
    return get(u.href, { headers: keys.tmdb.length < 60 ? {} : { Authorization: `Bearer ${keys.tmdb}` } });
  };
  const anilist = (query, variables) => get("https://graphql.anilist.co", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ query, variables }) });
  const steamTall = (id) => `https://cdn.cloudflare.steamstatic.com/steam/apps/${id}/library_600x900_2x.jpg`;

  const find = {
    async music(q) {
      const [albums, songs] = await Promise.all(["album", "song"].map((entity) => quiet(get(`https://itunes.apple.com/search?term=${encodeURIComponent(q)}&entity=${entity}&limit=${entity === "album" ? 18 : 10}`))));
      const album = (r) => ({ key: `music:it:${r.collectionId}`, kind: "music", name: clip(r.collectionName, 160).replace(/ - (Single|EP)$/, ""), by: clip(r.artistName, 120), year: yearOf(r.releaseDate), poster: big(r.artworkUrl100), genres: [r.primaryGenreName].filter(Boolean), sort: "album" });
      const song = (r) => ({ key: `music:is:${r.trackId}`, kind: "music", name: clip(r.trackName, 160), by: clip(r.artistName, 120), year: yearOf(r.releaseDate), poster: big(r.artworkUrl100), genres: [r.primaryGenreName].filter(Boolean), sort: "song", preview: r.previewUrl });
      const a = (albums?.results ?? []).filter((r) => r.collectionId && r.artworkUrl100).map(album), s = (songs?.results ?? []).filter((r) => r.trackId && r.artworkUrl100).map(song);
      if (a.length || s.length) return [...a.slice(0, 12), ...s.slice(0, 8), ...a.slice(12)];
      const d = await get(`https://api.deezer.com/search/album?q=${encodeURIComponent(q)}&limit=20`);
      return (d?.data ?? []).map((r) => ({ key: `music:dz:${r.id}`, kind: "music", name: clip(r.title, 160), by: clip(r.artist?.name, 120), year: "", poster: r.cover_xl, genres: [], sort: "album" }));
    },
    async game(q) {
      const [grid, steam, wiki] = await Promise.all([quiet(Promise.resolve(grids(`search/autocomplete/${encodeURIComponent(q)}`))), quiet(get(`https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(q)}&l=english&cc=US`)), quiet(get(`https://en.wikipedia.org/w/api.php?action=query&format=json&formatversion=2&generator=search&gsrsearch=${encodeURIComponent(`${q} video game`)}&gsrlimit=8&prop=pageimages|description&piprop=thumbnail&pithumbsize=600&pilicense=any`))]);
      const out = [], had = new Set(), put = (one) => { const k = plainName(one.name); if (k && !had.has(k)) { had.add(k); out.push(one); } };
      const art = (grid?.data ?? []).slice(0, 12), covers = await Promise.all(art.map((g) => quiet(grids(`grids/game/${g.id}?dimensions=600x900&types=static&limit=1`))));
      art.forEach((g, i) => { const c = covers[i]?.data?.[0]; if (c) put({ key: `game:sg:${g.id}`, kind: "game", name: clip(g.name, 160), by: "", year: g.release_date ? String(new Date(g.release_date * 1000).getUTCFullYear()) : "", poster: c.url, genres: [] }); });
      for (const g of steam?.items ?? []) if (g.type !== "sub" && !/\b(soundtrack|dlc|demo|artbook|season pass)\b/i.test(g.name)) put({ key: `game:st:${g.id}`, kind: "game", name: clip(g.name, 160), by: "", year: "", poster: steamTall(g.id), wide: `https://cdn.cloudflare.steamstatic.com/steam/apps/${g.id}/header.jpg`, genres: [] });
      for (const p of wiki?.query?.pages ?? []) if (/\b(video )?game\b/i.test(p.description ?? "") && !/series|franchise|developer|character/i.test(p.description) && p.thumbnail) put({ key: `game:wp:${p.pageid}`, kind: "game", name: clip(p.title.replace(/ \(.*game\)$/, ""), 160), by: "", year: yearOf(p.description), poster: p.thumbnail.source, genres: [] });
      return out.slice(0, 24);
    },
    async book(q) {
      const [books, manga] = await Promise.all([
        quiet(get(`https://openlibrary.org/search.json?q=${encodeURIComponent(q)}&limit=16&fields=key,title,author_name,first_publish_year,cover_i,language,subject`)),
        quiet(anilist("query($q:String){Page(perPage:10){media(search:$q,type:MANGA,isAdult:false){id idMal title{romaji english} startDate{year} coverImage{extraLarge} genres countryOfOrigin format staff(perPage:3){edges{role node{name{full}}}}}}}", { q }))
      ]);
      const fromBooks = (books?.docs ?? []).filter((d) => d.cover_i).map((d) => ({ key: `book:ol:${d.key.split("/").pop()}`, kind: "book", name: clip(d.title, 160), by: clip(d.author_name?.[0], 120), year: String(d.first_publish_year ?? ""), poster: `https://covers.openlibrary.org/b/id/${d.cover_i}-L.jpg`, genres: genresOf(d.subject), lang: d.language?.length === 1 ? d.language[0] : d.language?.includes("eng") ? "eng" : d.language?.[0], real: /nonfiction|non-fiction|biograph|history|essays|philosophy|science\b/i.test((d.subject ?? []).slice(0, 25).join(" ")) && !/\bfiction\b/i.test((d.subject ?? []).slice(0, 25).join(" ").replace(/non-?fiction/gi, "")), sort: "book" }));
      const fromManga = (manga?.data?.Page?.media ?? []).map((m) => ({ key: `book:al:${m.id}`, kind: "book", name: clip(m.title.english || m.title.romaji, 160), by: clip(m.staff?.edges?.find((e) => /story|original creator/i.test(e.role))?.node?.name?.full ?? m.staff?.edges?.[0]?.node?.name?.full, 120), year: String(m.startDate?.year ?? ""), poster: m.coverImage?.extraLarge, genres: (m.genres ?? []).slice(0, 4), lang: { JP: "jpn", KR: "kor", CN: "chi" }[m.countryOfOrigin], sort: m.format === "NOVEL" ? "book" : "manga" }));
      const near = (one) => { const a = plainName(one.name), b = plainName(q); return a === b ? 0 : a.startsWith(b) ? 1 : a.includes(b) ? 2 : 3; };
      const out = [];
      for (let i = 0; i < 16; i += 1) out.push(fromBooks[i], fromManga[i]);
      return out.filter(Boolean).sort((a, b) => near(a) - near(b)).slice(0, 24);
    }
  };
  const genresOf = (subjects = []) => {
    const known = ["Fantasy", "Science fiction", "Horror", "Romance", "Mystery", "Thriller", "Poetry", "Philosophy", "Psychology", "Biography", "History", "Classics", "Young adult", "Children", "Humor", "Drama", "Crime", "Adventure", "Religion", "Politics", "Art", "Comics"];
    const all = subjects.slice(0, 40).join("|").toLowerCase();
    return known.filter((g) => all.includes(g.toLowerCase())).slice(0, 4);
  };

  /** What its page says about it. */
  const more = {
    async music(at, id) {
      if (at === "dz") { const a = await get(`https://api.deezer.com/album/${id}`); return a && { genres: (a.genres?.data ?? []).map((g) => g.name).slice(0, 3), year: yearOf(a.release_date), label: a.label, tracks: (a.tracks?.data ?? []).map((t) => ({ name: clip(t.title, 160), seconds: t.duration, preview: t.preview })) }; }
      const r = await get(`https://itunes.apple.com/lookup?id=${id}&entity=song&limit=60`), all = r?.results ?? [], album = all.find((x) => x.wrapperType === "collection") ?? all[0];
      if (!album) return null;
      return { genres: [album.primaryGenreName].filter(Boolean), year: yearOf(album.releaseDate), label: clip(album.copyright, 120), album: at === "is" ? clip(album.collectionName, 160) : undefined, tracks: all.filter((x) => x.wrapperType === "track" && x.previewUrl).map((t) => ({ name: clip(t.trackName, 160), seconds: Math.round((t.trackTimeMillis ?? 0) / 1000), preview: t.previewUrl })) };
    },
    async game(at, id, name) {
      if (at !== "st") { const s = await get(`https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(name)}&l=english&cc=US`), same = s?.items?.find((g) => plainName(g.name) === plainName(name)); if (same) { id = same.id; at = "st"; } }
      if (at === "st") {
        const d = (await get(`https://store.steampowered.com/api/appdetails?appids=${id}&l=brazilian`))?.[id]?.data, en = (await quiet(get(`https://store.steampowered.com/api/appdetails?appids=${id}&l=english&filters=basic,genres`)))?.[id]?.data;
        if (d) return { text: { pt: clip(d.short_description, 1200), en: clip(en?.short_description ?? d.short_description, 1200) }, genres: (en?.genres ?? d.genres ?? []).map((g) => g.description).slice(0, 4), by: clip(d.developers?.[0], 120), year: yearOf(d.release_date?.date), wide: d.background_raw ?? d.header_image, shots: (d.screenshots ?? []).slice(0, 8).map((s) => s.path_full) };
      }
      const page = (await get(`https://en.wikipedia.org/w/api.php?action=query&format=json&formatversion=2&${at === "wp" ? `pageids=${id}` : `generator=search&gsrsearch=${encodeURIComponent(`${name} video game`)}&gsrlimit=1`}&prop=extracts|description&exintro=1&explaintext=1`))?.query?.pages?.[0];
      return page ? { text: { en: clip(page.extract, 1200) }, year: yearOf(page.description) } : null;
    },
    async book(at, id) {
      if (at === "al") { const m = (await anilist("query($id:Int){Media(id:$id){description(asHtml:false) genres volumes chapters startDate{year} bannerImage averageScore}}", { id: Number(id) }))?.data?.Media; return m && { text: { en: clip(m.description, 1400) }, genres: (m.genres ?? []).slice(0, 4), year: String(m.startDate?.year ?? ""), wide: m.bannerImage, volumes: m.volumes }; }
      const w = await get(`https://openlibrary.org/works/${id}.json`);
      return w && { text: { en: clip(typeof w.description === "string" ? w.description : w.description?.value, 1400) }, genres: genresOf(w.subjects) };
    }
  };

  /** Every cover of it, the best liked first, and where each came from. */
  const covers = {
    async film(id, type) {
      const series = type === "series";
      const fromTmdb = async () => {
        const found = await tmdb(`find/${id}?external_source=imdb_id`), number = (series ? found?.tv_results : found?.movie_results)?.[0]?.id;
        if (!number) return [];
        const [all, links] = await Promise.all([tmdb(`${series ? "tv" : "movie"}/${number}/images`), series && keys.fanart ? quiet(tmdb(`tv/${number}/external_ids`)) : null]);
        const list = (all?.posters ?? []).sort((a, b) => b.vote_average * Math.log2(2 + b.vote_count) - a.vote_average * Math.log2(2 + a.vote_count)).slice(0, 80).map((p) => ({ url: `https://image.tmdb.org/t/p/w780${p.file_path}`, thumb: `https://image.tmdb.org/t/p/w342${p.file_path}`, from: "TMDB", lang: p.iso_639_1 ?? "" }));
        return [...list, ...links?.tvdb_id ? await fanart(links.tvdb_id, true) : []];
      };
      const fanart = async (key, tv) => { if (!keys.fanart) return []; const f = await get(`https://webservice.fanart.tv/v3/${tv ? "tv" : "movies"}/${key}?api_key=${keys.fanart}`); return (tv ? f?.tvposter : f?.movieposter ?? []).slice(0, 40).map((p) => ({ url: p.url, thumb: p.url.replace("/fanart/", "/preview/"), from: "Fanart.tv", lang: p.lang === "00" ? "" : p.lang })); };
      const maze = async () => { if (!series) return []; const show = await get(`https://api.tvmaze.com/lookup/shows?imdb=${id}`), all = show && await get(`https://api.tvmaze.com/shows/${show.id}/images`); return (all ?? []).filter((i) => i.type === "poster").slice(0, 30).map((i) => ({ url: i.resolutions.original.url, thumb: i.resolutions.medium?.url ?? i.resolutions.original.url, from: "TVmaze", lang: "" })); };
      return (await Promise.all([fromTmdb(), series ? [] : fanart(id, false), maze()].map((w) => quiet(Promise.resolve(w))))).flatMap((l) => l ?? []);
    },
    async music(key, name, by) {
      const q = `${name} ${by}`.trim(), same = (a) => plainName(a).includes(plainName(name).split(" ").slice(0, 3).join(" "));
      const archive = async () => {
        const quote = (v) => `"${String(v).replace(/["\\]/g, " ")}"`, r = await get(`https://musicbrainz.org/ws/2/release-group/?query=${encodeURIComponent(`releasegroup:${quote(name)}${by ? ` AND artist:${quote(by)}` : ""}`)}&fmt=json&limit=3`);
        const sets = await Promise.all((r?.["release-groups"] ?? []).filter((g) => g.score > 80).slice(0, 2).map(async (g) => {
          const one = await quiet(get(`https://coverartarchive.org/release-group/${g.id}`)), list = await quiet(get(`https://musicbrainz.org/ws/2/release?release-group=${g.id}&fmt=json&limit=40`));
          const others = (list?.releases ?? []).filter((x) => x["cover-art-archive"]?.front).slice(0, 18).map((x) => ({ url: `https://coverartarchive.org/release/${x.id}/front-1200`, thumb: `https://coverartarchive.org/release/${x.id}/front-500`, from: "Cover Art Archive", lang: "" }));
          return [...(one?.images ?? []).slice(0, 12).map((i) => ({ url: (i.thumbnails?.["1200"] ?? i.image).replace("http:", "https:"), thumb: (i.thumbnails?.["500"] ?? i.thumbnails?.large ?? i.image).replace("http:", "https:"), from: "Cover Art Archive", lang: "" })), ...others];
        }));
        return sets.flat();
      };
      const itunes = async () => ((await get(`https://itunes.apple.com/search?term=${encodeURIComponent(q)}&entity=album&limit=25`))?.results ?? []).filter((r) => r.artworkUrl100 && same(r.collectionName)).map((r) => ({ url: big(r.artworkUrl100), thumb: big(r.artworkUrl100).replace("1000x1000", "400x400"), from: "Apple Music", lang: "" }));
      const deezer = async () => ((await get(`https://api.deezer.com/search/album?q=${encodeURIComponent(q)}&limit=25`))?.data ?? []).filter((r) => r.cover_xl && same(r.title)).map((r) => ({ url: r.cover_xl, thumb: r.cover_big, from: "Deezer", lang: "" }));
      return (await Promise.all([itunes(), deezer(), archive()].map(quiet))).flatMap((l) => l ?? []);
    },
    async game(at, id, name) {
      const steam = at === "st" ? id : (await quiet(get(`https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(name)}&l=english&cc=US`)))?.items?.find((g) => plainName(g.name) === plainName(name))?.id;
      const sgdb = async () => {
        if (!keys.sgdb) return [];
        let number = at === "sg" ? id : null;
        if (!number && steam) number = (await quiet(grids(`games/steam/${steam}`)))?.data?.id;
        if (!number) number = (await grids(`search/autocomplete/${encodeURIComponent(name)}`))?.data?.[0]?.id;
        if (!number) return [];
        const pages = await Promise.all([0, 1].map((page) => quiet(grids(`grids/game/${number}?dimensions=600x900,660x930,342x482&types=static&nsfw=false&limit=50&page=${page}`))));
        return pages.flatMap((p) => p?.data ?? []).map((g) => ({ url: g.url, thumb: g.thumb ?? g.url, from: "SteamGridDB", lang: g.language ?? "", by: clip(g.author?.name, 40) }));
      };
      const wiki = async () => (await get(`https://en.wikipedia.org/w/api.php?action=query&format=json&formatversion=2&generator=search&gsrsearch=${encodeURIComponent(`${name} video game`)}&gsrlimit=4&prop=pageimages|description&piprop=thumbnail&pithumbsize=800&pilicense=any`))?.query?.pages?.filter((p) => p.thumbnail && /game/i.test(p.description ?? "") && plainName(p.title).includes(plainName(name))).map((p) => ({ url: p.thumbnail.source, thumb: p.thumbnail.source, from: "Wikipedia", lang: "" })) ?? [];
      const own = steam ? [{ url: steamTall(steam), thumb: steamTall(steam).replace("_2x", ""), from: "Steam", lang: "" }] : [];
      return [...own, ...(await Promise.all([sgdb(), wiki()].map(quiet))).flatMap((l) => l ?? [])];
    },
    async book(at, id, name, by) {
      if (at === "al") {
        const m = (await anilist("query($id:Int){Media(id:$id){idMal coverImage{extraLarge} title{romaji english}}}", { id: Number(id) }))?.data?.Media;
        const [mal, kitsu] = await Promise.all([m?.idMal ? quiet(get(`https://api.jikan.moe/v4/manga/${m.idMal}/pictures`)) : null, quiet(get(`https://kitsu.io/api/edge/manga?filter[text]=${encodeURIComponent(m?.title?.romaji ?? name)}&page[limit]=4`))]);
        return [...m?.coverImage?.extraLarge ? [{ url: m.coverImage.extraLarge, thumb: m.coverImage.extraLarge, from: "AniList", lang: "" }] : [], ...(mal?.data ?? []).map((p) => ({ url: p.jpg?.large_image_url, thumb: p.jpg?.image_url, from: "MyAnimeList", lang: "" })), ...(kitsu?.data ?? []).filter((k) => plainName(Object.values(k.attributes?.titles ?? {}).join(" ")).includes(plainName(name).split(" ")[0])).map((k) => ({ url: k.attributes?.posterImage?.original, thumb: k.attributes?.posterImage?.small, from: "Kitsu", lang: "" })), ...await quiet(google(name, by)) ?? []].filter((c) => c.url);
      }
      const editions = async () => { const r = await get(`https://openlibrary.org/works/${id}/editions.json?limit=200`), had = new Set(), out = []; for (const e of r?.entries ?? []) for (const c of e.covers ?? []) if (c > 0 && !had.has(c)) { had.add(c); out.push({ url: `https://covers.openlibrary.org/b/id/${c}-L.jpg`, thumb: `https://covers.openlibrary.org/b/id/${c}-M.jpg`, from: "Open Library", lang: (e.languages?.[0]?.key ?? "").split("/").pop() }); } return out.slice(0, 90); };
      return (await Promise.all([editions(), google(name, by)].map(quiet))).flatMap((l) => l ?? []);
    }
  };
  const google = async (name, by) => ((await get(`https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(`intitle:${name}${by ? ` inauthor:${by}` : ""}`)}&maxResults=30&printType=books`))?.items ?? []).filter((b) => b.volumeInfo?.imageLinks?.thumbnail && plainName(b.volumeInfo.title).includes(plainName(name).split(" ").slice(0, 2).join(" "))).map((b) => ({ url: `https://books.google.com/books/content?id=${b.id}&printsec=frontcover&img=1&zoom=3`, thumb: b.volumeInfo.imageLinks.thumbnail.replace("http:", "https:").replace("&edge=curl", ""), from: "Google Books", lang: b.volumeInfo.language ?? "" }));
  return { find, more, covers };
}

/** Pictures may pass through here for the card that is saved as an image. Only from where covers come. */
const HOSTS = /(^|\.)(image\.tmdb\.org|metahub\.space|fanart\.tv|tvmaze\.com|mzstatic\.com|dzcdn\.net|deezer\.com|coverartarchive\.org|archive\.org|steamstatic\.com|steamgriddb\.com|wikimedia\.org|openlibrary\.org|books\.google\.com|anilist\.co|myanimelist\.net|kitsu\.io|kitsu\.app)$/;
export async function pass(address, cors) {
  let u;
  try { u = new URL(address); } catch { return new Response("No", { status: 400, headers: cors }); }
  for (let hop = 0; hop < 4; hop += 1) {
    if (u.protocol !== "https:" || !HOSTS.test(u.hostname)) return new Response("No", { status: 403, headers: cors });
    const r = await fetch(u, { redirect: "manual", headers: { "User-Agent": AGENT["User-Agent"] }, cf: { cacheTtl: 604800, cacheEverything: true } });
    if (r.status >= 300 && r.status < 400 && r.headers.get("Location")) { u = new URL(r.headers.get("Location"), u); if (u.protocol === "http:") u.protocol = "https:"; continue; }
    if (!r.ok || !/^image\/(jpeg|png|webp)/.test(r.headers.get("Content-Type") ?? "") || Number(r.headers.get("Content-Length") ?? 0) > 9e6) return new Response("No", { status: 404, headers: cors });
    return new Response(r.body, { headers: { ...cors, "Content-Type": r.headers.get("Content-Type"), "Cache-Control": "public, max-age=604800", "X-Content-Type-Options": "nosniff" } });
  }
  return new Response("No", { status: 404, headers: cors });
}
