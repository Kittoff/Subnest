// Page de gestion : groupes, recherche, vidéos récentes, import / export.
"use strict";

const state = {
  data: emptyData(),
  view: { group: "all", q: "", sort: "title", tab: "channels" },
  settings: { ...DEFAULT_SETTINGS },
  activity: {}, // id → date de la dernière vidéo (0 = aucune vidéo)
  freq: {}, // id → vidéos par mois (sur les 90 derniers jours)
  chWatch: {}, // id → { last, n } : dernière fois que vous avez regardé la chaîne
  progress: {}, // vidéos commencées
  lastUnsub: null, // dernier désabonnement en masse { ids, at }
  selected: new Set(),
  job: null,
  busy: false,
  selfWrites: 0,
  feedCache: new Map(),
  renderToken: 0,
};
const $ = (s) => document.querySelector(s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// replaceChildren sans les valeurs vides (sinon "null" s'affiche en texte)
const fill = (el, ...kids) => el.replaceChildren(...kids.flat(Infinity).filter((k) => k != null && k !== false));

// ---------- Stockage ----------
async function save() {
  state.indexDirty = true;
  state.selfWrites++;
  await api.storage.local.set({ data: state.data });
}

function groupById(id) {
  return state.data.groups.find((g) => g.id === id);
}

function groupsOfMap() {
  const m = new Map();
  for (const g of state.data.groups) for (const id of g.channelIds) {
    if (!m.has(id)) m.set(id, []);
    m.get(id).push(g);
  }
  return m;
}

// ---------- Notifications ----------
let toastTimer = null;
function toast(msg, { error = false, action = null, duration = 5000 } = {}) {
  if (error) logDiag("gestionnaire", msg);
  const el = $("#toast");
  fill(el, h("span", null, msg));
  if (action) el.append(h("button", { onclick: () => { el.hidden = true; action.run(); } }, action.label));
  el.append(h("button", { onclick: () => (el.hidden = true), title: tr("close") }, "✕"));
  el.className = "toast" + (error ? " error" : "");
  el.hidden = false;
  clearTimeout(toastTimer);
  if (duration) toastTimer = setTimeout(() => (el.hidden = true), action ? duration * 3 : duration);
}

function setBusy(on) {
  state.busy = on;
  for (const id of ["#btn-sync", "#btn-import"]) $(id).disabled = on;
}

// ---------- Communication avec l'onglet YouTube ----------
async function ping(tabId) {
  try {
    const r = await api.tabs.sendMessage(tabId, { target: "yt-content", type: "ping" });
    return !!(r && r.ok);
  } catch (_) {
    return false;
  }
}

async function getYouTubeTab() {
  const tabs = await api.tabs.query({ url: "https://www.youtube.com/*" });
  for (const t of tabs) if (!t.discarded && (await ping(t.id))) return { tabId: t.id, created: false };
  const t = await api.tabs.create({ url: "https://www.youtube.com/feed/channels", active: false });
  for (let i = 0; i < 60; i++) {
    await sleep(500);
    if (await ping(t.id)) return { tabId: t.id, created: true };
  }
  throw new Error(tr("errNoYtTab"));
}

async function send(tabId, msg) {
  const r = await api.tabs.sendMessage(tabId, { target: "yt-content", ...msg });
  if (!r || !r.ok) throw new Error((r && r.error) || tr("errNoReply"));
  return r;
}

// ---------- Synchronisation ----------
async function doSync({ quiet = false } = {}) {
  if (state.busy) return;
  setBusy(true);
  if (!quiet) toast(tr("syncReading"), { duration: 0 });
  let tab = null;
  try {
    tab = await getYouTubeTab();
    const res = await send(tab.tabId, { type: "sync" });
    const fresh = await loadData();
    const r = mergeSync(fresh, res.channels || []);
    const ruled = applyRules(fresh, await readFeeds(Object.keys(fresh.channels)));
    state.data = fresh;
    await save();
    render();
    toast(tr("syncDone", r.count) + (r.first ? "" : ` (${tr("syncDelta", r.added, r.removed)})`) + "." + (ruled ? " " + tr("ruledN", ruled) : ""));
  } catch (e) {
    toast(String(e.message || e), { error: true, duration: 10000 });
  } finally {
    if (tab && tab.created) api.tabs.remove(tab.tabId).catch(() => {});
    setBusy(false);
  }
}

// ---------- Import ----------
async function doImport(file) {
  let parsed;
  try {
    parsed = parseImport(await file.text());
  } catch (e) {
    toast(tr("fileUnreadable", e.message || e), { error: true });
    return;
  }
  if (!parsed.channels.length) {
    toast(tr("importNone"), { error: true });
    return;
  }
  if (!state.data.lastSync) await doSync({ quiet: true });
  setBusy(true);
  let tab = null;
  try {
    let entries = parsed.channels;
    const toResolve = entries.filter((e) => !e.id);
    if (toResolve.length) {
      toast(tr("resolving", toResolve.length), { duration: 0 });
      tab = await getYouTubeTab();
      const r = await send(tab.tabId, { type: "resolve", inputs: toResolve.map((e) => e.input) });
      const byInput = new Map(r.results.map((x) => [x.input, x]));
      entries = entries
        .map((e) => {
          if (e.id) return e;
          const x = byInput.get(e.input);
          return x && x.ok ? { id: x.id, title: e.title || x.title, handle: x.handle, thumb: x.thumb } : null;
        })
        .filter(Boolean);
    }
    const now = Date.now();
    const ids = [];
    for (const e of entries) {
      if (ids.includes(e.id)) continue;
      ids.push(e.id);
      const old = state.data.channels[e.id];
      if (old) {
        old.title = old.title || e.title || "";
        old.handle = old.handle || e.handle || "";
        old.thumb = old.thumb || e.thumb || "";
      } else {
        state.data.channels[e.id] = {
          id: e.id,
          title: e.title || "",
          handle: e.handle || "",
          thumb: e.thumb || "",
          subscribed: false,
          addedAt: now,
        };
      }
    }
    // Groupes (sauvegarde .json de cette extension) : fusion par nom
    let groupsMerged = 0;
    for (const g of parsed.groups) {
      const members = (g.channelIds || []).filter((id) => state.data.channels[id]);
      let target = state.data.groups.find((x) => norm(x.name) === norm(g.name));
      if (!target) {
        target = { id: uid(), name: String(g.name).slice(0, 60), color: g.color || nextColor(), channelIds: [] };
        state.data.groups.push(target);
      }
      for (const id of members) if (!target.channelIds.includes(id)) target.channelIds.push(id);
      groupsMerged++;
    }
    await save();
    render();
    const missing = ids.filter((id) => !state.data.channels[id].subscribed);
    const lost = parsed.channels.length - entries.length;
    let msg = tr("importedN", ids.length);
    if (groupsMerged) msg += ", " + tr("importedGroups", groupsMerged);
    if (lost) msg += ", " + tr("importedLost", lost);
    msg += ". " + (missing.length ? tr("importMissing", missing.length) : tr("importAllSubbed"));
    toast(msg, {
      duration: 8000,
      action: missing.length ? { label: tr("subscribeToN", missing.length), run: () => startJob("subscribe", missing) } : null,
    });
  } catch (e) {
    toast(String(e.message || e), { error: true, duration: 10000 });
  } finally {
    if (tab && tab.created) api.tabs.remove(tab.tabId).catch(() => {});
    setBusy(false);
  }
}

// ---------- Abonnement / désabonnement en lot ----------
async function startJob(action, ids) {
  if (!ids.length) return;
  if (state.job && state.job.status === "running" && !isStale(state.job)) {
    toast(tr("jobBusy"), { error: true });
    return;
  }
  const minutes = Math.max(1, Math.round((ids.length * 2.5) / 60));
  const ok = confirm(tr(action === "subscribe" ? "confirmSub" : "confirmUnsub", ids.length, minutes));
  if (!ok) return;
  try {
    const { tabId } = await getYouTubeTab();
    await send(tabId, { type: "runJob", action, channelIds: ids });
  } catch (e) {
    toast(String(e.message || e), { error: true, duration: 10000 });
  }
}

const isStale = (job) => job.status === "running" && Date.now() - (job.updatedAt || job.startedAt) > 90000;

async function applyJobIfNeeded() {
  const job = state.job;
  if (!job || job.applied || (job.status === "running" && !isStale(job))) return;
  const value = job.action === "subscribe";
  for (const id of job.ok || []) if (state.data.channels[id]) state.data.channels[id].subscribed = value;
  if (!value && (job.ok || []).length) {
    state.lastUnsub = { ids: job.ok.slice(), at: Date.now() };
    await api.storage.local.set({ lastUnsub: state.lastUnsub });
  }
  job.applied = true;
  if (isStale(job)) job.status = "interrupted";
  await save();
  await api.storage.local.set({ job });
  render();
}

function renderJob() {
  const el = $("#job-banner");
  const job = state.job;
  if (!job) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  const label = tr(job.action === "subscribe" ? "jobLabelSub" : "jobLabelUnsub");
  const pct = job.total ? Math.round((job.done / job.total) * 100) : 100;
  const fails = job.failed ? job.failed.length : 0;
  const stale = isStale(job);
  let msg;
  if (job.status === "running" && !stale) msg = tr("jobRunning", label, job.done, job.total) + (fails ? ` (${tr("jobFails", fails)})` : "");
  else if (job.status === "done") msg = tr("jobDone", label, job.ok.length) + (fails ? ", " + tr("jobFails", fails) : "") + ".";
  else if (job.status === "cancelled") msg = tr("jobCancelled", label, job.done, job.total);
  else if (stale || job.status === "interrupted") msg = tr("jobInterrupted", label, job.done, job.total);
  else msg = tr("jobStopped", label, job.error || tr("errGeneric"), job.ok.length);

  const running = job.status === "running" && !stale;
  fill(el, 
    h("div", { class: "grow" }, h("div", null, msg), running ? h("div", { class: "progress" }, h("div", { style: { width: pct + "%" } })) : null),
    !running && job.action === "unsubscribe" && (job.ok || []).length
      ? h("button", { onclick: () => startJob("subscribe", job.ok.slice()) }, tr("undoUnsub", job.ok.length))
      : null,
    running
      ? h("button", { onclick: () => api.storage.local.set({ jobCancel: true }) }, tr("cancel"))
      : h("button", { onclick: () => api.storage.local.remove(["job", "jobCancel"]) }, tr("close"))
  );
}

// ---------- Groupes ----------
function nextColor() {
  return GROUP_COLORS[state.data.groups.length % GROUP_COLORS.length];
}

async function createGroup(name) {
  name = name.trim().slice(0, 60);
  if (!name) return null;
  const g = { id: uid(), name, color: nextColor(), channelIds: [] };
  state.data.groups.push(g);
  await save();
  return g;
}

async function addToGroup(gid, ids) {
  const g = groupById(gid);
  if (!g) return;
  let n = 0;
  for (const id of ids) if (!g.channelIds.includes(id)) { g.channelIds.push(id); n++; }
  if (g.excluded) g.excluded = g.excluded.filter((id) => !ids.includes(id));
  await save();
  render();
  toast(tr("addedToGroup", n, g.name), { duration: 2500 });
}

async function removeFromGroup(gid, ids) {
  const g = groupById(gid);
  if (!g) return;
  const set = new Set(ids);
  g.channelIds = g.channelIds.filter((id) => !set.has(id));
  // Retrait manuel : les règles automatiques ne remettront pas ces chaînes
  if (ruleKeywords(g).length) g.excluded = [...new Set([...(g.excluded || []), ...ids])];
  await save();
  render();
}

async function renameGroup(g) {
  const name = prompt(tr("promptRename"), g.name);
  if (name && name.trim()) {
    g.name = name.trim().slice(0, 60);
    await save();
    render();
  }
}

async function deleteGroup(g) {
  if (!confirm(tr("confirmDeleteGroup", g.name))) return;
  state.data.groups = state.data.groups.filter((x) => x.id !== g.id);
  if (state.view.group === g.id) state.view.group = "all";
  await save();
  render();
}

async function cycleColor(g) {
  const i = GROUP_COLORS.indexOf(g.color);
  g.color = GROUP_COLORS[(i + 1) % GROUP_COLORS.length];
  await save();
  render();
}

async function moveGroup(g, dir) {
  const arr = state.data.groups;
  const i = arr.indexOf(g);
  const j = i + dir;
  if (j < 0 || j >= arr.length) return;
  [arr[i], arr[j]] = [arr[j], arr[i]];
  await save();
  render();
}

async function forgetChannels(ids) {
  const list = ids.filter((id) => state.data.channels[id] && !state.data.channels[id].subscribed);
  if (!list.length) return;
  if (!confirm(tr("confirmForget", list.length))) return;
  const set = new Set(list);
  for (const id of list) delete state.data.channels[id];
  for (const g of state.data.groups) g.channelIds = g.channelIds.filter((id) => !set.has(id));
  list.forEach((id) => state.selected.delete(id));
  await save();
  render();
}

// ---------- Filtrage ----------
function searchIndex() {
  if (!state.index || state.indexDirty) {
    state.index = buildSearchIndex(Object.values(state.data.channels), state.titles || {});
    state.indexDirty = false;
  }
  return state.index;
}

function currentChannels(opts = {}) {
  const all = Object.values(state.data.channels);
  const gm = groupsOfMap();
  const v = state.view;
  let list;
  if (v.group === "all") list = all.filter((c) => c.subscribed);
  else if (v.group === "none") list = all.filter((c) => c.subscribed && !gm.has(c.id));
  else if (v.group === "unsub") list = all.filter((c) => !c.subscribed);
  else if (v.group === "inactive") {
    const limit = Date.now() - state.settings.inactiveMonths * 30 * 86400000;
    list = all.filter((c) => c.subscribed && state.activity[c.id] !== undefined && state.activity[c.id] < limit);
  } else if (v.group === "stats" || v.group === "progress") list = all.filter((c) => c.subscribed);
  else {
    const g = groupById(v.group);
    list = g ? g.channelIds.map((id) => state.data.channels[id]).filter(Boolean) : [];
  }
  state.reasons = {};
  let relevance = false;
  if (v.q && !opts.noQuery) {
    const res = smartSearch(list, searchIndex(), v.q);
    res.forEach((r) => (state.reasons[r.c.id] = r.reasons));
    list = res.map((r) => r.c);
    relevance = v.sort === "title";
  }
  const wf = v.watchFilter || "any";
  if (wf !== "any") {
    const last = (c) => (state.chWatch[c.id] && state.chWatch[c.id].last) || 0;
    if (wf === "never") list = list.filter((c) => !last(c));
    else {
      const limit = Date.now() - Number(wf) * 30 * 86400000;
      list = list.filter((c) => last(c) < limit);
    }
  }
  const coll = new Intl.Collator(UI_LANG, { sensitivity: "base", numeric: true });
  if (relevance) { /* déjà trié par pertinence */ }
  else if (v.sort === "title") list.sort((a, b) => coll.compare(a.title || a.id, b.title || b.id));
  else if (v.sort === "recent") list.sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0) || coll.compare(a.title || a.id, b.title || b.id));
  if (v.group === "inactive") list.sort((a, b) => (state.activity[a.id] || 0) - (state.activity[b.id] || 0));
  else if (v.sort === "groups") list.sort((a, b) => (gm.get(b.id) || []).length - (gm.get(a.id) || []).length || coll.compare(a.title, b.title));
  else if (v.sort === "lastWatched") {
    const last = (c) => (state.chWatch[c.id] && state.chWatch[c.id].last) || 0;
    list.sort((a, b) => last(a) - last(b) || coll.compare(a.title, b.title));
  } else if (v.sort === "lastVideo") {
    const lv = (c) => (state.activity[c.id] === undefined ? Infinity : state.activity[c.id]);
    list.sort((a, b) => lv(a) - lv(b));
  } else if (v.sort === "frequency") {
    const f = (c) => (state.freq[c.id] === undefined ? -1 : state.freq[c.id]);
    list.sort((a, b) => f(b) - f(a) || coll.compare(a.title, b.title));
  }
  return list;
}

