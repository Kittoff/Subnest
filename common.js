// Fonctions partagées par la page de gestion, le popup et les scripts YouTube.
const api = globalThis.browser ?? globalThis.chrome;

// ---------- Langue : celle de l'interface du navigateur (en général celle du système) ----------
// On prend la langue réellement utilisée pour les traductions (@@ui_locale), pour que dates et textes concordent.
const UI_LANG = (() => {
  try {
    const loc = api.i18n.getMessage("@@ui_locale");
    if (loc) return loc.replace("_", "-");
    return api.i18n.getUILanguage() || "en";
  } catch (_) {
    return "en";
  }
})();

// Texte traduit (_locales/<langue>/messages.json). $1, $2… sont remplacés par les valeurs données.
// L'extension est-elle encore reliée à cette page ? (après une mise à jour, les anciennes pages perdent le lien)
function extAlive() {
  try {
    return !!(api && api.runtime && api.runtime.id);
  } catch (_) {
    return false;
  }
}

const TR_CACHE = new Map();
function tr(key, ...subs) {
  const ck = key + "\u0000" + subs.join("\u0000");
  try {
    const m = api.i18n.getMessage(key, subs.map((x) => String(x)));
    if (m) {
      TR_CACHE.set(ck, m);
      return m;
    }
  } catch (_) { /* hors extension ou lien perdu */ }
  return TR_CACHE.get(ck) || key;
}
const YT_ORIGINS = ["https://www.youtube.com/*"];
const GROUP_COLORS = ["#e5484d", "#f76b15", "#ffc53d", "#46a758", "#12a594", "#0090ff", "#6e56cf", "#d6409f", "#8d8d8d"];
const CH_RE = /UC[\w-]{22}/;

const emptyData = () => ({ version: 1, channels: {}, groups: [], lastSync: null });

async function loadData() {
  const { data } = await api.storage.local.get("data");
  const d = data && typeof data === "object" ? data : emptyData();
  d.channels = d.channels || {};
  d.groups = d.groups || [];
  return d;
}

// ---------- Réglages ----------
const DEFAULT_SETTINGS = {
  sidebar: true, // section « Mes groupes » dans YouTube
  ownerButton: true, // bouton « Ranger » à côté de S'abonner
  promptOnSubscribe: true, // proposer de ranger après un abonnement
  autoSync: true, // synchronisation automatique quotidienne
  hideShorts: true,
  hideWatched: false,
  subsFilter: true, // filtres par groupe sur la page Abonnements de YouTube
  shortcuts: true, // raccourcis clavier dans YouTube
  hoverCard: true, // fiche de chaîne au survol d'un nom ou d'un avatar
  // Mode concentration
  focus: false,
  focusHome: true, // l'accueil est remplacé par la page Abonnements
  focusRelated: true, // pas de suggestions à côté des vidéos
  focusEndscreen: true, // pas de vignettes en fin de vidéo
  focusShorts: true, // pas de Shorts (étagères, menu)
  focusComments: true, // commentaires masqués
  shortsAsVideo: false, // ouvrir les Shorts dans le lecteur normal
  // Masquer partout
  mutedChannels: [], // [{ id, handle, title }]
  mutedKeywords: [],
  // Lecture
  speedPerChannel: true,
  trackProgress: true,
  syncGroups: false, // synchroniser les groupes entre appareils (compte du navigateur)
  autoBackup: false, // copie automatique dans un fichier (Téléchargements), si l'autorisation est donnée
  cloudBackup: true, // copie automatique dans le compte du navigateur
  notifyEvery: 30, // minutes entre deux vérifications pour les notifications
  inactiveMonths: 6,
  theme: "youtube", // "youtube" | "light" | "dark"
};

async function loadSettings() {
  const { settings } = await api.storage.local.get("settings");
  return { ...DEFAULT_SETTINGS, ...(settings || {}) };
}

async function saveSettings(patch) {
  const { settings } = await api.storage.local.get("settings");
  await api.storage.local.set({ settings: { ...(settings || {}), ...patch } });
}

// Thème des pages de l'extension : "youtube" (suit YouTube), "light", "dark"
function resolveTheme(settings) {
  const pref = (settings && settings.theme) || "youtube";
  if (pref === "light" || pref === "dark") return pref;
  if (settings && (settings.ytTheme === "light" || settings.ytTheme === "dark")) return settings.ytTheme;
  return "auto"; // thème du système
}

