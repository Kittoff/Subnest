// Tâches de fond : notifications de nouvelles vidéos, synchronisation des groupes
// entre appareils (stockage « sync » du navigateur) et sauvegarde automatique.
// Chrome : service worker (common.js chargé par importScripts). Firefox : page de fond (common.js listé avant).
/* global importScripts */
if (typeof loadData === "undefined" && typeof importScripts === "function") importScripts("common.js");

const ALARM_NOTIFY = "notify";
const ALARM_BACKUP = "backup";

// ---------- Planification ----------
async function schedule() {
  const st = await loadSettings();
  const every = Math.max(15, Number(st.notifyEvery) || 30);
  const cur = await api.alarms.get(ALARM_NOTIFY);
  if (!cur || cur.periodInMinutes !== every) api.alarms.create(ALARM_NOTIFY, { delayInMinutes: 1, periodInMinutes: every });
  if (!(await api.alarms.get(ALARM_BACKUP))) api.alarms.create(ALARM_BACKUP, { delayInMinutes: 5, periodInMinutes: 6 * 60 });
}

api.runtime.onInstalled.addListener(schedule);
api.runtime.onStartup.addListener(schedule);

api.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_NOTIFY) checkNotifications().catch((e) => logDiag("notifications", e.message || e));
  if (alarm.name === ALARM_BACKUP) {
    autoBackup().catch((e) => logDiag("sauvegarde", e.message || e));
    cloudBackup().catch((e) => logDiag("sauvegarde compte", e.message || e));
  }
});

// ---------- Notifications ----------
async function checkNotifications() {
  const data = await loadData();
  const groups = data.groups.filter((g) => g.notify && g.channelIds.length);
  if (!groups.length) return;
  const st = await loadSettings();
  const ids = [...new Set(groups.flatMap((g) => g.channelIds))];
  const cache = await refreshFeeds(ids, { maxAge: 10 * 60 * 1000, concurrency: 4 });
  const watched = await loadWatched();
  const { notified } = await api.storage.local.get("notified");
  const marks = notified && typeof notified === "object" ? notified : {};
  const now = Date.now();
  for (const g of groups) {
    const since = marks[g.id] || g.notifySince || now;
    const fresh = buildVideos(g.channelIds.map((id) => data.channels[id]).filter(Boolean), cache, {
      hideShorts: st.hideShorts,
      watched,
    }).filter((v) => v.published > since && !v.watched);
    marks[g.id] = now;
    if (!fresh.length) continue;
    const first = fresh[0];
    const gname = (g.icon ? g.icon + " " : "") + g.name;
    const title = fresh.length === 1 ? tr("notifOne", gname, first.channelTitle) : tr("notifMany", gname, fresh.length);
    const message = fresh.length === 1 ? first.title : fresh.slice(0, 3).map((v) => `• ${v.channelTitle} — ${v.title}`).join("\n");
    const target = fresh.length === 1 ? `https://www.youtube.com/watch?v=${first.vid}` : api.runtime.getURL(`manager.html?group=${g.id}&tab=videos`);
    const nid = "yta-" + g.id + "-" + now;
    await api.storage.local.set({ ["notifTarget:" + nid]: target });
    api.notifications.create(nid, {
      type: "basic",
      iconUrl: api.runtime.getURL("icons/icon128.png"),
      title,
      message: message.slice(0, 300),
    });
  }
  await api.storage.local.set({ notified: marks });
}

api.notifications.onClicked.addListener(async (nid) => {
  const key = "notifTarget:" + nid;
  const r = await api.storage.local.get(key);
  if (r[key]) api.tabs.create({ url: r[key] });
  api.storage.local.remove(key);
  api.notifications.clear(nid);
});