function viewName() {
  const g = state.view.group;
  if (g === "all") return tr("viewAll");
  if (g === "none") return tr("viewNone");
  if (g === "unsub") return tr("viewUnsub");
  if (g === "inactive") return tr("viewInactive");
  if (g === "stats") return tr("viewStats");
  if (g === "progress") return tr("inProgress");
  const grp = groupById(g);
  return grp ? grp.name : "";
}

// ---------- Rendu ----------
function render() {
  renderStats();
  renderSidebar();
  renderBulk();
  renderMain();
  renderJob();
}

function renderStats() {
  const subs = Object.values(state.data.channels).filter((c) => c.subscribed).length;
  $("#stats").textContent =
    tr("statsLine", subs, state.data.groups.length, timeAgo(state.data.lastSync));
}

function navItem(key, label, count, extra = {}) {
  return h(
    "li",
    {
      class: state.view.group === key ? "active" : "",
      onclick: () => {
        state.view.group = key;
        state.selected.clear();
        render();
      },
      ...extra,
    },
    extra.lead || null,
    h("span", { class: "name", title: label }, label),
    h("span", { class: "count" }, String(count)),
    extra.tail || null
  );
}

function dropHandlers(gid) {
  return {
    ondragover: (e) => {
      e.preventDefault();
      e.currentTarget.classList.add("drop");
    },
    ondragleave: (e) => e.currentTarget.classList.remove("drop"),
    ondrop: (e) => {
      e.preventDefault();
      e.currentTarget.classList.remove("drop");
      try {
        const ids = JSON.parse(e.dataTransfer.getData("text/plain"));
        if (Array.isArray(ids)) addToGroup(gid, ids);
      } catch (_) { /* pas des chaînes */ }
    },
  };
}