async function applyTheme() {
  const settings = await loadSettings();
  document.documentElement.dataset.theme = resolveTheme(settings);
  return settings;
}

// ---------- Journal de diagnostic ----------
async function logDiag(source, message) {
  try {
    const { diag } = await api.storage.local.get("diag");
    const list = Array.isArray(diag) ? diag : [];
    list.push({ t: Date.now(), source, message: String(message).slice(0, 600) });
    await api.storage.local.set({ diag: list.slice(-80) });
  } catch (_) { /* rien */ }
}

// ---------- Fusion d'une synchronisation ----------
function mergeSync(data, list) {
  const before = Object.values(data.channels).filter((c) => c.subscribed).length;
  if (!list.length && before > 0) {
    throw new Error(tr("syncEmpty"));
  }
  const now = Date.now();
  const fetched = new Set();
  let added = 0;
  for (const c of list) {
    fetched.add(c.id);
    const old = data.channels[c.id];
    if (!old || !old.subscribed) added++;
    data.channels[c.id] = {
      ...(old || {}),
      id: c.id,
      title: c.title || (old && old.title) || "",
      description: c.description || (old && old.description) || "",
      handle: c.handle || (old && old.handle) || "",
      thumb: c.thumb || (old && old.thumb) || "",
      subscribed: true,
      // YouTube ne donne pas la date d'abonnement : à la première synchro elle est inconnue (0)
      addedAt: old && old.addedAt != null ? old.addedAt : before === 0 ? 0 : now,
    };
  }
  let removed = 0;
  for (const c of Object.values(data.channels)) {
    if (!fetched.has(c.id) && c.subscribed) {
      c.subscribed = false;
      removed++;
    }
  }
  data.lastSync = now;
  return { count: list.length, added, removed, first: before === 0 };
}

// ---------- Sauvegarde automatique dans le compte du navigateur (storage.sync) ----------
// Copie compressée des groupes, de la liste des chaînes et des réglages, découpée en morceaux.
// Elle survit à la désinstallation si la synchronisation du navigateur est activée.
const BK_CHUNK = 7500;
const BK_MAX = 90000; // le stockage « sync » est limité à 100 Ko au total

