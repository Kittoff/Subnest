// Script injecté sur youtube.com : il parle à YouTube avec votre session
// (lecture des abonnements, abonnement / désabonnement, recherche de chaînes,
// synchronisation automatique, diagnostic). Utilise logDiag, mergeSync, loadData,
// loadSettings (common.js, chargé avant).
(() => {
  "use strict";
  if (window.__ytAbosLoaded) return;
  window.__ytAbosLoaded = true;

  const api = globalThis.browser ?? globalThis.chrome;
  const ORIGIN = "https://www.youtube.com";
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // Firefox : content.fetch envoie la requête "comme la page" (bonne origine).
  function pageFetch(url, init = {}) {
    if (typeof content !== "undefined" && content && typeof content.fetch === "function") {
      const i = typeof cloneInto === "function" ? cloneInto(init, window) : init;
      return content.fetch(url, i);
    }
    return fetch(url, init);
  }

  const pick = (s, re) => {
    const m = s.match(re);
    return m ? m[1] : null;
  };

  const text = (t) => {
    if (!t) return "";
    if (typeof t === "string") return t;
    if (t.simpleText) return t.simpleText;
    if (Array.isArray(t.runs)) return t.runs.map((r) => r.text).join("");
    if (t.content) return t.content;
    return "";
  };

  function decodeEntities(s) {
    if (!s) return "";
    return new DOMParser().parseFromString(s, "text/html").documentElement.textContent || "";
  }

  function getCookie(name) {
    const esc = name.replace(/[$()*+.?[\\\]^{|}]/g, "\\$&");
    const m = document.cookie.match(new RegExp("(?:^|;\\s*)" + esc + "=([^;]*)"));
    return m ? decodeURIComponent(m[1]) : null;
  }

  async function sha1Hex(s) {
    const buf = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(s));
    return [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, "0")).join("");
  }

  async function authHeader() {
    const ts = Math.floor(Date.now() / 1000);
    const pairs = [
      ["SAPISIDHASH", getCookie("SAPISID") || getCookie("__Secure-3PAPISID")],
      ["SAPISID1PHASH", getCookie("__Secure-1PAPISID")],
      ["SAPISID3PHASH", getCookie("__Secure-3PAPISID")],
    ];
    const parts = [];
    for (const [label, val] of pairs) {
      if (val) parts.push(`${label} ${ts}_${await sha1Hex(`${ts} ${val} ${ORIGIN}`)}`);
    }
    return parts.join(" ");
  }

  // ---------- Configuration YouTube (clé, version du client…) ----------
  let cfgCache = null;

  async function loadPage(path) {
    const r = await pageFetch(ORIGIN + path, { credentials: "include" });
    if (!r.ok) throw new Error(tr("ytReplied", r.status));
    const html = await r.text();
    const cfg = {
      apiKey: pick(html, /"INNERTUBE_API_KEY":"([^"]+)"/),
      clientVersion: pick(html, /"INNERTUBE_CLIENT_VERSION":"([^"]+)"/) || "2.20251201.00.00",
      hl: pick(html, /"HL":"([^"]+)"/) || UI_LANG.split("-")[0],
      gl: pick(html, /"GL":"([^"]+)"/) || "FR",
      visitorData: pick(html, /"VISITOR_DATA":"([^"]+)"/),
      sessionIndex: pick(html, /"SESSION_INDEX":"?(\d+)"?/) || "0",
      pageId: pick(html, /"DELEGATED_SESSION_ID":"([^"]+)"/),
      loggedIn: /"LOGGED_IN":true/.test(html),
    };
    cfgCache = cfg;
    let initial = null;
    const m =
      html.match(/var ytInitialData\s*=\s*(\{.+?\});\s*<\/script>/s) ||
      html.match(/window\["ytInitialData"\]\s*=\s*(\{.+?\});/s);
    if (m) {
      try {
        initial = JSON.parse(m[1]);
      } catch (_) {
        initial = null;
      }
    }
    return { cfg, html, initial };
  }

  async function innertube(endpoint, body) {
    const cfg = cfgCache || (await loadPage("/")).cfg;
    const headers = {
      "Content-Type": "application/json",
      "X-Youtube-Client-Name": "1",
      "X-Youtube-Client-Version": cfg.clientVersion,
      "X-Origin": ORIGIN,
      "X-Goog-AuthUser": cfg.sessionIndex,
    };
    if (cfg.pageId) headers["X-Goog-PageId"] = cfg.pageId;
    if (cfg.visitorData) headers["X-Goog-Visitor-Id"] = cfg.visitorData;
    const auth = await authHeader();
    if (auth) headers.Authorization = auth;
    const context = {
      client: { clientName: "WEB", clientVersion: cfg.clientVersion, hl: cfg.hl, gl: cfg.gl },
    };
    if (cfg.visitorData) context.client.visitorData = cfg.visitorData;
    const url =
      `${ORIGIN}/youtubei/v1/${endpoint}?prettyPrint=false` + (cfg.apiKey ? `&key=${cfg.apiKey}` : "");
    const r = await pageFetch(url, {
      method: "POST",
      credentials: "include",
      headers,
      body: JSON.stringify({ context, ...body }),
    });
    const raw = await r.text();
    let json = null;
    try {
      json = JSON.parse(raw);
    } catch (_) {
      json = null;
    }
    if (!r.ok) {
      const err = new Error((json && json.error && json.error.message) || tr("ytError", r.status));
      err.status = r.status;
      throw err;
    }
    return json;
  }

  // ---------- Lecture des abonnements ----------
  function parseChannel(v) {
    const thumbs = (v.thumbnail && v.thumbnail.thumbnails) || [];
    let thumb = thumbs.length ? thumbs[thumbs.length - 1].url : "";
    if (thumb.startsWith("//")) thumb = "https:" + thumb;
    const base =
      (v.navigationEndpoint &&
        v.navigationEndpoint.browseEndpoint &&
        v.navigationEndpoint.browseEndpoint.canonicalBaseUrl) ||
      "";
    let handle = base.startsWith("/@") ? decodeURIComponent(base.slice(1)) : "";
    if (!handle) {
      const alt = text(v.subscriberCountText);
      if (alt.startsWith("@")) handle = alt;
    }
    return { id: v.channelId, title: text(v.title), handle, thumb, description: text(v.descriptionSnippet).slice(0, 400) };
  }

  function collect(node, out) {
    if (Array.isArray(node)) {
      for (const x of node) collect(x, out);
      return;
    }
    if (!node || typeof node !== "object") return;
    for (const k of Object.keys(node)) {
      const v = node[k];
      if ((k === "channelRenderer" || k === "gridChannelRenderer") && v && v.channelId) {
        out.channels.push(parseChannel(v));
      } else if (k === "continuationCommand" && v && v.token) {
        out.tokens.push(v.token);
      } else if (k === "nextContinuationData" && v && v.continuation) {
        out.tokens.push(v.continuation);
      } else {
        collect(v, out);
      }
    }
  }

  async function syncSubscriptions() {
    const { cfg, initial } = await loadPage("/feed/channels");
    if (!cfg.loggedIn) throw new Error(tr("notLoggedIn"));
    if (!initial) {
      logDiag("synchro", "ytInitialData introuvable sur /feed/channels (YouTube a peut-être changé sa page).");
      throw new Error(tr("cantReadSubsPage"));
    }
    const map = new Map();
    const first = { channels: [], tokens: [] };
    collect(initial, first);
    first.channels.forEach((c) => map.set(c.id, c));
    const queue = first.tokens.slice();
    const seen = new Set();
    let pages = 0;
    while (queue.length && pages < 400) {
      const tok = queue.shift();
      if (seen.has(tok)) continue;
      seen.add(tok);
      pages++;
      const json = await innertube("browse", { continuation: tok });
      const o = { channels: [], tokens: [] };
      collect(json, o);
      o.channels.forEach((c) => map.set(c.id, c));
      queue.push(...o.tokens);
      await sleep(150);
    }
    logDiag("synchro", `${map.size} chaîne(s) lue(s) en ${pages + 1} page(s).`);
    if (!map.size) logDiag("synchro", "Aucune chaîne trouvée : la structure de la page a peut-être changé (aucun channelRenderer).");
    return { channels: [...map.values()] };
  }

  // ---------- Trouver l'ID d'une chaîne à partir d'un @pseudo ou d'une URL ----------
  async function resolveOne(input) {
    const s = String(input || "").trim();
    if (/^UC[\w-]{22}$/.test(s)) return { id: s };
    let path;
    try {
      const u = new URL(/^https?:\/\//.test(s) ? s : `${ORIGIN}/${s.replace(/^\//, "")}`);
      if (!/(^|\.)youtube\.com$/.test(u.hostname)) return null;
      path = u.pathname;
    } catch (_) {
      return null;
    }
    const idm = path.match(/\/channel\/(UC[\w-]{22})/);
    if (idm) return { id: idm[1] };
    const r = await pageFetch(ORIGIN + path, { credentials: "include" });
    if (!r.ok) return null;
    const html = await r.text();
    const id =
      pick(html, /<link rel="canonical" href="https:\/\/www\.youtube\.com\/channel\/(UC[\w-]{22})"/) ||
      pick(html, /"externalId":"(UC[\w-]{22})"/) ||
      pick(html, /"channelId":"(UC[\w-]{22})"/);
    if (!id) return null;
    return {
      id,
      title: decodeEntities(pick(html, /<meta property="og:title" content="([^"]*)"/) || ""),
      thumb: pick(html, /<meta property="og:image" content="([^"]*)"/) || "",
      handle: path.startsWith("/@") ? decodeURIComponent(path.slice(1).split("/")[0]) : "",
    };
  }

  async function resolveMany(inputs) {
    const results = [];
    for (const input of inputs) {
      let res = null;
      try {
        res = await resolveOne(input);
      } catch (_) {
        res = null;
      }
      results.push({ input, ...(res || {}), ok: !!res });
      await sleep(300);
    }
    return { results };
  }

  // ---------- Abonnement / désabonnement en lot ----------
  let jobRunning = false;

  async function changeSubscription(action, id) {
    const endpoint = action === "subscribe" ? "subscription/subscribe" : "subscription/unsubscribe";
    const params = action === "subscribe" ? "EgIIAhgA" : "CgIIAhgA";
    try {
      await innertube(endpoint, { channelIds: [id], params });
    } catch (e) {
      if (e.status === 400) await innertube(endpoint, { channelIds: [id] });
      else throw e;
    }
  }

  async function runJob({ action, channelIds }) {
    if (jobRunning) throw new Error(tr("jobBusyTab"));
    if (!["subscribe", "unsubscribe"].includes(action)) throw new Error("Action inconnue.");
    const ids = (channelIds || []).filter((id) => /^UC[\w-]{22}$/.test(id));
    if (!cfgCache) await loadPage("/");
    if (!cfgCache.loggedIn) throw new Error(tr("notLoggedIn"));
    jobRunning = true;
    const job = {
      id: Date.now(),
      action,
      total: ids.length,
      done: 0,
      ok: [],
      failed: [],
      status: "running",
      startedAt: Date.now(),
      updatedAt: Date.now(),
      applied: false,
    };
    await api.storage.local.set({ job, jobCancel: false });

    (async () => {
      let consecutive = 0;
      try {
        for (const id of ids) {
          const { jobCancel } = await api.storage.local.get("jobCancel");
          if (jobCancel) {
            job.status = "cancelled";
            break;
          }
          try {
            await changeSubscription(action, id);
            job.ok.push(id);
            consecutive = 0;
          } catch (e) {
            job.failed.push({ id, error: String((e && e.message) || e) });
            consecutive++;
          }
          job.done++;
          job.updatedAt = Date.now();
          await api.storage.local.set({ job });
          if (consecutive >= 5) {
            job.status = "error";
            job.error = tr("tooManyFails");
            break;
          }
          if (job.done < job.total) await sleep(1200 + Math.random() * 1800);
        }
        if (job.status === "running") job.status = "done";
      } catch (e) {
        job.status = "error";
        job.error = String((e && e.message) || e);
      }
      job.finishedAt = job.updatedAt = Date.now();
      await api.storage.local.set({ job });
      logDiag(
        action === "subscribe" ? "abonnement" : "désabonnement",
        `${job.status} : ${job.ok.length} réussi(s), ${job.failed.length} échec(s)` +
          (job.failed.length ? ` — 1re erreur : ${job.failed[0].error}` : "") +
          (job.error ? ` — ${job.error}` : "")
      );
      jobRunning = false;
    })();

    return { started: true, total: ids.length };
  }

  // ---------- Playlists ----------
  function collectPlaylists(node, out) {
    if (Array.isArray(node)) return node.forEach((x) => collectPlaylists(x, out));
    if (!node || typeof node !== "object") return;
    const r = node.playlistAddToOptionRenderer;
    if (r && r.playlistId) {
      out.set(r.playlistId, { id: r.playlistId, title: text(r.title), has: r.containsSelectedVideos === "ALL" });
      return;
    }
    for (const k of Object.keys(node)) collectPlaylists(node[k], out);
  }

  async function getPlaylists({ videoId }) {
    const json = await innertube("playlist/get_add_to_playlist", { videoIds: [videoId || "dQw4w9WgXcQ"], excludeWatchLater: false });
    const map = new Map();
    collectPlaylists(json, map);
    if (!map.has("WL")) map.set("WL", { id: "WL", title: tr("watchLater"), has: false });
    if (map.size <= 1) logDiag("playlists", "Aucune playlist lue (YouTube a peut-être changé ce menu).");
    return { playlists: [...map.values()] };
  }

  async function addToPlaylist({ playlistId, videoIds }) {
    const ids = (videoIds || []).filter((v) => /^[\w-]{11}$/.test(v));
    if (!playlistId || !ids.length) throw new Error(tr("nothingToAdd"));
    let added = 0;
    // Par paquets de 25 vidéos
    for (let i = 0; i < ids.length; i += 25) {
      const part = ids.slice(i, i + 25);
      const json = await innertube("browse/edit_playlist", {
        playlistId,
        actions: part.map((id) => ({ action: "ACTION_ADD_VIDEO", addedVideoId: id })),
      });
      if (json && json.status && json.status !== "STATUS_SUCCEEDED") throw new Error(tr("ytRefused", json.status));
      added += part.length;
      if (i + 25 < ids.length) await sleep(800);
    }
    logDiag("playlists", `${added} vidéo(s) ajoutée(s) à ${playlistId}.`);
    return { added };
  }

  // Accès direct pour sidebar.js (même contexte de script)
  // ---------- Vidéos d'une chaîne (onglet « Vidéos » : récentes, populaires, anciennes) ----------
  function findToken(o, depth = 0) {
    if (!o || typeof o !== "object" || depth > 12) return null;
    if (o.continuationCommand && o.continuationCommand.token) return o.continuationCommand.token;
    for (const k of Object.keys(o)) {
      const t = findToken(o[k], depth + 1);
      if (t) return t;
    }
    return null;
  }

  function findAll(o, key, out = [], depth = 0) {
    if (!o || typeof o !== "object" || depth > 25) return out;
    if (Array.isArray(o)) {
      o.forEach((x) => findAll(x, key, out, depth + 1));
      return out;
    }
    for (const k of Object.keys(o)) {
      if (k === key) out.push(o[k]);
      else findAll(o[k], key, out, depth + 1);
    }
    return out;
  }

  const viewsToNum = (s) => {
    const m = String(s || "").replace(/\s|\u00a0|\u202f/g, "").match(/([\d.,]+)(k|K|M|Md|B|G)?/);
    if (!m) return 0;
    let n = parseFloat(m[1].replace(/\.(?=\d{3}\b)/g, "").replace(",", "."));
    const mult = { k: 1e3, K: 1e3, M: 1e6, Md: 1e9, B: 1e9, G: 1e9 }[m[2]] || 1;
    return n * mult;
  };

  // Direct en cours / direct programmé
  function liveState(node) {
    const styles = [
      ...findAll(node, "style"),
      ...findAll(node, "badgeStyle"),
      ...findAll(node, "thumbnailOverlayBadgeViewModel").map((b) => JSON.stringify(b)),
    ].map((x) => String(x));
    const live = styles.some((x) => /LIVE/.test(x) && !/UPCOMING/.test(x));
    const up = findAll(node, "upcomingEventData")[0];
    const startTime = up && up.startTime ? Number(up.startTime) * 1000 : 0;
    const upcoming = !!startTime || styles.some((x) => /UPCOMING/.test(x));
    return { live: live && !upcoming, upcoming, startTime };
  }

  function fromVideoRenderer(v) {
    const overlay = findAll(v.thumbnailOverlays || [], "thumbnailOverlayTimeStatusRenderer")[0];
    const views = text(v.shortViewCountText) || text(v.viewCountText);
    return {
      ...liveState(v),
      vid: v.videoId,
      title: text(v.title),
      when: text(v.publishedTimeText),
      duration: text(v.lengthText) || (overlay ? text(overlay.text) : ""),
      views,
      viewsNum: viewsToNum(text(v.viewCountText) || views),
    };
  }

  function fromLockup(l) {
    const meta = (l.metadata && l.metadata.lockupMetadataViewModel) || {};
    const parts = findAll(meta, "metadataParts").flat().map((p) => (p && p.text && p.text.content) || "").filter(Boolean);
    const badge = findAll(l.contentImage || {}, "thumbnailBadgeViewModel")[0];
    const views = parts.find((p) => /vue|view|spectat|regard|視聴/i.test(p)) || "";
    return {
      ...liveState(l),
      vid: l.contentId,
      title: (meta.title && meta.title.content) || "",
      when: parts.find((p) => /il y a|ago|publiée|streamed|diffusé/i.test(p)) || "",
      duration: (badge && badge.text) || "",
      views,
      viewsNum: viewsToNum(views),
    };
  }

  function collectVideos(node, out) {
    if (Array.isArray(node)) return node.forEach((x) => collectVideos(x, out));
    if (!node || typeof node !== "object") return;
    const vr = node.videoRenderer || node.gridVideoRenderer;
    if (vr && vr.videoId) return void out.videos.push(fromVideoRenderer(vr));
    const lk = node.lockupViewModel;
    if (lk && lk.contentId && /VIDEO/.test(lk.contentType || "")) return void out.videos.push(fromLockup(lk));
    if (node.continuationItemRenderer) {
      const t = findToken(node.continuationItemRenderer);
      if (t) out.next = t;
      return;
    }
    if (node.chipCloudChipRenderer) {
      const c = node.chipCloudChipRenderer;
      return void out.chips.push({ text: text(c.text), token: findToken(c.navigationEndpoint) });
    }
    if (node.chipViewModel) {
      const c = node.chipViewModel;
      return void out.chips.push({ text: c.text || text(c.title), token: findToken(c) });
    }
    for (const k of Object.keys(node)) collectVideos(node[k], out);
  }

  // Onglet « En direct » d'une chaîne : direct en cours, puis programmés, puis lives passés
  async function channelLives(channelId) {
    const { initial } = await loadPage(`/channel/${channelId}/streams`);
    if (!initial) throw new Error(tr("videosTabUnreadable"));
    // Sans onglet « En direct », YouTube renvoie l'accueil de la chaîne : on vérifie l'onglet ouvert
    const tabs = findAll(initial, "tabRenderer");
    const sel = tabs.find((t) => t && t.selected);
    const url = sel ? JSON.stringify(sel.endpoint || {}) : "";
    if (tabs.length && !/\/streams/.test(url)) return { videos: [], next: null, noTab: true };
    const o = { videos: [], chips: [], next: null };
    collectVideos(initial, o);
    const rank = (v) => (v.live ? 0 : v.upcoming ? 1 : 2);
    const videos = o.videos.slice().sort((a, b) => rank(a) - rank(b) || (rank(a) === 1 ? a.startTime - b.startTime : 0));
    return { videos, next: o.next };
  }

  async function channelVideos({ channelId, sort = "recent", continuation = null }) {
    const newOut = () => ({ videos: [], chips: [], next: null });
    if (continuation) {
      const o = newOut();
      collectVideos(await innertube("browse", { continuation }), o);
      return { videos: o.videos, next: o.next };
    }
    if (sort === "live") return channelLives(channelId);
    const { initial } = await loadPage(`/channel/${channelId}/videos`);
    if (!initial) throw new Error(tr("videosTabUnreadable"));
    const o = newOut();
    collectVideos(initial, o);
    if (sort === "recent") return { videos: o.videos, next: o.next };
    const re = sort === "popular" ? /popul|人気/i : /ancien|old|antig|meno recent|古/i;
    const chip = o.chips.find((c) => re.test(c.text)) || o.chips[sort === "popular" ? 1 : 2];
    if (!chip || !chip.token) {
      logDiag("fiche de survol", `Tri « ${sort} » introuvable (${o.chips.length} filtre(s) lus).`);
      if (sort === "popular") return { videos: o.videos.slice().sort((a, b) => b.viewsNum - a.viewsNum), next: null, fallback: true };
      return { videos: [], next: null, fallback: true };
    }
    const o2 = newOut();
    collectVideos(await innertube("browse", { continuation: chip.token }), o2);
    return { videos: o2.videos, next: o2.next };
  }

  // ---------- Historique YouTube : dernière date de visionnage de chaque chaîne ----------
  function historyDateParser(hl) {
    const n = (x) => String(x || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[’'.,]/g, " ").replace(/\s+/g, " ").trim();
    const now = new Date();
    const noon = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12).getTime();
    const rel = (k) => {
      try {
        return n(new Intl.RelativeTimeFormat(hl, { numeric: "auto" }).format(k, "day"));
      } catch (_) {
        return "";
      }
    };
    const today = new Set([rel(0), "today", "aujourd hui", "oggi", "hoy", "今日"]);
    const yesterday = new Set([rel(-1), "yesterday", "hier", "ieri", "ayer", "昨日"]);
    const days = [];
    for (let i = 2; i < 7; i++) {
      const d = new Date(now.getTime() - i * 86400000);
      try {
        days.push([n(d.toLocaleDateString(hl, { weekday: "long" })), noon(d)]);
      } catch (_) { /* langue inconnue */ }
    }
    const months = [];
    for (let m = 0; m < 12; m++) {
      const d = new Date(2026, m, 15);
      for (const style of ["long", "short"]) {
        try {
          const name = n(d.toLocaleDateString(hl, { month: style }));
          if (name && !/^\d+$/.test(name)) months.push([name, m]);
        } catch (_) { /* rien */ }
      }
    }
    months.sort((a, b) => b[0].length - a[0].length); // « juillet » avant « juil »
    return (raw, prev) => {
      const t = n(raw);
      if (!t) return prev;
      if (today.has(t)) return noon(now);
      if (yesterday.has(t)) return noon(new Date(now.getTime() - 86400000));
      for (const [name, ts] of days) if (name && t.startsWith(name)) return ts;
      let day = null;
      let month = null;
      let year = null;
      const cjk = String(raw).match(/(?:(\d{4})年)?\s*(\d{1,2})月\s*(\d{1,2})日/);
      if (cjk) {
        year = cjk[1] ? Number(cjk[1]) : null;
        month = Number(cjk[2]) - 1;
        day = Number(cjk[3]);
      } else {
        for (const [name, m] of months) if (new RegExp("(^|\\s)" + name + "(\\s|$)").test(t)) { month = m; break; }
        const y = t.match(/\b(\d{4})\b/);
        if (y) year = Number(y[1]);
        const d = t.replace(/\b\d{4}\b/, "").match(/\b(\d{1,2})\b/);
        if (d) day = Number(d[1]);
      }
      if (month == null || !day) return prev;
      let date = new Date(year || now.getFullYear(), month, day, 12);
      if (!year && date.getTime() > now.getTime() + 86400000) date = new Date(now.getFullYear() - 1, month, day, 12);
      const ts = date.getTime();
      return prev && ts > prev ? prev : ts; // l'historique va du plus récent au plus ancien
    };
  }

  function ownerId(node) {
    const ends = findAll(node, "browseEndpoint");
    for (const e of ends) if (e && /^UC[\w-]{22}$/.test(e.browseId || "")) return e.browseId;
    return null;
  }

  async function watchHistory({ maxPages = 60 }) {
    const { cfg, initial } = await loadPage("/feed/history");
    if (!cfg.loggedIn) throw new Error(tr("notLoggedIn"));
    if (!initial) throw new Error(tr("historyUnreadable"));
    const parse = historyDateParser(cfg.hl || UI_LANG);
    const channels = {};
    let videos = 0;
    let current = Date.now();
    let next = null;
    const visit = (node) => {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!node || typeof node !== "object") return;
      if (node.itemSectionHeaderRenderer) {
        current = parse(text(node.itemSectionHeaderRenderer.title), current);
        return;
      }
      if (node.videoRenderer || (node.lockupViewModel && /VIDEO/.test(node.lockupViewModel.contentType || ""))) {
        const id = ownerId(node.videoRenderer ? [node.videoRenderer.ownerText, node.videoRenderer.longBylineText, node.videoRenderer.shortBylineText] : node.lockupViewModel.metadata);
        videos++;
        if (id && !(channels[id] >= current)) channels[id] = Math.max(channels[id] || 0, current);
        return;
      }
      if (node.continuationItemRenderer) {
        next = findToken(node.continuationItemRenderer) || next;
        return;
      }
      for (const k of Object.keys(node)) visit(node[k]);
    };
    visit(initial);
    let pages = 1;
    while (next && pages < maxPages) {
      const tok = next;
      next = null;
      visit(await innertube("browse", { continuation: tok }));
      pages++;
      await sleep(200);
    }
    logDiag("historique", `${videos} vidéo(s), ${Object.keys(channels).length} chaîne(s), ${pages} page(s).`);
    return { channels, videos, pages };
  }

  // Durées des vidéos récentes d'une chaîne (onglet Vidéos en JSON, plus léger que la page)
  async function channelDurations({ channelId }) {
    const o = { videos: [], chips: [], next: null };
    try {
      collectVideos(await innertube("browse", { browseId: channelId, params: "EgZ2aWRlb3PyBgQKAjoA" }), o);
    } catch (_) { /* on tente la page */ }
    if (!o.videos.length) {
      const { initial } = await loadPage(`/channel/${channelId}/videos`);
      if (initial) collectVideos(initial, o);
    }
    const out = {};
    for (const v of o.videos) {
      const sec = parseDuration(v.duration);
      if (v.vid && sec) out[v.vid] = sec;
    }
    return { durations: out };
  }

  async function setSubscription({ action, channelId }) {
    if (!cfgCache) await loadPage("/");
    if (!cfgCache.loggedIn) throw new Error(tr("notLoggedIn"));
    await changeSubscription(action, channelId);
    logDiag(action === "subscribe" ? "abonnement" : "désabonnement", `Fiche de survol : ${channelId} OK`);
    return { ok: true };
  }

  globalThis.__ytAbos = { getPlaylists, addToPlaylist, setSubscription, channelVideos, channelDurations };

  // ---------- Diagnostic (ne modifie rien) ----------
  async function diagnose() {
    const out = {};
    try {
      const { cfg, html, initial } = await loadPage("/feed/channels");
      out.connecte = cfg.loggedIn;
      out.cleApi = !!cfg.apiKey;
      out.versionClient = cfg.clientVersion;
      out.compteDeMarque = !!cfg.pageId;
      out.tailleHtml = html.length;
      out.donneesInitiales = !!initial;
      out.cookieSAPISID = !!(getCookie("SAPISID") || getCookie("__Secure-3PAPISID"));
      if (initial) {
        const o = { channels: [], tokens: [] };
        collect(initial, o);
        out.chainesPremierePage = o.channels.length;
        out.pagesSuivantes = o.tokens.length;
        if (o.tokens.length) {
          try {
            const j = await innertube("browse", { continuation: o.tokens[0] });
            const o2 = { channels: [], tokens: [] };
            collect(j, o2);
            out.chainesPage2 = o2.channels.length;
          } catch (e) {
            out.erreurPage2 = String(e.message || e);
          }
        }
      }
    } catch (e) {
      out.erreur = String(e.message || e);
    }
    out.barreLaterale = !!document.querySelector("ytd-guide-renderer #sections");
    out.barreReduite = !!document.querySelector("ytd-mini-guide-renderer");
    out.themeSombre = document.documentElement.hasAttribute("dark");
    out.url = location.pathname;
    logDiag("diagnostic", JSON.stringify(out));
    return { report: out };
  }

  // ---------- Synchronisation automatique (une fois par jour) ----------
  async function autoSync() {
    try {
      const settings = await loadSettings();
      if (!settings.autoSync) return;
      const data = await loadData();
      if (data.lastSync && Date.now() - data.lastSync < 24 * 3600 * 1000) return;
      // Un seul onglet à la fois
      const { autoSyncLock } = await api.storage.local.get("autoSyncLock");
      if (autoSyncLock && Date.now() - autoSyncLock < 10 * 60 * 1000) return;
      await api.storage.local.set({ autoSyncLock: Date.now() });
      if (!document.cookie.includes("APISID")) return; // pas connecté
      const { channels } = await syncSubscriptions();
      const fresh = await loadData();
      const r = mergeSync(fresh, channels);
      const ruled = applyRules(fresh, await readFeeds(Object.keys(fresh.channels)));
      await api.storage.local.set({ data: fresh });
      logDiag("synchro auto", `${r.count} abonnement(s), ${r.added} nouveau(x), ${r.removed} en moins, ${ruled} rangée(s) par les règles.`);
    } catch (e) {
      logDiag("synchro auto", "Échec : " + (e.message || e));
    }
  }
  setTimeout(autoSync, 8000);

  // ---------- Messages venant de la page de gestion ----------
  const handlers = {
    ping: async () => ({ pong: true }),
    sync: () => syncSubscriptions(),
    resolve: (msg) => resolveMany(msg.inputs || []),
    runJob: (msg) => runJob(msg),
    diagnose: () => diagnose(),
    getPlaylists: (msg) => getPlaylists(msg),
    watchHistory: (msg) => watchHistory(msg),
    addToPlaylist: (msg) => addToPlaylist(msg),
  };

  api.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || msg.target !== "yt-content" || !handlers[msg.type]) return false;
    handlers[msg.type](msg).then(
      (r) => sendResponse({ ok: true, ...r }),
      (e) => {
        logDiag(msg.type, String((e && e.message) || e));
        sendResponse({ ok: false, error: String((e && e.message) || e) });
      }
    );
    return true;
  });
})();