function renderSidebar() {
  const all = Object.values(state.data.channels);
  const gm = groupsOfMap();
  const subs = all.filter((c) => c.subscribed);
  const nav = [
    navItem("all", tr("viewAll"), subs.length),
    navItem("none", tr("viewNone"), subs.filter((c) => !gm.has(c.id)).length),
  ];
  const unsub = all.filter((c) => !c.subscribed).length;
  if (unsub) nav.push(navItem("unsub", tr("viewUnsub"), unsub));
  const limit = Date.now() - state.settings.inactiveMonths * 30 * 86400000;
  const inactive = subs.filter((c) => state.activity[c.id] !== undefined && state.activity[c.id] < limit).length;
  nav.push(navItem("inactive", tr("viewInactive"), Object.keys(state.activity).length ? inactive : "?"));
  nav.push(navItem("stats", tr("viewStats"), ""));
  const nProg = Object.keys(state.progress || {}).length;
  if (nProg) nav.push(navItem("progress", tr("inProgress"), nProg));
  fill($("#nav"), ...nav);

  const stop = (fn) => (e) => {
    e.stopPropagation();
    fn();
  };
  fill($("#groups"), 
    ...state.data.groups.map((g, i) =>
      navItem(g.id, g.name, g.channelIds.length, {
        ...dropHandlers(g.id),
        lead: g.icon
          ? h("button", { class: "emoji", title: tr("editGroup"), onclick: stop(() => editGroup(g)) }, g.icon)
          : h("button", { class: "dot", style: { background: g.color }, title: tr("changeColor"), onclick: stop(() => cycleColor(g)) }),
        tail: [
          i > 0 ? h("button", { class: "mini", title: tr("moveUp"), onclick: stop(() => moveGroup(g, -1)) }, "↑") : null,
          i < state.data.groups.length - 1 ? h("button", { class: "mini", title: tr("moveDown"), onclick: stop(() => moveGroup(g, 1)) }, "↓") : null,
          h("button", { class: "mini", title: tr("editGroupHint"), onclick: stop(() => editGroup(g)) }, "✎"),
          h("button", { class: "mini", title: tr("delete"), onclick: stop(() => deleteGroup(g)) }, "🗑"),
        ],
      })
    )
  );
}