function b64FromBytes(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

async function packBackup(obj) {
  const json = JSON.stringify(obj);
  if (typeof CompressionStream === "undefined") return "J" + btoa(unescape(encodeURIComponent(json)));
  const stream = new Blob([json]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  return "Z" + b64FromBytes(new Uint8Array(await new Response(stream).arrayBuffer()));
}

async function unpackBackup(str) {
  if (str[0] === "J") return JSON.parse(decodeURIComponent(escape(atob(str.slice(1)))));
  const bin = atob(str.slice(1));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return JSON.parse(await new Response(stream).text());
}

const BACKUP_SETTINGS = ["sidebar", "ownerButton", "promptOnSubscribe", "autoSync", "hideShorts", "hideWatched", "subsFilter", "shortcuts",
  "hoverCard", "focus", "focusHome", "focusRelated", "focusEndscreen", "focusShorts", "focusComments", "shortsAsVideo",
  "mutedChannels", "mutedKeywords", "speedPerChannel", "trackProgress", "inactiveMonths", "theme", "notifyEvery", "syncGroups"];

// level 0 : tout ; 1 : seulement les chaînes rangées ; 2 : sans les noms des chaînes
function buildBackupPayload(data, settings, speeds, level = 0) {
  const grouped = new Set(data.groups.flatMap((g) => g.channelIds));
  const chans = Object.values(data.channels).filter((c) => level === 0 || grouped.has(c.id));
  return {
    v: 1,
    at: Date.now(),
    groups: data.groups.map((g) => ({ id: g.id, name: g.name, color: g.color, icon: g.icon || "", channelIds: g.channelIds, rules: g.rules || null, notify: !!g.notify, excluded: g.excluded || [] })),
    channels: level === 2 ? chans.map((c) => [c.id]) : chans.map((c) => [c.id, c.title || "", c.handle || "", c.subscribed ? 1 : 0]),
    settings: Object.fromEntries(BACKUP_SETTINGS.filter((k) => settings[k] !== undefined).map((k) => [k, settings[k]])),
    speeds: speeds || {},
  };
}

async function readCloudBackup() {
  try {
    const all = await api.storage.sync.get(null);
    const meta = all.bk_meta;
    if (!meta || !meta.n) return null;
    let str = "";
    for (let i = 0; i < meta.n; i++) {
      if (typeof all["bk_" + i] !== "string") return null;
      str += all["bk_" + i];
    }
    return { meta, payload: await unpackBackup(str) };
  } catch (_) {
    return null;
  }
}

// Fusionne une sauvegarde dans les données actuelles (rien n'est effacé)
function applyBackupPayload(data, p) {
  const now = Date.now();
  for (const row of p.channels || []) {
    const [id, title, handle, sub] = row;
    if (!data.channels[id]) data.channels[id] = { id, title: title || "", handle: handle || "", thumb: "", subscribed: !!sub, addedAt: 0 };
    else {
      data.channels[id].title = data.channels[id].title || title || "";
      data.channels[id].handle = data.channels[id].handle || handle || "";
    }
  }
  for (const g of p.groups || []) {
    for (const id of g.channelIds) if (!data.channels[id]) data.channels[id] = { id, title: "", handle: "", thumb: "", subscribed: true, addedAt: 0 };
    const cur = data.groups.find((x) => x.id === g.id) || data.groups.find((x) => norm(x.name) === norm(g.name));
    if (cur) {
      cur.channelIds = [...new Set([...cur.channelIds, ...g.channelIds])];
      cur.icon = cur.icon || g.icon;
      cur.rules = cur.rules || g.rules;
    } else data.groups.push({ ...g });
  }
  data.restoredAt = now;
  return data;
}

// ---------- Exécution en parallèle limitée ----------
async function pool(items, size, fn) {
  const out = [];
  let i = 0;
  const worker = async () => {
    while (i < items.length) {
      const idx = i++;
      try {
        out[idx] = await fn(items[idx]);
      } catch (_) {
        out[idx] = null;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
  return out;
}

// ---------- Flux de vidéos (RSS publics de YouTube), en cache partagé ----------
// Chaque chaîne a sa clé "feed:UC…" : { at, title, items:[{vid,title,published,short,views}] }
const FEED_TTL = 30 * 60 * 1000;
const feedKey = (id) => "feed:" + id;

function decodeXml(s) {
  return String(s || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, "&");
}

// Lecture d'un flux RSS YouTube. Sans DOMParser (service worker de Chrome), on lit par expressions régulières.
function parseFeedXml(text) {
  if (typeof DOMParser === "undefined") {
    const tag = (src, name) => {
      const m = src.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`));
      return m ? decodeXml(m[1]) : "";
    };
    const head = text.split("<entry>")[0];
    const items = (text.match(/<entry>[\s\S]*?<\/entry>/g) || []).map((e) => {
      const link = (e.match(/<link[^>]*href="([^"]*)"/) || [])[1] || "";
      const views = (e.match(/<media:statistics[^>]*views="(\d+)"/) || [])[1];
      return {
        vid: tag(e, "yt:videoId"),
        title: tag(e, "title"),
        published: Date.parse(tag(e, "published")) || 0,
        short: link.includes("/shorts/"),
        views: views != null ? Number(views) : null,
      };
    });
    return { title: tag(head, "title"), items };
  }
  const xml = new DOMParser().parseFromString(text, "application/xml");
  const title = (xml.querySelector("feed > title") || {}).textContent || "";
  const items = [...xml.getElementsByTagName("entry")].map((e) => {
    const vid = (e.getElementsByTagName("yt:videoId")[0] || {}).textContent || "";
    const linkEl = e.querySelector("link");
    const link = (linkEl && linkEl.getAttribute("href")) || "";
    const st = e.getElementsByTagName("media:statistics")[0];
    return {
      vid,
      title: (e.querySelector("title") || {}).textContent || "",
      published: Date.parse((e.querySelector("published") || {}).textContent || "") || 0,
      short: link.includes("/shorts/"),
      views: st ? Number(st.getAttribute("views")) : null,
    };
  });
  return { title, items };
}

async function readFeeds(ids) {
  if (!ids.length) return {};
  const res = await api.storage.local.get(ids.map(feedKey));
  const out = {};
  for (const id of ids) if (res[feedKey(id)]) out[id] = res[feedKey(id)];
  return out;
}

async function fetchFeed(id, old) {
  try {
    const r = await fetch(`https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(id)}`);
    if (!r.ok) throw new Error("HTTP " + r.status);
    const f = parseFeedXml(await r.text());
    const entry = { at: Date.now(), title: f.title, items: f.items };
    await api.storage.local.set({ [feedKey(id)]: entry });
    return entry;
  } catch (e) {
    // On garde les anciennes vidéos et on ne réessaie pas tout de suite
    const entry = { at: Date.now(), title: (old && old.title) || "", items: (old && old.items) || [], error: String(e.message || e) };
    await api.storage.local.set({ [feedKey(id)]: entry });
    return entry;
  }
}

// Met à jour les flux trop anciens. Renvoie le cache complet des ids demandés.
async function refreshFeeds(ids, { maxAge = FEED_TTL, concurrency = 5, onEach = null } = {}) {
  const cache = await readFeeds(ids);
  const now = Date.now();
  const stale = ids.filter((id) => !cache[id] || now - cache[id].at > maxAge);
  await pool(stale, concurrency, async (id) => {
    cache[id] = await fetchFeed(id, cache[id]);
    if (onEach) onEach(id);
  });
  return cache;
}

// ---------- Durées des vidéos (secondes), dernière vue par chaîne, vidéos en cours ----------
function parseDuration(txt) {
  const p = String(txt || "").trim().split(":").map((x) => parseInt(x, 10));
  if (!p.length || p.some((x) => isNaN(x))) return 0;
  return p.reduce((a, b) => a * 60 + b, 0);
}

function fmtDuration(sec) {
  sec = Math.round(sec || 0);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return (h ? h + ":" + String(m).padStart(2, "0") : m) + ":" + String(s).padStart(2, "0");
}

async function loadDurations() {
  const { dur } = await api.storage.local.get("dur");
  return dur && typeof dur === "object" ? dur : {};
}

async function saveDurations(add) {
  const d = await loadDurations();
  Object.assign(d, add);
  const keys = Object.keys(d);
  if (keys.length > 6000) keys.slice(0, keys.length - 6000).forEach((k) => delete d[k]);
  await api.storage.local.set({ dur: d });
}

async function loadChWatch() {
  const { chWatch } = await api.storage.local.get("chWatch");
  return chWatch && typeof chWatch === "object" ? chWatch : {};
}

async function loadProgress() {
  const { inprogress } = await api.storage.local.get("inprogress");
  return inprogress && typeof inprogress === "object" ? inprogress : {};
}

// Mots-clés et chaînes masqués
function isMutedText(title, settings) {
  const t = norm(title);
  return !!t && (settings.mutedKeywords || []).some((k) => k && t.includes(norm(k)));
}

// ---------- Vidéos vues et groupes consultés ----------
async function loadWatched() {
  const { watched } = await api.storage.local.get("watched");
  return watched && typeof watched === "object" ? watched : {};
}

async function setWatched(vids, on = true) {
  const w = await loadWatched();
  const now = Date.now();
  for (const v of vids) {
    if (!v) continue;
    if (on) w[v] = now;
    else delete w[v];
  }
  // On oublie les vidéos vues il y a plus de 120 jours, et on garde au plus 8000 entrées
  let entries = Object.entries(w).filter(([, t]) => now - t < 120 * 86400000);
  if (entries.length > 8000) entries = entries.sort((a, b) => b[1] - a[1]).slice(0, 8000);
  await api.storage.local.set({ watched: Object.fromEntries(entries) });
}

async function loadSeen() {
  const { seen } = await api.storage.local.get("seen");
  return seen && typeof seen === "object" ? seen : {};
}

async function markGroupSeen(gid, ts = Date.now()) {
  const seen = await loadSeen();
  seen[gid] = ts;
  await api.storage.local.set({ seen });
}

// Liste de vidéos d'un ensemble de chaînes, triée de la plus récente à la plus ancienne
function buildVideos(channels, cache, { hideShorts = true, hideWatched = false, watched = {} } = {}) {
  const list = [];
  for (const c of channels) {
    const f = cache[c.id];
    if (!f) continue;
    for (const v of f.items) {
      if (hideShorts && v.short) continue;
      const w = !!watched[v.vid];
      if (hideWatched && w) continue;
      list.push({ ...v, watched: w, channelId: c.id, channelTitle: f.title || c.title, channelThumb: c.thumb });
    }
  }
  return list.sort((a, b) => b.published - a.published);
}

// Nombre de vidéos sorties depuis la dernière ouverture du groupe et pas encore vues
function countNew(group, cache, seenTs, watched, hideShorts) {
  if (!seenTs) return 0;
  let n = 0;
  for (const id of group.channelIds) {
    const f = cache[id];
    if (!f) continue;
    for (const v of f.items) if (v.published > seenTs && !watched[v.vid] && !(hideShorts && v.short)) n++;
  }
  return n;
}

// « Tout lire » : playlist temporaire YouTube des 50 dernières vidéos non vues, de la plus ancienne à la plus récente
function playAllUrl(videos) {
  const ids = videos.filter((v) => !v.watched && !v.short).slice(0, 50).reverse().map((v) => v.vid);
  return ids.length ? `https://www.youtube.com/watch_videos?video_ids=${ids.join(",")}` : null;
}

// ---------- Étiquettes automatiques (règles par groupe) ----------
// g.rules = { keywords: ["cuisine", "recette"], videos: true } : un mot trouvé dans le nom de la chaîne,
// son @pseudo ou (si videos) les titres de ses dernières vidéos range la chaîne dans le groupe.
function ruleKeywords(g) {
  return ((g.rules && g.rules.keywords) || []).map(norm).map((k) => k.trim()).filter(Boolean);
}

function matchesRules(g, c, feed) {
  const kws = ruleKeywords(g);
  if (!kws.length || !c) return false;
  const hay = [norm(c.title), norm(c.handle)];
  if (g.rules.videos && feed && feed.items) hay.push(...feed.items.slice(0, 10).map((v) => norm(v.title)));
  return kws.some((k) => hay.some((t) => t.includes(k)));
}

// Range automatiquement. Ne retire jamais une chaîne d'un groupe, et respecte les retraits manuels (g.excluded).
function applyRules(data, cache = {}, onlyIds = null) {
  let added = 0;
  const ids = onlyIds || Object.keys(data.channels);
  for (const g of data.groups) {
    if (!ruleKeywords(g).length) continue;
    const excluded = new Set(g.excluded || []);
    for (const id of ids) {
      const c = data.channels[id];
      if (!c || !c.subscribed || g.channelIds.includes(id) || excluded.has(id)) continue;
      if (matchesRules(g, c, cache[id])) {
        g.channelIds.push(id);
        added++;
      }
    }
  }
  return added;
}

// ---------- Activité des chaînes ----------
function lastVideoAt(feed) {
  if (!feed || !feed.items || !feed.items.length) return 0;
  return Math.max(...feed.items.map((v) => v.published || 0));
}

// ---------- Partage d'un groupe ----------
function buildGroupJSON(data, g) {
  return JSON.stringify(
    {
      format: "yt-abos",
      version: 1,
      exportedAt: new Date().toISOString(),
      channels: g.channelIds
        .map((id) => data.channels[id])
        .filter(Boolean)
        .map((c) => ({ id: c.id, title: c.title || "", handle: c.handle || "", thumb: c.thumb || "" })),
      groups: [{ name: g.name, color: g.color, icon: g.icon || "", channelIds: g.channelIds, rules: g.rules || null }],
    },
    null,
    2
  );
}

const fmtViews = (n) =>
  n == null ? "" : tr("nViewsFmt", new Intl.NumberFormat(UI_LANG, { notation: "compact", maximumFractionDigits: 1 }).format(n)) + " · ";

const uid = () => Math.random().toString(36).slice(2, 9) + Date.now().toString(36);

const norm = (s) =>
  String(s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "");

function channelUrl(c) {
  return c.handle ? `https://www.youtube.com/${c.handle}` : `https://www.youtube.com/channel/${c.id}`;
}

// ---------- Création d'éléments DOM (sans innerHTML) ----------
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
    else if (k === "dataset") Object.assign(el.dataset, v);
    else if (k in el && typeof v !== "string") el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

// replaceChildren sans les valeurs vides (sinon "null" s'affiche en texte)
function fillEl(el, ...kids) {
  el.replaceChildren(...kids.flat(Infinity).filter((k) => k != null && k !== false));
}

function timeAgo(ts) {
  if (!ts) return tr("never");
  const rtf = new Intl.RelativeTimeFormat(UI_LANG, { numeric: "auto" });
  const s = (ts - Date.now()) / 1000;
  const units = [
    ["year", 31536000],
    ["month", 2592000],
    ["week", 604800],
    ["day", 86400],
    ["hour", 3600],
    ["minute", 60],
  ];
  for (const [u, sec] of units) if (Math.abs(s) >= sec) return rtf.format(Math.round(s / sec), u);
  return tr("justNow");
}

// ---------- CSV ----------
function parseCSV(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else q = false;
      } else cell += c;
    } else if (c === '"') q = true;
    else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

const csvCell = (s) => {
  s = String(s ?? "");
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

// Format identique à Google Takeout (compatible NewPipe, FreeTube, etc.)
function buildCSV(channels) {
  const lines = ["Channel Id,Channel Url,Channel Title"];
  for (const c of channels) {
    lines.push([c.id, `https://www.youtube.com/channel/${c.id}`, c.title || ""].map(csvCell).join(","));
  }
  return lines.join("\r\n") + "\r\n";
}

function buildJSON(data) {
  return JSON.stringify(
    {
      format: "yt-abos",
      version: 1,
      exportedAt: new Date().toISOString(),
      channels: Object.values(data.channels).map((c) => ({
        id: c.id,
        title: c.title || "",
        handle: c.handle || "",
        thumb: c.thumb || "",
        subscribed: !!c.subscribed,
      })),
      groups: data.groups.map((g) => ({
        name: g.name,
        color: g.color,
        icon: g.icon || "",
        channelIds: g.channelIds,
        rules: g.rules || null,
        notify: !!g.notify,
      })),
    },
    null,
    2
  );
}

// ---------- Lecture d'un fichier importé ----------
function toEntry(s, title = "") {
  s = String(s || "").trim();
  if (!s) return null;
  const m = s.match(CH_RE);
  if (m) return { id: m[0], title: (title || "").trim() };
  if (/^@[^\s/]+$/.test(s) || /youtube\.com\/(@|c\/|user\/)/.test(s)) return { input: s, title: (title || "").trim() };
  return null;
}

function parseImport(text) {
  const t = String(text).replace(/^﻿/, "").trim();
  if (!t) return { channels: [], groups: [] };

  if (t.startsWith("{") || t.startsWith("[")) {
    const j = JSON.parse(t);
    if (j && j.format === "yt-abos") {
      return {
        channels: (j.channels || []).filter((c) => c && CH_RE.test(c.id || "")),
        groups: (j.groups || []).filter((g) => g && g.name),
      };
    }
    // Autres formats JSON : liste de chaînes, d'URL ou d'objets
    const arr = Array.isArray(j) ? j : j.subscriptions || j.channels || j.items || [];
    const channels = arr
      .map((x) => {
        if (typeof x === "string") return toEntry(x);
        if (!x || typeof x !== "object") return null;
        const sn = x.snippet || {};
        const id = x.id || x.channelId || x.channel_id || (sn.resourceId && sn.resourceId.channelId) || x.url || x.channelUrl || "";
        return toEntry(typeof id === "string" ? id : "", x.title || x.name || sn.title || "");
      })
      .filter(Boolean);
    return { channels, groups: [] };
  }

  const rows = parseCSV(t);
  let start = 0;
  let idIdx = -1;
  let urlIdx = -1;
  let titleIdx = -1;
  if (rows.length && rows[0].length > 1) {
    const hdr = rows[0].map(norm);
    idIdx = hdr.findIndex((x) => /\bid\b/.test(x) && /(chan|chai)/.test(x));
    urlIdx = hdr.findIndex((x) => /url/.test(x));
    titleIdx = hdr.findIndex((x) => /(title|titre|name|nom)/.test(x));
    if (idIdx >= 0 || urlIdx >= 0) start = 1;
  }
  const channels = [];
  for (const row of rows.slice(start)) {
    if (!row.length || row.every((c) => !c.trim())) continue;
    let e = null;
    if (start) e = toEntry(row[idIdx] || row[urlIdx] || "", titleIdx >= 0 ? row[titleIdx] : "");
    if (!e) {
      for (const cell of row) {
        e = toEntry(cell);
        if (e) break;
      }
    }
    if (e) channels.push(e);
  }
  return { channels, groups: [] };
}

function downloadFile(filename, content, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = h("a", { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

// Applique les traductions aux éléments HTML marqués data-i18n, data-i18n-title, data-i18n-placeholder
function localizePage(root = document) {
  root.querySelectorAll("[data-i18n]").forEach((el) => (el.textContent = tr(el.dataset.i18n)));
  root.querySelectorAll("[data-i18n-title]").forEach((el) => (el.title = tr(el.dataset.i18nTitle)));
  root.querySelectorAll("[data-i18n-placeholder]").forEach((el) => (el.placeholder = tr(el.dataset.i18nPlaceholder)));
  if (document.documentElement) document.documentElement.lang = UI_LANG.split("-")[0];
}

if (typeof module !== "undefined") module.exports = { parseImport, parseCSV, buildCSV, toEntry, mergeSync, buildVideos, countNew, playAllUrl, parseFeedXml, applyRules, matchesRules, lastVideoAt };