// ---------- Sauvegarde automatique dans le compte du navigateur ----------
let cloudTimer = null;
async function cloudBackup() {
  const st = await loadSettings();
  if (!st.cloudBackup) return;
  const data = await loadData();
  if (!data.groups.length && !Object.keys(data.channels).length) return; // ne jamais écraser une sauvegarde avec du vide
  const { speeds } = await api.storage.local.get("speeds");
  let packed = null;
  let level = 0;
  for (; level <= 2; level++) {
    packed = await packBackup(buildBackupPayload(data, st, speeds, level));
    if (packed.length <= BK_MAX) break;
  }
  if (packed.length > BK_MAX) return logDiag("sauvegarde compte", "Trop de données pour le stockage du navigateur.");
  const sig = packed.length + ":" + simpleHash(JSON.stringify(buildBackupPayload(data, st, speeds, level)).replace(/"at":\d+/, ""));
  const { bkSig } = await api.storage.local.get("bkSig");
  if (bkSig === sig) return;
  const chunks = [];
  for (let i = 0; i < packed.length; i += BK_CHUNK) chunks.push(packed.slice(i, i + BK_CHUNK));
  const items = { bk_meta: { n: chunks.length, at: Date.now(), groups: data.groups.length, channels: Object.keys(data.channels).length, level } };
  chunks.forEach((c, i) => (items["bk_" + i] = c));
  try {
    const old = await api.storage.sync.get(null);
    await api.storage.sync.set(items);
    const stale = Object.keys(old).filter((k) => /^bk_\d+$/.test(k) && Number(k.slice(3)) >= chunks.length);
    if (stale.length) await api.storage.sync.remove(stale);
    await api.storage.local.set({ bkSig: sig, bkAt: items.bk_meta.at });
  } catch (e) {
    logDiag("sauvegarde compte", "Échec : " + (e.message || e));
  }
}