function renderBulk() {
  const el = $("#bulk");
  const ids = [...state.selected].filter((id) => state.data.channels[id]);
  if (!ids.length || state.view.tab !== "channels") {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  const unsub = ids.filter((id) => !state.data.channels[id].subscribed);
  const subd = ids.filter((id) => state.data.channels[id].subscribed);
  const sel = h(
    "select",
    {
      onchange: async (e) => {
        const v = e.target.value;
        e.target.value = "";
        if (v === "__new") {
          const name = prompt(tr("promptNewGroup"));
          const g = name && (await createGroup(name));
          if (g) addToGroup(g.id, ids);
        } else if (v) addToGroup(v, ids);
      },
    },
    h("option", { value: "" }, tr("addToGroupMenu")),
    state.data.groups.map((g) => h("option", { value: g.id }, g.name)),
    h("option", { value: "__new" }, tr("newGroupMenu"))
  );
  const inGroup = groupById(state.view.group);
  fill(el, 
    h("strong", null, tr("nSelected", ids.length)),
    sel,
    inGroup ? h("button", { onclick: () => removeFromGroup(inGroup.id, ids) }, tr("removeFromX", inGroup.name)) : null,
    unsub.length ? h("button", { onclick: () => startJob("subscribe", unsub) }, tr("subscribeN", unsub.length)) : null,
    subd.length ? h("button", { class: "danger", onclick: () => startJob("unsubscribe", subd) }, tr("unsubscribeN", subd.length)) : null,
    unsub.length ? h("button", { onclick: () => forgetChannels(unsub) }, tr("forgetN", unsub.length)) : null,
    h("button", { onclick: () => { state.selected.clear(); render(); } }, tr("deselectAll"))
  );
}

function renderQuickFilters() {
  const el = $("#quick-filters");
  if (state.view.tab !== "channels" || ["stats", "progress"].includes(state.view.group) || !Object.keys(state.data.channels).length) {
    el.hidden = true;
    return;
  }
  const base = currentChannels({ noQuery: true });
  const chips = quickFilterChips(base, searchIndex(), UI_LANG);
  const subs = Object.values(state.data.channels).filter((c) => c.subscribed);
  const known = subs.filter((c) => state.titles && state.titles[c.id]).length;
  const q = norm(state.view.q || "");
  el.hidden = false;
  fill(el,
    h("span", { class: "qf-label" }, tr("quickFilters")),
    chips.map((c) =>
      h("button", {
        class: "qf-chip" + (q === norm(c.q) ? " on" : ""),
        onclick: () => {
          state.view.q = q === norm(c.q) ? "" : c.q;
          $("#search").value = state.view.q;
          state.selected.clear();
          render();
        },
      }, c.label, h("span", { class: "qf-n" }, String(c.n)))),
    !chips.length ? h("span", { class: "muted" }, tr("noQuickFilters")) : null,
    subs.length && known < subs.length * 0.6
      ? h("button", { class: "qf-improve", title: tr("improveSearchTip"), onclick: analyzeActivity }, "✨ " + tr("improveSearch"))
      : null);
}

function renderMain() {
  renderQuickFilters();
  document.querySelectorAll(".tab").forEach((b) => b.classList.toggle("active", b.dataset.tab === state.view.tab));
  $("#video-toggles").hidden = state.view.tab === "channels";
  $("#sort").hidden = state.view.tab !== "channels";
  $("#watch-filter").hidden = state.view.tab !== "channels";
  $("#search").hidden = state.view.tab === "columns";
  const list = currentChannels();
  const title = $("#view-title");
  const content = $("#content");

  if (!Object.keys(state.data.channels).length) {
    fill(title, );
    fill(content, 
      h("div", { class: "empty" },
        h("p", null, tr("emptyTitle")),
        h("p", null, tr("emptyText")),
        h("button", { class: "primary", onclick: () => doSync() }, tr("syncWithYt")),
        " ",
        h("button", { onclick: () => $("#file-input").click() }, tr("restoreFromFile")))
    );
    return;
  }

  if (state.view.tab === "columns") {
    fill(title, tr("columnsView"), h("span", { class: "muted" }, " · " + tr("columnsSub")));
    renderColumns(content);
    return;
  }

  if (state.view.group === "progress") {
    fill(title, tr("inProgress"));
    renderProgressView(content);
    return;
  }

  if (state.view.group === "stats") {
    fill(title, tr("viewStats"));
    renderStatsView(content);
    return;
  }

  if (state.view.tab === "videos") {
    fill(title, viewName(), h("span", { class: "muted" }, " · " + tr("nChannels", list.length)));
    renderVideos(list, content);
    return;
  }

  const allSelected = list.length > 0 && list.every((c) => state.selected.has(c.id));
  fill(title, 
    viewName(),
    h("span", { class: "muted" }, ` · ${list.length}`),
    list.length
      ? h("label", null, h("input", {
          type: "checkbox",
          checked: allSelected,
          onchange: (e) => {
            list.forEach((c) => (e.target.checked ? state.selected.add(c.id) : state.selected.delete(c.id)));
            render();
          },
        }), " " + tr("selectAll"))
      : null,
    list.length ? quickSelect(list) : null
  );

  const undoIds = state.lastUnsub ? state.lastUnsub.ids.filter((id) => state.data.channels[id] && !state.data.channels[id].subscribed) : [];
  const inactiveBar = state.view.group === "inactive" ? inactiveControls()
    : trackingBanner() ? trackingBanner()
    : state.view.group === "unsub" && undoIds.length
      ? h("div", { class: "inactive-bar" },
          h("button", { class: "primary", onclick: () => startJob("subscribe", undoIds) }, tr("undoUnsub", undoIds.length)),
          h("span", { class: "muted" }, tr("undoUnsubHint", timeAgo(state.lastUnsub.at))))
      : null;

  if (!list.length) {
    fill(content, inactiveBar, h("div", { class: "empty" },
      state.view.group === "inactive" ? (Object.keys(state.activity).length ? tr("noInactive") : tr("runAnalysisHint")) :
      state.view.q ? tr("noMatch") :
      groupById(state.view.group) ? tr("groupEmpty") :
      tr("nothingHere")));
    return;
  }

  const gm = groupsOfMap();
  const cards = list.map((c) => channelCard(c, gm.get(c.id) || []));
  fill(content, inactiveBar, h("div", { class: "grid" }, cards));
}

function channelCard(c, groups) {
  const selected = state.selected.has(c.id);
  const available = state.data.groups.filter((g) => !groups.includes(g));
  return h(
    "div",
    {
      class: "card" + (selected ? " selected" : ""),
      draggable: "true",
      ondragstart: (e) => {
        const ids = selected ? [...state.selected] : [c.id];
        e.dataTransfer.setData("text/plain", JSON.stringify(ids));
        e.dataTransfer.effectAllowed = "copy";
      },
    },
    h("input", {
      type: "checkbox",
      checked: selected,
      title: tr("select"),
      onchange: (e) => {
        e.target.checked ? state.selected.add(c.id) : state.selected.delete(c.id);
        e.target.closest(".card").classList.toggle("selected", e.target.checked);
        renderBulk();
      },
    }),
    h("img", { class: "avatar", src: c.thumb || "icons/icon48.png", alt: "", loading: "lazy", referrerpolicy: "no-referrer" }),
    h(
      "div",
      { style: { minWidth: "0" } },
      h("a", { class: "title", href: channelUrl(c), target: "_blank", rel: "noopener", title: c.title }, c.title || c.id),
      h("div", { class: "handle" }, c.handle || c.id),
      channelInfoLine(c),
      state.view.q && (state.reasons[c.id] || []).length
        ? h("div", { class: "reasons" }, state.reasons[c.id].slice(0, 3).map((r) => h("span", { class: "reason" }, reasonLabel(r))))
        : null,
      h(
        "div",
        { class: "chips" },
        c.subscribed ? null : h("span", { class: "badge", title: tr("notSubscribedTip") }, tr("notSubscribed")),
        groups.map((g) =>
          h("span", { class: "chip" },
            h("span", { class: "cdot", style: { background: g.color } }),
            g.name,
            h("button", { class: "x", title: tr("removeFromX", g.name), onclick: () => removeFromGroup(g.id, [c.id]) }, "×"))
        ),
        state.data.groups.length && available.length
          ? h("select", {
              class: "add-group",
              title: tr("addToAGroup"),
              onchange: (e) => e.target.value && addToGroup(e.target.value, [c.id]),
            },
            h("option", { value: "" }, tr("plusGroup")),
            available.map((g) => h("option", { value: g.id }, g.name)))
          : null
      )
    )
  );
}

// ---------- Infos d'une chaîne : dernière vue, rythme, dernière vidéo ----------
function channelInfoLine(c) {
  const parts = [];
  const w = state.chWatch[c.id];
  if (w && w.last) parts.push(tr("watchedAgo", timeAgo(w.last)));
  else if (c.subscribed) parts.push(tr("neverWatched"));
  if (state.freq[c.id] !== undefined) parts.push(tr("perMonth", state.freq[c.id]));
  if (state.activity[c.id] !== undefined) parts.push(state.activity[c.id] ? tr("lastVideo", timeAgo(state.activity[c.id])) : tr("noVideoPublished"));
  if (c.addedAt && state.view.sort === "recent") parts.unshift(tr("addedOn", new Date(c.addedAt).toLocaleDateString(UI_LANG)));
  if (!parts.length) return null;
  const stale = state.activity[c.id] !== undefined && state.activity[c.id] < Date.now() - state.settings.inactiveMonths * 30 * 86400000;
  return h("div", { class: "activity" + (stale ? " stale" : ""), title: state.trackingSince ? tr("trackingSince", new Date(state.trackingSince).toLocaleDateString(UI_LANG)) : "" }, parts.join(" · "));
}

// ---------- Sélection rapide ----------
function quickSelect(list) {
  const months = (m) => Date.now() - m * 30 * 86400000;
  const lastW = (c) => (state.chWatch[c.id] && state.chWatch[c.id].last) || 0;
  const apply = (ids, replace = true) => {
    if (replace) state.selected.clear();
    ids.forEach((id) => state.selected.add(id));
    render();
    toast(tr("nSelected", state.selected.size), { duration: 2000 });
  };
  return h("select", {
      class: "quick-select",
      onchange: (e) => {
        const v = e.target.value;
        e.target.value = "";
        if (v === "visible") apply(list.map((c) => c.id));
        else if (v === "none") apply([]);
        else if (v === "invert") apply(list.filter((c) => !state.selected.has(c.id)).map((c) => c.id));
        else if (v === "never") apply(list.filter((c) => !lastW(c)).map((c) => c.id));
        else if (v === "notWatched6") apply(list.filter((c) => lastW(c) < months(6)).map((c) => c.id));
        else if (v === "inactive6") apply(list.filter((c) => state.activity[c.id] !== undefined && state.activity[c.id] < months(6)).map((c) => c.id));
        else if (v === "except") pickGroupsThen((gids) => {
          const excluded = new Set(state.data.groups.filter((g) => gids.includes(g.id)).flatMap((g) => g.channelIds));
          apply(list.filter((c) => !excluded.has(c.id)).map((c) => c.id));
        });
      },
    },
    h("option", { value: "" }, tr("quickSelect")),
    h("option", { value: "visible" }, tr("qsVisible")),
    h("option", { value: "invert" }, tr("qsInvert")),
    h("option", { value: "never" }, tr("qsNever")),
    h("option", { value: "notWatched6" }, tr("qsNotWatched6")),
    h("option", { value: "inactive6" }, tr("qsInactive6")),
    state.data.groups.length ? h("option", { value: "except" }, tr("qsExcept")) : null,
    h("option", { value: "none" }, tr("qsNone")));
}

function pickGroupsThen(cb) {
  const dlg = $("#group-dialog");
  const boxes = state.data.groups.map((g) => ({ g, box: h("input", { type: "checkbox" }) }));
  fill($("#group-body"),
    h("h3", null, tr("qsExceptTitle")),
    h("p", { class: "muted" }, tr("qsExceptHint")),
    boxes.map(({ g, box }) => h("label", { class: "setting" }, box, g.icon ? g.icon + " " : null, g.name)),
    h("div", { class: "row-actions spread" }, h("span"),
      h("button", { class: "primary", onclick: () => { dlg.close(); cb(boxes.filter((b) => b.box.checked).map((b) => b.g.id)); } }, tr("select"))));
  dlg.showModal();
}

// ---------- Vidéos en cours ----------
function renderProgressView(content) {
  const list = Object.values(state.progress || {}).sort((a, b) => b.at - a.at);
  if (!list.length) {
    fill(content, h("div", { class: "empty" }, tr("noProgress")));
    return;
  }
  fill(content,
    h("div", { class: "video-actions" },
      h("button", { onclick: async () => { if (confirm(tr("clearProgressConfirm"))) await api.storage.local.set({ inprogress: {} }); } }, tr("clearProgress"))),
    h("div", { class: "videos" },
      list.map((v) =>
        h("div", { class: "video" },
          h("div", { class: "thumbwrap" },
            h("a", { href: `https://www.youtube.com/watch?v=${v.vid}&t=${Math.max(0, v.t - 3)}s`, target: "_blank", rel: "noopener" },
              h("img", { src: `https://i.ytimg.com/vi/${v.vid}/mqdefault.jpg`, alt: "", loading: "lazy", referrerpolicy: "no-referrer" })),
            h("span", { class: "tag tag-right" }, tr("remaining", fmtDuration(v.d - v.t))),
            h("div", { class: "pbar" }, h("div", { style: { width: Math.round((v.t / v.d) * 100) + "%" } })),
            h("button", { class: "seen-btn", title: tr("removeFromProgress"), onclick: async () => {
              const p = await loadProgress();
              delete p[v.vid];
              await api.storage.local.set({ inprogress: p });
            } }, "✕")),
          h("div", { class: "vt", title: v.title }, v.title),
          h("div", { class: "vm" }, `${v.channelTitle || ""} · ${tr("resumeAt", fmtDuration(v.t), fmtDuration(v.d))} · ${timeAgo(v.at)}`)))));
}

// ---------- Chaînes inactives ----------
async function loadActivity() {
  const ids = Object.values(state.data.channels).filter((c) => c.subscribed).map((c) => c.id);
  const cache = await readFeeds(ids);
  state.activity = {};
  state.freq = {};
  state.titles = {};
  state.indexDirty = true;
  const since = Date.now() - 90 * 86400000;
  for (const id of ids) {
    if (!cache[id] || cache[id].error) continue;
    state.activity[id] = lastVideoAt(cache[id]);
    state.titles[id] = (cache[id].items || []).slice(0, 15).map((v) => v.title);
    const recent = (cache[id].items || []).filter((v) => v.published > since && !v.short).length;
    state.freq[id] = Math.round((recent / 3) * 10) / 10; // vidéos par mois
  }
}

// Anciennes versions : toutes les chaînes de la première synchro avaient la même date d'ajout → date inconnue
async function fixAddedDates() {
  const chans = Object.values(state.data.channels);
  if (state.data.addedFixed || chans.length < 5) return;
  const counts = {};
  chans.forEach((c) => (counts[c.addedAt || 0] = (counts[c.addedAt || 0] || 0) + 1));
  const [top, n] = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  if (Number(top) && n >= chans.length * 0.3) chans.forEach((c) => { if (String(c.addedAt) === top) c.addedAt = 0; });
  state.data.addedFixed = true;
  await save();
}

// ---------- Import de l'historique YouTube (dernière vue de chaque chaîne) ----------
async function importHistory() {
  if (state.busy) return;
  setBusy(true);
  toast(tr("historyImporting"), { duration: 0 });
  let tab = null;
  try {
    tab = await getYouTubeTab();
    const res = await send(tab.tabId, { type: "watchHistory", maxPages: 80 });
    const w = await loadChWatch();
    let updated = 0;
    for (const [id, ts] of Object.entries(res.channels || {})) {
      const e = w[id] || { n: 0 };
      if (!e.last || e.last < ts) {
        w[id] = { last: ts, n: Math.max(e.n || 0, 1) };
        updated++;
      }
    }
    await api.storage.local.set({ chWatch: w, historyImportedAt: Date.now() });
    await loadTracking();
    render();
    toast(res.videos ? tr("historyImported", res.videos, Object.keys(res.channels || {}).length) : tr("historyEmpty"), { duration: 8000, error: !res.videos });
  } catch (e) {
    toast(String(e.message || e), { error: true, duration: 10000 });
  } finally {
    if (tab && tab.created) api.tabs.remove(tab.tabId).catch(() => {});
    setBusy(false);
  }
}

function trackingBanner() {
  const v = state.view;
  if (v.tab !== "channels") return null;
  if (v.sort === "recent" && !Object.values(state.data.channels).some((c) => c.addedAt)) {
    return h("div", { class: "inactive-bar" }, h("span", { class: "muted" }, tr("addedUnknownHint")));
  }
  const needs = (v.watchFilter && v.watchFilter !== "any") || v.sort === "lastWatched";
  if (!needs || state.historyImportedAt) return null;
  return h("div", { class: "inactive-bar" },
    h("button", { class: "primary", onclick: importHistory }, tr("importHistory")),
    h("span", { class: "muted" }, tr("importHistoryHint", state.trackingSince ? new Date(state.trackingSince).toLocaleDateString(UI_LANG) : "—")));
}

async function loadTracking() {
  const r = await api.storage.local.get(["chWatch", "inprogress", "lastUnsub", "trackingSince", "historyImportedAt"]);
  state.historyImportedAt = r.historyImportedAt || null;
  state.chWatch = r.chWatch || {};
  state.progress = r.inprogress || {};
  state.lastUnsub = r.lastUnsub || null;
  state.trackingSince = r.trackingSince || null;
}

let analyzing = false;
async function analyzeActivity() {
  if (analyzing) return;
  if (!(await hasPermission())) return toast(tr("allowYtFirst"), { error: true });
  analyzing = true;
  const ids = Object.values(state.data.channels).filter((c) => c.subscribed).map((c) => c.id);
  let done = 0;
  const label = () => toast(tr("analyzing", done, ids.length), { duration: 0 });
  label();
  try {
    // les flux de moins de 24 h sont réutilisés
    await refreshFeeds(ids, { maxAge: 24 * 3600 * 1000, concurrency: 6, onEach: () => { done++; if (done % 10 === 0) label(); } });
    await loadActivity();
    render();
    const limit = Date.now() - state.settings.inactiveMonths * 30 * 86400000;
    const n = Object.values(state.activity).filter((t) => t < limit).length;
    toast(tr("analysisDone", n, state.settings.inactiveMonths));
  } finally {
    analyzing = false;
  }
}

function inactiveControls() {
  const analyzed = Object.keys(state.activity).length;
  const subs = Object.values(state.data.channels).filter((c) => c.subscribed).length;
  return h("div", { class: "inactive-bar" },
    h("span", null, tr("noNewVideoSince") + " "),
    h("select", { onchange: (e) => { saveSettings({ inactiveMonths: Number(e.target.value) }); } },
      [3, 6, 12, 24].map((m) => h("option", { value: String(m), selected: state.settings.inactiveMonths === m }, m === 12 ? tr("oneYear") : m === 24 ? tr("twoYears") : tr("nMonths", m)))),
    h("button", { class: "primary", onclick: analyzeActivity }, analyzed ? tr("rerunAnalysis") : tr("analyzeMyN", subs)),
    h("span", { class: "muted" }, analyzed ? tr("analyzedProgress", analyzed, subs) : tr("analyzeHint")));
}

// ---------- Statistiques ----------
async function renderStatsView(content) {
  const token = ++state.renderToken;
  const data = state.data;
  const subs = Object.values(data.channels).filter((c) => c.subscribed);
  const gm = groupsOfMap();
  const cache = await readFeeds(subs.map((c) => c.id));
  if (token !== state.renderToken) return;
  const week = Date.now() - 7 * 86400000;
  const month = Date.now() - 30 * 86400000;
  const perChannel30 = (id) => ((cache[id] && cache[id].items) || []).filter((v) => v.published > month).length;
  const rows = data.groups.map((g) => {
    const vids7 = g.channelIds.reduce((n, id) => n + ((cache[id] && cache[id].items) || []).filter((v) => v.published > week).length, 0);
    return { g, count: g.channelIds.length, vids7 };
  });
  const maxCount = Math.max(1, ...rows.map((r) => r.count));
  const maxV = Math.max(1, ...rows.map((r) => r.vids7));
  const top = subs.map((c) => ({ c, n: perChannel30(c.id) })).filter((x) => x.n).sort((a, b) => b.n - a.n).slice(0, 10);
  const known = subs.filter((c) => cache[c.id]).length;
  const tile = (n, label) => h("div", { class: "tile" }, h("div", { class: "tile-n" }, String(n)), h("div", { class: "muted" }, label));
  const bar = (v, max, color) => h("div", { class: "bar" }, h("div", { style: { width: `${(v / max) * 100}%`, background: color } }));
  fill(content,
    h("div", { class: "tiles" },
      tile(subs.length, tr("tileSubs")),
      tile(data.groups.length, tr("tileGroups")),
      tile(subs.filter((c) => !gm.has(c.id)).length, tr("tileNoGroup")),
      tile(subs.filter((c) => (gm.get(c.id) || []).length > 1).length, tr("tileMulti"))),
    rows.length
      ? h("div", { class: "stat-table" },
          h("div", { class: "stat-row stat-head" }, h("span", null, tr("colGroup")), h("span", null, tr("colChannels")), h("span", null, tr("colVideos7"))),
          rows.map((r) =>
            h("div", { class: "stat-row" },
              h("span", { class: "stat-name" }, r.g.icon ? r.g.icon + " " : h("span", { class: "dotmark", style: { background: r.g.color } }), r.g.name),
              h("span", { class: "stat-cell" }, bar(r.count, maxCount, r.g.color), String(r.count)),
              h("span", { class: "stat-cell" }, bar(r.vids7, maxV, r.g.color), String(r.vids7)))))
      : null,
    h("h3", null, tr("mostActive")),
    top.length
      ? h("ol", { class: "top-list" }, top.map((x) => h("li", null, h("a", { href: channelUrl(x.c), target: "_blank", rel: "noopener" }, x.c.title), h("span", { class: "muted" }, " · " + tr("nVideos", x.n)))))
      : h("p", { class: "muted" }, tr("noDataYet")),
    h("p", { class: "muted" }, tr("statsKnown", known, subs.length))
  );
}

// ---------- Vue en colonnes ----------
async function renderColumns(content, { refetch = true } = {}) {
  const token = ++state.renderToken;
  const groups = state.data.groups.filter((g) => g.channelIds.length);
  if (!groups.length) {
    fill(content, h("div", { class: "empty" }, tr("createGroupsForColumns")));
    return;
  }
  const ids = [...new Set(groups.flatMap((g) => g.channelIds))];
  const draw = async () => {
    if (token !== state.renderToken) return;
    const cache = await readFeeds(ids);
    const watched = await loadWatched();
    const st = state.settings;
    fill(content,
      h("div", { class: "columns" },
        groups.map((g) => {
          const chans = g.channelIds.map((id) => state.data.channels[id]).filter(Boolean);
          const videos = buildVideos(chans, cache, { hideShorts: st.hideShorts, hideWatched: st.hideWatched, watched }).slice(0, 40);
          const url = playAllUrl(videos);
          return h("section", { class: "column" },
            h("header", null,
              g.icon ? h("span", null, g.icon) : h("span", { class: "dotmark", style: { background: g.color } }),
              h("strong", null, g.name),
              h("span", { class: "muted" }, String(chans.length)),
              url ? h("a", { class: "col-play", href: url, target: "_blank", rel: "noopener", title: tr("playAll") }, "▶") : null),
            h("div", { class: "col-list" },
              videos.length
                ? videos.map((v) =>
                    h("a", {
                        class: "col-video" + (v.watched ? " watched" : ""),
                        href: v.short ? `https://www.youtube.com/shorts/${v.vid}` : `https://www.youtube.com/watch?v=${v.vid}`,
                        target: "_blank",
                        rel: "noopener",
                        onclick: () => setWatched([v.vid], true),
                      },
                      h("img", { src: `https://i.ytimg.com/vi/${v.vid}/mqdefault.jpg`, alt: "", loading: "lazy", referrerpolicy: "no-referrer" }),
                      h("span", { class: "col-text" },
                        h("span", { class: "col-title" }, v.title),
                        h("span", { class: "muted" }, `${v.channelTitle} · ${timeAgo(v.published)}`))))
                : h("p", { class: "muted" }, tr("noVideo"))));
        })));
  };
  await draw();
  if (refetch) {
    await refreshFeeds(ids, { concurrency: 6 });
    await draw();
  }
}

// ---------- Ajout à une playlist (depuis la page de gestion) ----------
async function openPlaylistMenu(anchor, vids) {
  document.querySelectorAll(".pl-menu").forEach((m) => m.remove());
  const menu = h("div", { class: "menu-list pl-menu", onclick: (e) => e.stopPropagation() }, h("div", { class: "muted pl-head" }, tr("loadingPlaylists")));
  document.body.append(menu);
  const r = anchor.getBoundingClientRect();
  Object.assign(menu.style, { position: "fixed", top: Math.min(r.bottom + 6, innerHeight - 320) + "px", left: Math.min(r.left, innerWidth - 320) + "px", right: "auto" });
  const close = (e) => { if (!menu.contains(e.target)) { menu.remove(); document.removeEventListener("click", close); } };
  setTimeout(() => document.addEventListener("click", close), 0);
  let tab = null;
  try {
    tab = await getYouTubeTab();
    const res = await send(tab.tabId, { type: "getPlaylists", videoId: vids[0] });
    fill(menu,
      h("div", { class: "muted pl-head" }, vids.length > 1 ? tr("addNTo", vids.length) : tr("addTo")),
      res.playlists.map((p) =>
        h("button", {
          onclick: async (e) => {
            const b = e.currentTarget;
            b.disabled = true;
            try {
              await send(tab.tabId, { type: "addToPlaylist", playlistId: p.id, videoIds: vids });
              b.textContent = `✓ ${p.title}`;
            } catch (err) {
              b.textContent = `✗ ${p.title} (${err.message || err})`;
            }
          },
        }, (p.id === "WL" ? "🕒 " : "≡ ") + p.title)));
  } catch (e) {
    fill(menu, h("div", { class: "muted pl-head" }, tr("cantReadPlaylists", e.message || e)));
  }
}

// ---------- Modifier un groupe ----------
const EMOJIS = ["", "🔬", "💻", "🎮", "🎵", "🍳", "📚", "🏛️", "⚽", "🎬", "📰", "😂", "✈️", "🚗", "💰", "🧘", "🎨", "🛠️", "🐾", "🌱"];

function editGroup(g) {
  const dlg = $("#group-dialog");
  const kw = ((g.rules && g.rules.keywords) || []).join(", ");
  let icon = g.icon || "";
  let color = g.color;
  const nameIn = h("input", { type: "text", value: g.name, maxlength: "60" });
  const emojiIn = h("input", { type: "text", value: icon, maxlength: "4", class: "emoji-in", placeholder: "—", oninput: (e) => (icon = e.target.value.trim()) });
  const kwIn = h("textarea", { rows: "2", placeholder: tr("rulesPlaceholder") }, kw);
  const vidsIn = h("input", { type: "checkbox", checked: !!(g.rules && g.rules.videos) });
  const notifIn = h("input", { type: "checkbox", checked: !!g.notify });
  const colors = h("div", { class: "swatches" },
    GROUP_COLORS.map((c) => h("button", { type: "button", class: "swatch" + (c === color ? " on" : ""), style: { background: c }, onclick: (e) => {
      color = c;
      e.currentTarget.parentNode.querySelectorAll(".swatch").forEach((x) => x.classList.toggle("on", x === e.currentTarget));
    } })));
  const emojis = h("div", { class: "emojis" },
    EMOJIS.map((em) => h("button", { type: "button", class: "emoji-pick", title: em ? em : tr("emojiNone"), onclick: () => { icon = em; emojiIn.value = em; } }, em || "∅")));
  const collect = () => {
    g.name = nameIn.value.trim().slice(0, 60) || g.name;
    g.icon = icon;
    g.color = color;
    const keywords = kwIn.value.split(/[,;\n]/).map((x) => x.trim()).filter(Boolean);
    g.rules = keywords.length ? { keywords, videos: vidsIn.checked } : null;
    if (notifIn.checked && !g.notify) g.notifySince = Date.now();
    g.notify = notifIn.checked;
  };
  fill($("#group-body"),
    h("h3", null, tr("editGroup")),
    h("label", { class: "field" }, tr("name"), nameIn),
    h("div", { class: "field" }, tr("color"), colors),
    h("div", { class: "field" }, tr("emoji"), h("div", { class: "emoji-row" }, emojiIn, emojis)),
    h("h3", null, tr("autoSorting")),
    h("p", { class: "muted" }, tr("rulesHint")),
    kwIn,
    h("label", { class: "setting" }, vidsIn, tr("rulesVideos")),
    h("div", { class: "row-actions" },
      h("button", { onclick: async () => {
        collect();
        const cache = await readFeeds(Object.keys(state.data.channels));
        const n = applyRules({ ...state.data, groups: [g] }, cache);
        await save();
        render();
        toast(n ? tr("addedToGroup", n, g.name) : tr("noNewMatch"));
      } }, tr("applyNow"))),
    h("h3", null, tr("notifications")),
    h("label", { class: "setting" }, notifIn, tr("notifyGroup")),
    h("div", { class: "row-actions spread" },
      h("div", null,
        h("button", { onclick: () => downloadFile(`groupe-${norm(g.name).replace(/[^a-z0-9]+/g, "-")}.json`, buildGroupJSON(state.data, g), "application/json"), title: tr("shareGroupTip") }, tr("shareGroup")),
        h("button", { class: "danger", onclick: async () => { dlg.close(); await deleteGroup(g); } }, tr("deleteGroup"))),
      h("button", { class: "primary", onclick: async () => { collect(); await save(); dlg.close(); render(); } }, tr("save")))
  );
  dlg.showModal();
}

// ---------- Dernières vidéos (flux RSS publics de YouTube) ----------
const MAX_FEED_CHANNELS = 150;

async function renderVideos(list, content, { refetch = true } = {}) {
  const token = ++state.renderToken;
  if (!list.length) {
    fill(content, h("div", { class: "empty" }, tr("noChannelsInView")));
    return;
  }
  if (!(await hasPermission())) {
    fill(content, h("div", { class: "empty" }, tr("allowYtBanner")));
    return;
  }
  const chans = list.slice(0, MAX_FEED_CHANNELS);
  const ids = chans.map((c) => c.id);
  const draw = async (cache, loading) => {
    if (token !== state.renderToken) return;
    const watched = await loadWatched();
    const st = state.settings;
    const videos = buildVideos(chans, cache, { hideShorts: st.hideShorts, hideWatched: st.hideWatched, watched }).slice(0, 150);
    const unwatched = videos.filter((v) => !v.watched);
    const playUrl = playAllUrl(videos);
    const loaded = ids.filter((id) => cache[id]).length;
    const notes = [];
    if (list.length > MAX_FEED_CHANNELS) notes.push(tr("onlyFirstN", MAX_FEED_CHANNELS));
    if (loading && loaded < ids.length) notes.push(tr("loadingNofM", loaded, ids.length));
    const failed = ids.filter((id) => cache[id] && cache[id].error).length;
    if (!loading && failed) notes.push(tr("nFailedLoad", failed));
    const scroll = window.scrollY;
    fill(content,
      h("div", { class: "video-actions" },
        playUrl ? h("a", { class: "btn primary", href: playUrl, target: "_blank", rel: "noopener", title: tr("playAllTip") }, tr("playAllBtn")) : null,
        unwatched.length ? h("button", { onclick: () => setWatched(unwatched.map((v) => v.vid), true) }, tr("markAllSeenN", unwatched.length)) : null,
        unwatched.length ? h("button", { onclick: (e) => { e.stopPropagation(); openPlaylistMenu(e.currentTarget, unwatched.slice(0, 50).map((v) => v.vid)); } }, tr("addToPlaylistBtn")) : null,
        notes.length ? h("span", { class: "muted" }, notes.join(" ")) : null),
      videos.length
        ? h("div", { class: "videos" },
            videos.map((v) =>
              h("div", { class: "video" + (v.watched ? " watched" : "") },
                h("div", { class: "thumbwrap" },
                  h("a", { href: v.short ? `https://www.youtube.com/shorts/${v.vid}` : `https://www.youtube.com/watch?v=${v.vid}`, target: "_blank", rel: "noopener",
                      onclick: () => setWatched([v.vid], true) },
                    h("img", { src: `https://i.ytimg.com/vi/${v.vid}/mqdefault.jpg`, alt: "", loading: "lazy", referrerpolicy: "no-referrer" })),
                  v.watched ? h("span", { class: "tag" }, tr("seenTag")) : null,
                  h("button", { class: "pl-btn", title: tr("addToPlaylist"), onclick: (e) => { e.stopPropagation(); openPlaylistMenu(e.currentTarget, [v.vid]); } }, "＋"),
                  h("button", { class: "seen-btn", title: v.watched ? tr("markUnseen") : tr("markSeen"),
                    onclick: () => setWatched([v.vid], !v.watched) }, v.watched ? "↺" : "✓")),
                h("div", { class: "vt", title: v.title }, v.title),
                h("div", { class: "vm" }, `${v.channelTitle} · ${fmtViews(v.views)}${timeAgo(v.published)}`))))
        : h("div", { class: "empty" }, loading ? tr("loadingVideos") : st.hideWatched ? tr("allSeen") : tr("noRecentVideo"))
    );
    window.scrollTo(0, scroll);
  };
  const cached = await readFeeds(ids);
  await draw(cached, refetch);
  if (!refetch) return;
  let last = 0;
  const cache = await refreshFeeds(ids, {
    concurrency: 6,
    onEach: () => {
      if (Date.now() - last > 800) {
        last = Date.now();
        readFeeds(ids).then((c) => draw(c, true));
      }
    },
  });
  await draw(cache, false);
}

// ---------- Permissions (Firefox demande l'accès au site séparément) ----------
async function hasPermission() {
  try {
    return await api.permissions.contains({ origins: YT_ORIGINS });
  } catch (_) {
    return true;
  }
}

async function checkPermission() {
  $("#perm-banner").hidden = await hasPermission();
}

// ---------- Export ----------
function stamp() {
  return new Date().toISOString().slice(0, 10);
}

// ---------- Réglages et diagnostic ----------
const SETTING_LABELS = [
  ["sidebar", "setSidebar"],
  ["ownerButton", "setOwnerButton"],
  ["promptOnSubscribe", "setPrompt"],
  ["autoSync", "setAutoSync"],
  ["hideShorts", "setHideShorts"],
  ["hideWatched", "setHideWatched"],
  ["subsFilter", "setSubsFilter"],
  ["hoverCard", "setHoverCard"],
  ["shortcuts", "setShortcuts"],
];

function openSettings() {
  const dlg = $("#settings-dialog");
  const st = state.settings;
  fill($("#settings-body"),
    h("h3", null, tr("settingsTitle")),
    SETTING_LABELS.map(([key, label]) =>
      h("label", { class: "setting" },
        h("input", { type: "checkbox", checked: !!st[key], onchange: (e) => saveSettings({ [key]: e.target.checked }) }),
        tr(label))),
    h("label", { class: "setting" }, tr("themeLabel") + " ",
      h("select", { onchange: (e) => saveSettings({ theme: e.target.value }) },
        [["youtube", tr("themeYt")], ["light", tr("themeLight")], ["dark", tr("themeDark")]].map(([v, l]) =>
          h("option", { value: v, selected: st.theme === v }, l)))),
    h("label", { class: "setting" }, tr("notifyEvery") + " ",
      h("select", { onchange: (e) => saveSettings({ notifyEvery: Number(e.target.value) }) },
        [15, 30, 60, 120].map((m) => h("option", { value: String(m), selected: st.notifyEvery === m }, m < 60 ? tr("nMin", m) : tr("nHours", m / 60))))),
    h("p", { class: "muted small" }, tr("notifyHint")),
    h("h3", null, tr("backupDevices")),
    h("label", { class: "setting" },
      h("input", { type: "checkbox", checked: st.cloudBackup !== false, onchange: (e) => saveSettings({ cloudBackup: e.target.checked }) }),
      tr("setCloudBackup")),
    h("p", { class: "muted small", id: "cloud-status" }, "…"),
    h("div", { class: "diag-actions" },
      h("button", { onclick: async () => {
        const r = await api.runtime.sendMessage({ target: "background", type: "cloudBackupNow" });
        toast(r && r.ok ? tr("cloudSaved") : tr("failedX", (r && r.error) || "?"), { error: !(r && r.ok), duration: 2500 });
        refreshCloudStatus();
      } }, tr("cloudBackupNow")),
      h("button", { onclick: async () => { if (confirm(tr("restoreConfirm"))) { $("#settings-dialog").close(); await restoreFromCloud(); } } }, tr("restoreFromCloud")),
      h("button", { onclick: () => { $("#settings-dialog").close(); $("#file-input").click(); } }, tr("restoreFromFile"))),
    h("label", { class: "setting" },
      h("input", { type: "checkbox", checked: !!st.syncGroups, onchange: (e) => saveSettings({ syncGroups: e.target.checked }) }),
      tr("setSyncGroups")),
    h("p", { class: "muted small" }, tr("syncGroupsHint")),
    h("label", { class: "setting" },
      h("input", { type: "checkbox", checked: !!st.autoBackup, onchange: async (e) => {
        const box = e.target;
        if (box.checked) {
          let ok = false;
          try { ok = await api.permissions.request({ permissions: ["downloads"] }); } catch (_) { ok = false; }
          if (!ok) { box.checked = false; return toast(tr("downloadsDenied"), { error: true }); }
        }
        saveSettings({ autoBackup: box.checked });
      } }),
      tr("setAutoBackup")),
    h("div", { class: "diag-actions" },
      h("button", { onclick: async () => {
        let ok = false;
        try { ok = await api.permissions.request({ permissions: ["downloads"] }); } catch (_) { ok = false; }
        if (!ok) return toast(tr("downloadsDenied"), { error: true });
        const r = await api.runtime.sendMessage({ target: "background", type: "backupNow" });
        toast(r && r.ok ? tr("backupSaved") : tr("failedX", (r && r.error) || "?"), { error: !(r && r.ok) });
      } }, tr("backupNow")),
      h("button", { onclick: async () => {
        const r = await api.runtime.sendMessage({ target: "background", type: "checkNow" });
        toast(r && r.ok ? tr("checkDone") : tr("failedX", (r && r.error) || "?"), { error: !(r && r.ok), duration: 2500 });
      } }, tr("checkNotifNow")),
      h("button", { onclick: async () => {
        const n = applyRules(state.data, await readFeeds(Object.keys(state.data.channels)));
        await save();
        render();
        toast(n ? tr("nSortedAuto", n) : tr("nothingToSort"));
      } }, tr("applyAllRules"))),
    h("h3", null, tr("focusTitle")),
    h("label", { class: "setting" },
      h("input", { type: "checkbox", checked: !!st.focus, onchange: (e) => saveSettings({ focus: e.target.checked }) }),
      h("strong", null, tr("focusOn"))),
    [["focusHome", "focusHome"], ["focusRelated", "focusRelated"], ["focusEndscreen", "focusEndscreen"], ["focusShorts", "focusShorts"], ["focusComments", "focusComments"]].map(([key, label]) =>
      h("label", { class: "setting sub" },
        h("input", { type: "checkbox", checked: !!st[key], onchange: (e) => saveSettings({ [key]: e.target.checked }) }),
        tr(label))),
    h("label", { class: "setting" },
      h("input", { type: "checkbox", checked: !!st.shortsAsVideo, onchange: (e) => saveSettings({ shortsAsVideo: e.target.checked }) }),
      tr("shortsAsVideo")),
    h("h3", null, tr("muteTitle")),
    h("p", { class: "muted small0" }, tr("muteHint")),
    h("textarea", {
      rows: "2",
      placeholder: tr("mutePlaceholder"),
      onchange: (e) => saveSettings({ mutedKeywords: e.target.value.split(/[,;\n]/).map((x) => x.trim()).filter(Boolean) }),
    }, (st.mutedKeywords || []).join(", ")),
    (st.mutedChannels || []).length
      ? h("div", { class: "muted-list" },
          st.mutedChannels.map((c) =>
            h("span", { class: "chip" }, c.title || c.handle || c.id,
              h("button", { class: "x", title: tr("unmute"), onclick: async () => {
                const cur = await loadSettings();
                await saveSettings({ mutedChannels: cur.mutedChannels.filter((x) => x.id !== c.id) });
                state.settings = await loadSettings();
                openSettings();
              } }, "×"))))
      : h("p", { class: "muted small0" }, tr("noMutedChannels")),
    h("h3", null, tr("playbackTitle")),
    h("label", { class: "setting" },
      h("input", { type: "checkbox", checked: !!st.speedPerChannel, onchange: (e) => saveSettings({ speedPerChannel: e.target.checked }) }),
      tr("speedPerChannel")),
    h("label", { class: "setting" },
      h("input", { type: "checkbox", checked: !!st.trackProgress, onchange: (e) => saveSettings({ trackProgress: e.target.checked }) }),
      tr("trackProgress")),
    h("div", { class: "diag-actions" },
      h("button", { onclick: () => { $("#settings-dialog").close(); importHistory(); } }, tr("importHistory")),
      h("button", { onclick: async () => { await api.storage.local.remove("speeds"); toast(tr("speedsCleared"), { duration: 2000 }); } }, tr("clearSpeeds")),
      h("button", { onclick: async () => { if (confirm(tr("clearHistoryConfirm"))) { await api.storage.local.remove(["chWatch", "inprogress"]); toast(tr("historyCleared"), { duration: 2000 }); } } }, tr("clearHistory"))),
    h("h3", null, tr("diagnostic")),
    h("p", { class: "muted" }, tr("diagHint")),
    h("div", { class: "diag-actions" },
      h("button", { class: "primary", onclick: runDiagnostic }, tr("testYt")),
      h("button", { onclick: copyReport }, tr("copyReport")),
      h("button", { onclick: async () => { await api.storage.local.remove("diag"); refreshReport(); } }, tr("clearLog"))),
    h("pre", { id: "diag-report", class: "report" }, "…")
  );
  refreshReport();
  refreshCloudStatus();
  if (typeof dlg.showModal === "function") dlg.showModal();
  else dlg.setAttribute("open", "");
}

async function refreshCloudStatus() {
  const el = $("#cloud-status");
  if (!el) return;
  try {
    const { bk_meta: m } = await api.storage.sync.get("bk_meta");
    el.textContent = m ? tr("cloudStatus", new Date(m.at).toLocaleString(UI_LANG), m.groups, m.channels) : tr("noCloudBackup");
  } catch (_) {
    el.textContent = tr("noCloudBackup");
  }
}

async function buildReport() {
  const all = await api.storage.local.get(null);
  const data = all.data || emptyData();
  const chans = Object.values(data.channels || {});
  const feeds = Object.keys(all).filter((k) => k.startsWith("feed:"));
  const feedErrors = feeds.filter((k) => all[k] && all[k].error).length;
  const settings = { ...DEFAULT_SETTINGS, ...(all.settings || {}) };
  const fmt = (t) => new Date(t).toLocaleString(UI_LANG);
  const lines = [
    `Subnest v${api.runtime.getManifest().version}`,
    `Navigateur : ${navigator.userAgent}`,
    `Date : ${fmt(Date.now())}`,
    `Chaînes : ${chans.length} (dont ${chans.filter((c) => c.subscribed).length} abonnées) · groupes : ${(data.groups || []).length}`,
    `Dernière synchro : ${data.lastSync ? fmt(data.lastSync) : "jamais"}`,
    `Flux de vidéos en cache : ${feeds.length} (${feedErrors} en erreur) · vidéos marquées vues : ${Object.keys(all.watched || {}).length}`,
    `Réglages : ${JSON.stringify(settings)}`,
    all.job ? `Dernière opération en lot : ${all.job.action} ${all.job.status} ${all.job.done}/${all.job.total}, ${(all.job.failed || []).length} échec(s)` : null,
    "",
    "Journal :",
    ...((all.diag || []).slice().reverse().map((d) => `[${fmt(d.t)}] ${d.source} : ${d.message}`)),
  ];
  return lines.filter((l) => l !== null).join("\n");
}

async function refreshReport() {
  const el = $("#diag-report");
  if (el) el.textContent = await buildReport();
}

async function runDiagnostic() {
  const el = $("#diag-report");
  el.textContent = tr("testRunning");
  let tab = null;
  try {
    tab = await getYouTubeTab();
    await send(tab.tabId, { type: "diagnose" });
  } catch (e) {
    await logDiag("diagnostic", "Échec : " + (e.message || e));
  } finally {
    if (tab && tab.created) api.tabs.remove(tab.tabId).catch(() => {});
  }
  refreshReport();
}

async function copyReport() {
  const text = await buildReport();
  try {
    await navigator.clipboard.writeText(text);
    toast(tr("reportCopied"), { duration: 2500 });
  } catch (_) {
    const r = document.createRange();
    r.selectNodeContents($("#diag-report"));
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
    toast(tr("selectAndCopy"), { duration: 4000 });
  }
}

// ---------- Restauration et rappels de sauvegarde ----------
async function restoreFromCloud() {
  const bk = await readCloudBackup();
  if (!bk) return toast(tr("noCloudBackup"), { error: true });
  const fresh = await loadData();
  applyBackupPayload(fresh, bk.payload);
  state.data = fresh;
  await save();
  if (bk.payload.settings) await saveSettings(bk.payload.settings);
  if (bk.payload.speeds) await api.storage.local.set({ speeds: bk.payload.speeds });
  $("#restore-banner").hidden = true;
  render();
  toast(tr("restoredOk", bk.payload.groups.length, (bk.payload.channels || []).length), {
    duration: 10000,
    action: { label: tr("syncWithYt"), run: () => doSync() },
  });
}

async function checkRestoreAndBackup() {
  const el = $("#restore-banner");
  const empty = !Object.keys(state.data.channels).length && !state.data.groups.length;
  if (empty) {
    const bk = await readCloudBackup();
    if (bk && (bk.meta.groups || bk.meta.channels)) {
      fill(el,
        h("span", { class: "grow" }, tr("restoreFound", new Date(bk.meta.at).toLocaleString(UI_LANG), bk.meta.groups, bk.meta.channels)),
        h("button", { class: "primary", onclick: restoreFromCloud }, tr("restore")),
        h("button", { onclick: () => $("#file-input").click() }, tr("restoreFromFile")),
        h("button", { onclick: () => (el.hidden = true) }, tr("ignore")));
      el.hidden = false;
      return;
    }
  }
  const { backupPromptDismissed } = await api.storage.local.get("backupPromptDismissed");
  if (!empty && state.data.groups.length && !state.settings.autoBackup && !backupPromptDismissed) {
    fill(el,
      h("span", { class: "grow" }, tr("backupPrompt")),
      h("button", { class: "primary", onclick: enableFileBackup }, tr("enable")),
      h("button", { onclick: async () => { await api.storage.local.set({ backupPromptDismissed: true }); el.hidden = true; } }, tr("later")));
    el.hidden = false;
  } else el.hidden = true;
}

async function enableFileBackup() {
  let ok = false;
  try {
    ok = await api.permissions.request({ permissions: ["downloads"] });
  } catch (_) {
    ok = false;
  }
  if (!ok) return toast(tr("downloadsDenied"), { error: true });
  await saveSettings({ autoBackup: true });
  const r = await api.runtime.sendMessage({ target: "background", type: "backupNow" });
  $("#restore-banner").hidden = true;
  toast(r && r.ok ? tr("backupSaved") : tr("failedX", (r && r.error) || "?"), { error: !(r && r.ok) });
}

// ---------- Initialisation ----------
async function init() {
  localizePage();
  state.settings = await applyTheme();
  state.data = await loadData();
  await loadActivity();
  await loadTracking();
  await fixAddedDates();
  const st = await api.storage.local.get(["job", "view"]);
  state.job = st.job || null;
  if (st.view) Object.assign(state.view, st.view, { q: "" });
  if (!["all", "none", "unsub", "inactive", "stats", "progress"].includes(state.view.group) && !groupById(state.view.group)) state.view.group = "all";
  $("#sort").value = state.view.sort;
  const syncToggles = () => {
    $("#hide-shorts").checked = state.settings.hideShorts;
    $("#hide-watched").checked = state.settings.hideWatched;
  };
  syncToggles();
  await checkPermission();
  checkRestoreAndBackup();
  await applyJobIfNeeded();
  render();

  let videoTimer = null;
  api.storage.onChanged.addListener(async (changes, area) => {
    if (area !== "local") return;
    if (changes.settings) {
      state.settings = await applyTheme();
      syncToggles();
      render();
    }
    if (changes.diag && $("#settings-dialog").open) refreshReport();
    if (changes.watched && (state.view.tab === "videos" || state.view.tab === "columns")) {
      clearTimeout(videoTimer);
      videoTimer = setTimeout(() =>
        state.view.tab === "columns" ? renderColumns($("#content"), { refetch: false }) : renderVideos(currentChannels(), $("#content"), { refetch: false }), 150);
    }
    if (changes.chWatch || changes.inprogress || changes.lastUnsub) {
      await loadTracking();
      render();
    }
    if (changes.job) {
      state.job = changes.job.newValue || null;
      renderJob();
      applyJobIfNeeded();
    }
    if (changes.data) {
      if (state.selfWrites > 0) state.selfWrites--;
      else {
        state.data = changes.data.newValue || emptyData();
        state.indexDirty = true;
        render();
      }
    }
  });

  const persistView = () => {
    const { group, sort, tab, watchFilter } = state.view;
    api.storage.local.set({ view: { group, sort, tab, watchFilter } });
  };
  const origRender = render;
  render = () => {
    origRender();
    persistView();
  };

  $("#btn-settings").addEventListener("click", openSettings);
  $("#settings-close").addEventListener("click", () => $("#settings-dialog").close());
  $("#btn-sync").addEventListener("click", () => doSync());
  $("#btn-import").addEventListener("click", () => $("#file-input").click());
  $("#file-input").addEventListener("change", (e) => {
    const f = e.target.files[0];
    e.target.value = "";
    if (f) doImport(f);
  });
  $("#btn-export-json").addEventListener("click", () => {
    $("#export-menu").open = false;
    downloadFile(`subnest-${stamp()}.json`, buildJSON(state.data), "application/json");
  });
  $("#btn-export-csv").addEventListener("click", () => {
    $("#export-menu").open = false;
    const list = currentChannels();
    const slug = norm(viewName()).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "abonnements";
    downloadFile(`${slug}-${stamp()}.csv`, buildCSV(list), "text/csv");
    toast(tr("nExported", list.length), { duration: 2500 });
  });
  document.addEventListener("click", (e) => {
    const m = $("#export-menu");
    if (m.open && !m.contains(e.target)) m.open = false;
  });
  $("#btn-perm").addEventListener("click", async () => {
    try {
      await api.permissions.request({ origins: YT_ORIGINS });
    } catch (_) { /* refusé */ }
    await checkPermission();
    render();
  });
  $("#new-group").addEventListener("submit", async (e) => {
    e.preventDefault();
    const input = $("#new-group-name");
    const g = await createGroup(input.value);
    input.value = "";
    if (g) {
      state.view.group = g.id;
      state.selected.clear();
      render();
    }
  });
  let searchTimer = null;
  $("#search").addEventListener("input", (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.view.q = e.target.value;
      render();
    }, 150);
  });
  $("#watch-filter").value = state.view.watchFilter || "any";
  $("#watch-filter").addEventListener("change", (e) => {
    state.view.watchFilter = e.target.value;
    render();
  });
  $("#sort").addEventListener("change", (e) => {
    state.view.sort = e.target.value;
    render();
  });
  $("#hide-shorts").addEventListener("change", (e) => saveSettings({ hideShorts: e.target.checked }));
  $("#hide-watched").addEventListener("change", (e) => saveSettings({ hideWatched: e.target.checked }));
  document.querySelectorAll(".tab").forEach((b) =>
    b.addEventListener("click", () => {
      state.view.tab = b.dataset.tab;
      render();
    })
  );

  $("#group-close").addEventListener("click", () => $("#group-dialog").close());
  const params = new URLSearchParams(location.search);
  if (params.get("group") && groupById(params.get("group"))) state.view.group = params.get("group");
  if (["channels", "videos", "columns"].includes(params.get("tab"))) state.view.tab = params.get("tab");
  if (params.has("group") || params.has("tab")) render();
  if (params.get("sync") === "1") doSync();
  if ([...params.keys()].length) history.replaceState(null, "", location.pathname);
}

init();