// ---------- Copie dans un fichier (Téléchargements/Subnest) ----------
// Au plus deux fois par jour et seulement si quelque chose a changé ; une copie datée par semaine en plus.
async function autoBackup(force = false) {
  const st = await loadSettings();
  if (!st.autoBackup && !force) return;
  if (!api.downloads) return logDiag("sauvegarde", "Autorisation « téléchargements » manquante.");
  const data = await loadData();
  if (!Object.keys(data.channels).length && !data.groups.length) return;
  const json = buildJSON(data);
  const sig = json.length + ":" + simpleHash(json.replace(/"exportedAt": "[^"]*"/, ""));
  const { fileSig, lastWeekly } = await api.storage.local.get(["fileSig", "lastWeekly"]);
  const write = async (name) => {
    let url;
    let revoke = null;
    if (typeof URL.createObjectURL === "function") {
      url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
      revoke = () => URL.revokeObjectURL(url);
    } else {
      url = "data:application/json;charset=utf-8," + encodeURIComponent(json);
    }
    await api.downloads.download({ url, filename: name, saveAs: false, conflictAction: "overwrite" });
    if (revoke) setTimeout(revoke, 60000);
  };
  if (force || fileSig !== sig) {
    await write("Subnest/sauvegarde-auto.json");
    await api.storage.local.set({ fileSig: sig, lastBackup: Date.now() });
    logDiag("sauvegarde", "Copie enregistrée : Téléchargements/Subnest/sauvegarde-auto.json");
  }
  if (force || !lastWeekly || Date.now() - lastWeekly > 7 * 86400000) {
    await write(`Subnest/sauvegarde-${new Date().toISOString().slice(0, 10)}.json`);
    await api.storage.local.set({ lastWeekly: Date.now() });
  }
}

// ---------- Synchronisation des groupes entre appareils ----------
// Les groupes (noms, couleurs, icônes, règles, chaînes) sont copiés dans le stockage « sync »
// du navigateur, en morceaux de 7 Ko. Le plus récent gagne.
const CHUNK = 7000;
let applyingRemote = false;
let pushTimer = null;

function groupsPayload(data) {
  return data.groups.map((g) => ({
    id: g.id,
    name: g.name,
    color: g.color,
    icon: g.icon || "",
    rules: g.rules || null,
    notify: !!g.notify,
    excluded: g.excluded || [],
    channelIds: g.channelIds,
    // titres des chaînes, pour un appareil qui ne les connaît pas encore
    titles: Object.fromEntries(g.channelIds.map((id) => [id, (data.channels[id] && data.channels[id].title) || ""])),
  }));
}

async function pushGroups() {
  const st = await loadSettings();
  if (!st.syncGroups || applyingRemote) return;
  const data = await loadData();
  const json = JSON.stringify(groupsPayload(data));
  const { syncHash } = await api.storage.local.get("syncHash");
  if (syncHash === json.length + ":" + simpleHash(json)) return; // rien de neuf
  const chunks = [];
  for (let i = 0; i < json.length; i += CHUNK) chunks.push(json.slice(i, i + CHUNK));
  const old = await api.storage.sync.get(null);
  const items = { gsync_meta: { n: chunks.length, at: Date.now() } };
  chunks.forEach((c, i) => (items["gsync_" + i] = c));
  try {
    await api.storage.sync.set(items);
    const stale = Object.keys(old).filter((k) => /^gsync_\d+$/.test(k) && Number(k.slice(6)) >= chunks.length);
    if (stale.length) await api.storage.sync.remove(stale);
    await api.storage.local.set({ syncHash: json.length + ":" + simpleHash(json), syncAt: items.gsync_meta.at });
  } catch (e) {
    logDiag("synchro appareils", "Envoi impossible (quota du navigateur dépassé ?) : " + (e.message || e));
  }
}

function simpleHash(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  return h;
}

async function pullGroups() {
  const st = await loadSettings();
  if (!st.syncGroups) return;
  const all = await api.storage.sync.get(null);
  const meta = all.gsync_meta;
  if (!meta) return pushGroups();
  const { syncAt } = await api.storage.local.get("syncAt");
  if (syncAt && syncAt >= meta.at) return;
  let json = "";
  for (let i = 0; i < meta.n; i++) {
    if (typeof all["gsync_" + i] !== "string") return; // envoi incomplet, on attend
    json += all["gsync_" + i];
  }
  let groups;
  try {
    groups = JSON.parse(json);
  } catch (_) {
    return;
  }
  applyingRemote = true;
  try {
    const data = await loadData();
    for (const g of groups) {
      for (const id of g.channelIds) {
        if (!data.channels[id]) data.channels[id] = { id, title: g.titles[id] || "", handle: "", thumb: "", subscribed: false, addedAt: Date.now() };
      }
      delete g.titles;
    }
    data.groups = groups;
    await api.storage.local.set({ data, syncAt: meta.at, syncHash: json.length + ":" + simpleHash(JSON.stringify(groupsPayload(data))) });
    logDiag("synchro appareils", `${groups.length} groupe(s) reçus d'un autre appareil.`);
  } finally {
    setTimeout(() => (applyingRemote = false), 1000);
  }
}

api.storage.onChanged.addListener((changes, area) => {
  if (area === "sync" && Object.keys(changes).some((k) => k.startsWith("gsync_"))) {
    pullGroups();
    return;
  }
  if (area !== "local") return;
  if (changes.data && !applyingRemote) {
    clearTimeout(pushTimer);
    pushTimer = setTimeout(pushGroups, 3000);
  }
  if (changes.data || changes.settings || changes.speeds) {
    clearTimeout(cloudTimer);
    cloudTimer = setTimeout(() => cloudBackup().catch((e) => logDiag("sauvegarde compte", e.message || e)), 20000);
  }
  if (changes.settings) {
    const before = (changes.settings.oldValue || {});
    const after = (changes.settings.newValue || {});
    if (after.syncGroups && !before.syncGroups) pullGroups();
    if (after.notifyEvery !== before.notifyEvery) schedule();
  }
});

// ---------- Messages de la page de gestion ----------
api.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.target !== "background") return false;
  const run = {
    backupNow: () => autoBackup(true),
    cloudBackupNow: async () => {
      await api.storage.local.remove("bkSig");
      await cloudBackup();
    },
    checkNow: () => checkNotifications(),
    syncNow: async () => {
      await pullGroups();
      await pushGroups();
    },
  }[msg.type];
  if (!run) return false;
  run().then(
    () => sendResponse({ ok: true }),
    (e) => sendResponse({ ok: false, error: String(e.message || e) })
  );
  return true;
});

schedule();
pullGroups();
setTimeout(() => cloudBackup().catch(() => {}), 15000);
