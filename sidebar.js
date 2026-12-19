// Intégration dans YouTube :
// - section « Mes groupes » dans la barre latérale (avec nombre de nouvelles vidéos et recherche) ;
// - entrée « Groupes » dans la barre latérale réduite ;
// - panneau des vidéos d'un groupe (vues, « Tout lire », « Tout marquer comme vu ») ;
// - bouton « Ranger » à côté de S'abonner, et proposition de ranger après un abonnement ;
// - mémorisation des vidéos regardées.
// Utilise les fonctions de common.js (chargé avant).
(() => {
  "use strict";
  if (window.__ytAbosSidebar) return;
  window.__ytAbosSidebar = true;

  const S = {
    data: emptyData(),
    settings: { ...DEFAULT_SETTINGS },
    cache: {}, // flux des chaînes rangées dans des groupes
    watched: {},
    seen: {},
    current: null, // chaîne de la page affichée
    currentKey: "",
    filter: "",
  };
  globalThis.__ytAbosState = S; // partagé avec ux.js
  const PROGRESS = "__progress"; // panneau « En cours »
  const durFetched = new Map(); // chaîne → date de lecture des durées
  const panel = { el: null, groupId: null, lastGroup: null, tab: "videos", token: 0, prevSeen: 0 };
  let popover = null;

  const gById = (id) => S.data.groups.find((g) => g.id === id);
  const groupedIds = () => [...new Set(S.data.groups.flatMap((g) => g.channelIds))];
  const newCount = (g) => countNew(g, S.cache, S.seen[g.id], S.watched, S.settings.hideShorts);
  const totalNew = () => S.data.groups.reduce((n, g) => n + newCount(g), 0);
  const managerUrl = () => api.runtime.getURL("manager.html");
  // Interrupteur de réglage dessiné (YouTube peut annuler l'effet normal d'un clic sur une vraie case à cocher)
  const settingToggle = (key, label) => {
    const on = !!S.settings[key];
    return h("span", {
        class: "yta-check" + (on ? " yta-on" : ""),
        role: "checkbox",
        "aria-checked": on ? "true" : "false",
        tabindex: "0",
        onclick: (e) => {
          e.preventDefault();
          saveSettings({ [key]: !on });
        },
        onkeydown: (e) => {
          if (e.key === " " || e.key === "Enter") {
            e.preventDefault();
            e.stopPropagation();
            saveSettings({ [key]: !on });
          }
        },
      },
      h("span", { class: "yta-box" }, on ? "✓" : ""), label);
  };
  // Pas de raccourcis YouTube pendant qu'on tape dans nos champs
  const noYtKeys = { onkeydown: (e) => e.stopPropagation(), onkeyup: (e) => e.stopPropagation(), onkeypress: (e) => e.stopPropagation() };
  // Emoji du groupe s'il en a un, sinon pastille de couleur
  const gMark = (g) =>
    g.icon ? h("span", { class: "yta-emoji" }, g.icon) : h("span", { class: "yta-dot", style: { background: g.color } });

  // ---------- Données ----------
  async function reload() {
    [S.data, S.settings, S.watched, S.seen, S.dur, S.progress] = await Promise.all([loadData(), loadSettings(), loadWatched(), loadSeen(), loadDurations(), loadProgress()]);
    S.cache = await readFeeds(groupedIds());
    // Un groupe jamais ouvert commence à « maintenant » (pas de faux compteur au départ)
    const missing = S.data.groups.filter((g) => !S.seen[g.id]);
    if (missing.length) {
      const now = Date.now();
      missing.forEach((g) => (S.seen[g.id] = now));
      await api.storage.local.set({ seen: S.seen });
    }
  }

  // Lecture-modification-écriture sur des données fraîches (la page de gestion écrit aussi)
  async function mutate(fn) {
    const d = await loadData();
    fn(d);
    await api.storage.local.set({ data: d });
    S.data = d;
  }

  function ensureChannel(d, ch, subscribed) {
    const { unknown, ...clean } = ch;
    if (!d.channels[ch.id]) d.channels[ch.id] = { ...clean, addedAt: Date.now() };
    if (subscribed) d.channels[ch.id].subscribed = true;
  }

  // ---------- Mise à jour des flux en arrière-plan ----------
  async function backgroundRefresh(force = false) {
    const ids = groupedIds();
    if (!ids.length) return;
    const { feedRefreshAt } = await api.storage.local.get("feedRefreshAt");
    if (!force && feedRefreshAt && Date.now() - feedRefreshAt < 10 * 60 * 1000) return; // un autre onglet s'en charge
    await api.storage.local.set({ feedRefreshAt: Date.now() });
    const cache = await refreshFeeds(ids, { concurrency: 4 });
    S.cache = cache;
    const errors = ids.filter((id) => cache[id] && cache[id].error).length;
    if (errors) logDiag("vidéos", `${errors} flux sur ${ids.length} n'ont pas pu être lus.`);
    renderAll();
  }

  // ---------- Section dans la barre latérale ----------
  function renderSection(sec) {
    const groups = S.data.groups;
    const filterEl = sec.querySelector(".yta-filter");
    const hadFocus = filterEl && document.activeElement === filterEl;
    const kids = [
      h("div", { class: "yta-head" },
        h("span", { class: "yta-title" }, tr("myGroups")),
        h("a", { class: "yta-manage", href: managerUrl(), target: "_blank", title: tr("manageGroups") }, tr("manage"))),
    ];
    if (groups.length > 8) {
      kids.push(h("input", {
        class: "yta-filter",
        ...noYtKeys,
        type: "search",
        placeholder: tr("searchGroup"),
        value: S.filter,
        oninput: (e) => {
          S.filter = e.target.value;
          applyFilter(sec);
        },
      }));
    }
    if (!groups.length) {
      kids.push(h("a", { class: "yta-item yta-muted", href: managerUrl(), target: "_blank" },
        h("span", { class: "yta-ico" }, "＋"), h("span", { class: "yta-name" }, tr("createGroup"))));
    }
    const nProg = Object.keys(S.progress || {}).length;
    if (nProg) {
      kids.push(h("div", {
          class: "yta-item" + (panel.el && panel.groupId === PROGRESS ? " yta-active" : ""),
          role: "button",
          tabindex: "0",
          title: tr("inProgressTip"),
          onclick: () => openPanel(PROGRESS),
        },
        h("span", { class: "yta-ico" }, "▶"),
        h("span", { class: "yta-name" }, tr("inProgress")),
        h("span", { class: "yta-count" }, String(nProg))));
    }
    for (const g of groups) {
      const n = newCount(g);
      kids.push(h("div", {
          class: "yta-item" + (panel.el && panel.groupId === g.id ? " yta-active" : ""),
          role: "button",
          tabindex: "0",
          dataset: { name: norm(g.name) },
          title: `${g.name} · ${tr("nChannels", g.channelIds.length)}` + (n ? " · " + tr("nNewVideos", n) : ""),
          onclick: () => openPanel(g.id),
          onkeydown: (e) => e.key === "Enter" && openPanel(g.id),
        },
        gMark(g),
        h("span", { class: "yta-name" }, g.name),
        n ? h("span", { class: "yta-new" }, n > 99 ? "99+" : String(n)) : h("span", { class: "yta-count" }, String(g.channelIds.length))));
    }
    if (S.current) {
      kids.push(h("div", {
          class: "yta-item yta-file",
          role: "button",
          tabindex: "0",
          title: tr("organizeXTip", S.current.title || S.current.handle),
          onclick: (e) => openFilePopover(e.currentTarget),
        },
        h("span", { class: "yta-ico" }, "⊕"),
        h("span", { class: "yta-name" }, tr("organizeX", S.current.title || S.current.handle || tr("thisChannel")))));
    }
    fillEl(sec, ...kids);
    applyFilter(sec);
    if (hadFocus) {
      const f = sec.querySelector(".yta-filter");
      if (f) {
        f.focus();
        f.setSelectionRange(f.value.length, f.value.length);
      }
    }
  }

  function applyFilter(sec) {
    const q = norm(S.filter);
    sec.querySelectorAll(".yta-item[data-name]").forEach((it) => {
      it.hidden = !!q && !it.dataset.name.includes(q);
    });
  }

  let sectionMissingSince = 0;
  let sectionLogged = false;
  function injectSection() {
    const all = document.querySelectorAll("ytd-guide-renderer #sections");
    for (const sections of all) {
      if (!S.settings.sidebar) {
        sections.querySelectorAll(".yta-section").forEach((s) => s.remove());
        continue;
      }
      if (sections.querySelector(".yta-section")) continue;
      const first = sections.querySelector("ytd-guide-section-renderer");
      if (!first) continue;
      const sec = h("div", { class: "yta-section" });
      renderSection(sec);
      first.after(sec);
    }
    // Journal : la barre latérale reste introuvable
    if (S.settings.sidebar && !all.length && document.querySelector("ytd-app")) {
      if (!sectionMissingSince) sectionMissingSince = Date.now();
      else if (!sectionLogged && Date.now() - sectionMissingSince > 20000 && document.querySelector("ytd-guide-renderer")) {
        sectionLogged = true;
        logDiag("barre latérale", "ytd-guide-renderer présent mais #sections introuvable : YouTube a peut-être changé sa barre latérale.");
      }
    } else sectionMissingSince = 0;
  }

  // ---------- Barre latérale réduite ----------
  function injectMini() {
    const items = document.querySelector("ytd-mini-guide-renderer #items");
    const existing = document.querySelector(".yta-mini");
    if (!S.settings.sidebar || !items) {
      if (existing) existing.remove();
      return;
    }
    const n = totalNew();
    if (existing) {
      const badge = existing.querySelector(".yta-mini-badge");
      badge.textContent = n > 99 ? "99+" : String(n);
      badge.hidden = !n;
      return;
    }
    const el = h("div", {
        class: "yta-mini",
        role: "button",
        tabindex: "0",
        title: tr("myGroups"),
        onclick: (e) => openGroupsPopover(e.currentTarget),
      },
      h("span", { class: "yta-mini-ico" }, h("span", null, "▤"), h("span", { class: "yta-mini-badge", hidden: !n }, String(n))),
      h("span", { class: "yta-mini-label" }, tr("groupsMini")));
    items.append(el);
  }

  // ---------- Bouton « Ranger » à côté de S'abonner ----------
  function ownerRoot() {
    if (location.pathname === "/watch") return document.querySelector("ytd-watch-metadata");
    if (/^\/(@|channel\/|c\/|user\/)/.test(location.pathname)) {
      return document.querySelector("#page-header, yt-page-header-renderer, ytd-c4-tabbed-header-renderer");
    }
    return null;
  }

  function updateOwnerButtons() {
    const root = ownerRoot();
    document.querySelectorAll(".yta-owner-btn").forEach((b) => {
      if (!root || !root.contains(b) || !S.settings.ownerButton || !S.current) b.remove();
    });
    if (!root || !S.settings.ownerButton || !S.current) return;
    const host = root.querySelector("#subscribe-button") || root.querySelector("yt-subscribe-button-view-model, ytd-subscribe-button-renderer");
    if (!host) return;
    let btn = root.querySelector(".yta-owner-btn");
    if (!btn) {
      btn = h("button", { class: "yta-owner-btn", type: "button", onclick: (e) => { e.stopPropagation(); openFilePopover(btn); } });
      host.after(btn);
    }
    const id = S.current.id;
    const groups = S.data.groups.filter((g) => g.channelIds.includes(id));
    const label = groups.length
      ? [groups.slice(0, 3).map((g) => gMark(g)),
         groups.length === 1 ? groups[0].name : tr("nGroups", groups.length)]
      : ["⊕", " " + tr("organize")];
    const sig = groups.map((g) => g.id + g.name + g.color).join("|") || "none";
    if (btn.dataset.sig !== sig) {
      btn.dataset.sig = sig;
      btn.title = groups.length ? tr("inGroupsTip", groups.map((g) => g.name).join(", ")) : tr("organizeThisTip");
      fillEl(btn, ...label.flat().map((x) => (typeof x === "string" ? document.createTextNode(x) : x)));
    }
  }

  // ---------- Panneau des vidéos d'un groupe ----------
  function layoutPanel() {
    if (!panel.el) return;
    const mast = document.querySelector("#masthead-container");
    const top = mast ? Math.max(0, mast.getBoundingClientRect().bottom) : 56;
    let left = 0;
    const app = document.querySelector("ytd-app");
    const guide = document.querySelector("tp-yt-app-drawer#guide #guide-content");
    const mini = document.querySelector("ytd-mini-guide-renderer");
    if (app && app.hasAttribute("guide-persistent-and-visible") && guide) left = guide.getBoundingClientRect().right;
    else if (app && app.hasAttribute("mini-guide-visible") && mini) left = mini.getBoundingClientRect().right;
    Object.assign(panel.el.style, { top: top + "px", left: Math.max(0, left) + "px" });
  }

  async function openPanel(groupId) {
    closePopover();
    if (panel.groupId && panel.groupId !== groupId && panel.groupId !== PROGRESS) await markGroupSeen(panel.groupId);
    panel.groupId = groupId;
    panel.lastGroup = groupId;
    panel.prevSeen = S.seen[groupId] || Date.now();
    if (groupId !== PROGRESS) {
      S.seen[groupId] = Date.now();
      markGroupSeen(groupId);
    }
    if (!panel.el) {
      panel.el = h("div", { class: "yta-panel", role: "dialog", "aria-label": tr("colGroup") });
      document.body.append(panel.el);
      document.documentElement.classList.add("yta-panel-open");
    }
    layoutPanel();
    renderPanel();
    renderAll();
    // Sur petit écran, la barre latérale est un tiroir par-dessus la page : on le ferme
    const drawer = document.querySelector("tp-yt-app-drawer#guide");
    const app = document.querySelector("ytd-app");
    if (drawer && drawer.hasAttribute("opened") && app && !app.hasAttribute("guide-persistent-and-visible")) {
      const btn = document.querySelector("#guide-button button, #guide-button");
      if (btn) btn.click();
    }
    // Mise à jour des flux trop anciens de ce groupe, puis nouvel affichage
    const g = gById(groupId);
    if (g) {
      const token = ++panel.token;
      const cache = await refreshFeeds(g.channelIds, { concurrency: 6 });
      Object.assign(S.cache, cache);
      if (token === panel.token && panel.groupId === groupId) renderPanel();
    }
  }

  function closePanel() {
    if (!panel.el) return;
    if (panel.groupId && panel.groupId !== PROGRESS) markGroupSeen(panel.groupId);
    panel.el.remove();
    panel.el = null;
    panel.groupId = null;
    panel.token++;
    document.documentElement.classList.remove("yta-panel-open");
    renderAll();
  }

  function chipsBar(activeId) {
    const nProg = Object.keys(S.progress || {}).length;
    return h("div", { class: "yta-bar" },
      h("div", { class: "yta-chips" },
        nProg ? h("button", { class: "yta-chip" + (activeId === PROGRESS ? " yta-on" : ""), onclick: () => openPanel(PROGRESS) }, "▶ " + tr("inProgress")) : null,
        S.data.groups.map((x) => {
          const n = x.id === activeId ? 0 : newCount(x);
          return h("button", { class: "yta-chip" + (x.id === activeId ? " yta-on" : ""), onclick: () => openPanel(x.id) },
            gMark(x), x.name,
            n ? h("span", { class: "yta-new yta-new-sm" }, String(n)) : null);
        })),
      h("button", { class: "yta-close", title: tr("closeEsc"), onclick: closePanel }, "✕"));
  }

  function renderProgressPanel() {
    const list = Object.values(S.progress || {}).sort((a, b) => b.at - a.at);
    const scrollTop = panel.el.scrollTop;
    fillEl(panel.el,
      chipsBar(PROGRESS),
      h("div", { class: "yta-sub" },
        h("h2", null, tr("inProgress")),
        h("span", { class: "yta-muted" }, tr("nVideos", list.length))),
      list.length
        ? h("div", { class: "yta-grid" },
            list.map((v) => {
              const href = `/watch?v=${v.vid}&t=${Math.max(0, v.t - 3)}s`;
              const ch = v.channelId && S.data.channels[v.channelId];
              return h("div", { class: "yta-video" },
                h("div", { class: "yta-thumbwrap" },
                  h("a", { href, class: "yta-thumb" },
                    h("img", { src: `https://i.ytimg.com/vi/${v.vid}/mqdefault.jpg`, alt: "", loading: "lazy" })),
                  h("span", { class: "yta-dur" }, tr("remaining", fmtDuration(v.d - v.t))),
                  h("div", { class: "yta-progress" }, h("div", { style: { width: Math.round((v.t / v.d) * 100) + "%" } })),
                  h("button", {
                    class: "yta-seen-btn",
                    title: tr("removeFromProgress"),
                    onclick: async () => {
                      const p = await loadProgress();
                      delete p[v.vid];
                      await api.storage.local.set({ inprogress: p });
                    },
                  }, "✕")),
                h("div", { class: "yta-meta" },
                  h("img", { class: "yta-avatar", src: (ch && ch.thumb) || api.runtime.getURL("icons/icon48.png"), alt: "", loading: "lazy" }),
                  h("div", null,
                    h("a", { href, class: "yta-vtitle", title: v.title }, v.title),
                    v.channelId ? h("a", { href: `/channel/${v.channelId}`, class: "yta-vchan" }, v.channelTitle || (ch && ch.title) || "") : null,
                    h("div", { class: "yta-vinfo" }, tr("resumeAt", fmtDuration(v.t), fmtDuration(v.d)) + " · " + timeAgo(v.at)))));
            }))
        : h("p", { class: "yta-empty" }, tr("noProgress")));
    panel.el.scrollTop = scrollTop;
  }

  // Lit les durées manquantes (onglet Vidéos de chaque chaîne), puis redessine le panneau
  async function ensureDurations(channels, videos) {
    const yt = globalThis.__ytAbos;
    if (!yt || !yt.channelDurations) return;
    const need = [...new Set(videos.filter((v) => !S.dur[v.vid] && !v.short).map((v) => v.channelId))]
      .filter((id) => !durFetched.has(id) || Date.now() - durFetched.get(id) > 6 * 3600 * 1000);
    if (!need.length) return;
    need.forEach((id) => durFetched.set(id, Date.now()));
    const gid = panel.groupId;
    const add = {};
    await pool(need, 3, async (id) => {
      try {
        Object.assign(add, (await yt.channelDurations({ channelId: id })).durations);
      } catch (e) {
        logDiag("durées", `${id} : ${e.message || e}`);
      }
    });
    if (Object.keys(add).length) {
      Object.assign(S.dur, add);
      await saveDurations(add);
    }
    if (panel.el && panel.groupId === gid) renderPanel();
  }

  const DUR_FILTERS = [["all", "durAll"], ["short", "durShort"], ["mid", "durMid"], ["long", "durLong"]];
  const durOk = (f, sec) =>
    f === "all" || (sec && (f === "short" ? sec < 600 : f === "mid" ? sec >= 600 && sec <= 1800 : sec > 1800));

  // « J'ai X minutes » : vidéos non vues qui tiennent dans le temps donné (les plus récentes d'abord), lues de la plus ancienne à la plus récente
  function timeBudget(videos, minutes) {
    let left = minutes * 60;
    const pick = [];
    for (const v of videos) {
      if (v.watched || v.short || !v.dur || v.dur > left) continue;
      pick.push(v);
      left -= v.dur;
      if (pick.length >= 50) break;
    }
    const total = pick.reduce((a, v) => a + v.dur, 0);
    return { pick, total, url: pick.length ? `https://www.youtube.com/watch_videos?video_ids=${pick.slice().reverse().map((v) => v.vid).join(",")}` : null };
  }

  function renderPanel() {
    if (!panel.el) return;
    if (panel.groupId === PROGRESS) return renderProgressPanel();
    const g = gById(panel.groupId);
    if (!g) {
      closePanel();
      return;
    }
    const channels = g.channelIds.map((id) => S.data.channels[id]).filter(Boolean);
    const videos = buildVideos(channels, S.cache, {
      hideShorts: S.settings.hideShorts,
      hideWatched: S.settings.hideWatched,
      watched: S.watched,
    }).slice(0, 150);
    videos.forEach((v) => (v.dur = S.dur[v.vid] || 0));
    const allVideos = videos;
    panel.durFilter = panel.durFilter || "all";
    panel.budget = panel.budget || 20;
    const shown = allVideos.filter((v) => durOk(panel.durFilter, v.dur));
    const loaded = channels.filter((c) => S.cache[c.id]).length;
    const unwatched = shown.filter((v) => !v.watched);
    const playUrl = playAllUrl(shown);
    const budget = timeBudget(shown, panel.budget);

    const tabBtn = (key, label) =>
      h("button", { class: "yta-tab" + (panel.tab === key ? " yta-on" : ""), onclick: () => { panel.tab = key; renderPanel(); } }, label);
    const toggle = settingToggle;

    const body = h("div", { class: "yta-body" });
    const scrollTop = panel.el.scrollTop;
    fillEl(panel.el, 
      chipsBar(g.id),
      S.settings.shortcuts ? h("div", { class: "yta-keys" }, tr("shortcutsHint")) : null,
      h("div", { class: "yta-sub" },
        h("h2", null, g.name),
        h("span", { class: "yta-muted" }, tr("nChannels", channels.length)),
        h("div", { class: "yta-tabs" }, tabBtn("videos", tr("tabVideos")), tabBtn("channels", tr("colChannels"))),
        panel.tab === "videos" ? [
          playUrl ? h("a", { class: "yta-action yta-primary", href: playUrl, title: tr("playUnwatchedTip") }, tr("playAllBtn")) : null,
          unwatched.length ? h("button", { class: "yta-action", onclick: () => setWatched(unwatched.map((v) => v.vid), true) }, tr("markAllSeen")) : null,
          unwatched.length ? h("button", { class: "yta-action", title: tr("addUnwatchedTip"),
            onclick: (e) => { e.stopPropagation(); openPlaylistPopover(e.currentTarget, unwatched.slice(0, 50).map((v) => v.vid)); } }, tr("playlistBtn")) : null,
          toggle("hideWatched", tr("hideWatched")),
          toggle("hideShorts", tr("hideShorts")),
        ] : null),
      panel.tab === "videos"
        ? h("div", { class: "yta-sub yta-sub2" },
            h("div", { class: "yta-tabs" },
              DUR_FILTERS.map(([key, label]) =>
                h("button", { class: "yta-tab" + (panel.durFilter === key ? " yta-on" : ""), onclick: () => { panel.durFilter = key; renderPanel(); } }, tr(label)))),
            h("span", { class: "yta-budget" },
              "⏱ " + tr("iHave") + " ",
              h("input", { ...noYtKeys, type: "number", min: "1", max: "600", value: String(panel.budget), class: "yta-budget-in",
                onchange: (e) => { panel.budget = Math.max(1, Math.min(600, Number(e.target.value) || 20)); renderPanel(); } }),
              " " + tr("minutes")),
            budget.url
              ? h("a", { class: "yta-action yta-primary", href: budget.url, title: budget.pick.map((v) => v.title).join("\n") },
                  "▶ " + tr("budgetPlay", budget.pick.length, fmtDuration(budget.total)))
              : h("span", { class: "yta-muted" }, allVideos.some((v) => v.dur) ? tr("budgetNone") : tr("durLoading")))
        : null,
      body
    );
    if (!channels.length) {
      body.append(h("p", { class: "yta-empty" }, tr("groupEmptyYt")));
      return;
    }
    if (panel.tab === "channels") {
      renderChannelList(body, channels);
      return;
    }
    if (loaded < channels.length) {
      body.append(h("p", { class: "yta-muted yta-loading" }, tr("loadingNofM", loaded, channels.length)));
    }
    ensureDurations(channels, allVideos);
    if (!shown.length) {
      if (loaded === channels.length) body.append(h("p", { class: "yta-empty" }, S.settings.hideWatched ? tr("allSeen") : tr("noRecentVideo")));
      return;
    }
    body.append(h("div", { class: "yta-grid" }, shown.map(videoCard)));
    panel.el.scrollTop = scrollTop;
  }

  function videoCard(v) {
    const href = v.short ? `/shorts/${v.vid}` : `/watch?v=${v.vid}`;
    const isNew = v.published > panel.prevSeen && !v.watched;
    return h("div", { class: "yta-video" + (v.watched ? " yta-watched" : "") },
      h("div", { class: "yta-thumbwrap" },
        h("a", { href, class: "yta-thumb" },
          h("img", { src: `https://i.ytimg.com/vi/${v.vid}/mqdefault.jpg`, alt: "", loading: "lazy" })),
        isNew ? h("span", { class: "yta-tag" }, tr("newTag")) : null,
        v.dur ? h("span", { class: "yta-dur" }, fmtDuration(v.dur)) : null,
        v.watched ? h("span", { class: "yta-tag yta-tag-seen" }, tr("seenTag")) : null,
        h("button", {
          class: "yta-pl-btn",
          title: tr("addToPlaylist"),
          onclick: (e) => { e.stopPropagation(); openPlaylistPopover(e.currentTarget, [v.vid]); },
        }, "＋"),
        h("button", {
          class: "yta-seen-btn",
          title: v.watched ? tr("markUnseen") : tr("markSeen"),
          onclick: () => setWatched([v.vid], !v.watched),
        }, v.watched ? "↺" : "✓")),
      h("div", { class: "yta-meta" },
        h("img", { class: "yta-avatar", src: v.channelThumb || api.runtime.getURL("icons/icon48.png"), alt: "", loading: "lazy" }),
        h("div", null,
          h("a", { href, class: "yta-vtitle", title: v.title }, v.title),
          h("a", { href: `/channel/${v.channelId}`, class: "yta-vchan" }, v.channelTitle),
          h("div", { class: "yta-vinfo" }, fmtViews(v.views) + timeAgo(v.published)))));
  }

  function renderChannelList(body, channels) {
    const coll = new Intl.Collator(UI_LANG, { sensitivity: "base", numeric: true });
    const sorted = channels.slice().sort((a, b) => coll.compare(a.title || "", b.title || ""));
    body.append(h("div", { class: "yta-channels" },
      sorted.map((c) => {
        const f = S.cache[c.id];
        const last = f && f.items.length ? Math.max(...f.items.map((v) => v.published)) : 0;
        return h("a", { class: "yta-channel", href: channelUrl(c) },
          h("img", { src: c.thumb || api.runtime.getURL("icons/icon48.png"), alt: "", loading: "lazy" }),
          h("span", { class: "yta-ctext" },
            h("span", { class: "yta-ctitle" }, c.title || c.handle || c.id),
            h("span", { class: "yta-csub" }, last ? tr("lastVideo", timeAgo(last)) : "")),
          c.subscribed ? null : h("span", { class: "yta-badge" }, tr("notSubscribed")));
      })));
  }

  // ---------- Chaîne de la page affichée ----------
  function pageChannelRef() {
    const p = location.pathname;
    let m = p.match(/^\/channel\/(UC[\w-]{22})/);
    if (m) return { id: m[1] };
    m = p.match(/^\/(@[^/]+)/);
    if (m) return { handle: decodeURIComponent(m[1]) };
    m = p.match(/^\/(c|user)\/([^/]+)/);
    if (m) return { path: `/${m[1]}/${m[2]}` };
    if (p === "/watch") {
      // la page doit déjà afficher la vidéo de l'adresse (sinon c'est encore la chaîne de la vidéo précédente)
      const flexy = document.querySelector("ytd-watch-flexy");
      const vid = new URLSearchParams(location.search).get("v");
      if (flexy && flexy.hasAttribute("video-id") && flexy.getAttribute("video-id") !== vid) return null;
      const a = document.querySelector("ytd-watch-metadata ytd-channel-name a[href], ytd-video-owner-renderer a[href]");
      const href = a && a.getAttribute("href");
      if (!href) return null;
      const mm = href.match(/^\/(?:channel\/(UC[\w-]{22})|(@[^/?]+))/);
      if (mm) return mm[1] ? { id: mm[1] } : { handle: decodeURIComponent(mm[2]) };
      return { path: href };
    }
    return null;
  }

  async function lookupChannel(ref) {
    if (!ref) return null;
    if (ref.id && S.data.channels[ref.id]) return S.data.channels[ref.id];
    if (ref.handle) {
      const k = norm(ref.handle);
      const found = Object.values(S.data.channels).find((c) => norm(c.handle) === k);
      if (found) return found;
    }
    const path = ref.id ? `/channel/${ref.id}` : ref.handle ? `/${ref.handle}` : ref.path;
    const r = await fetch(`https://www.youtube.com${path}`, { credentials: "include" });
    if (!r.ok) return null;
    const html = await r.text();
    const pick = (re) => { const x = html.match(re); return x ? x[1] : ""; };
    const id = ref.id || pick(/<link rel="canonical" href="https:\/\/www\.youtube\.com\/channel\/(UC[\w-]{22})"/) || pick(/"externalId":"(UC[\w-]{22})"/);
    if (!id) return null;
    if (S.data.channels[id]) return S.data.channels[id];
    const decode = (s) => new DOMParser().parseFromString(s, "text/html").documentElement.textContent || "";
    return {
      id,
      title: decode(pick(/<meta property="og:title" content="([^"]*)"/)),
      thumb: pick(/<meta property="og:image" content="([^"]*)"/),
      handle: ref.handle || "",
      subscribed: false,
      unknown: true,
    };
  }

  async function updateCurrent() {
    const ref = pageChannelRef();
    const key = ref ? JSON.stringify(ref) : "";
    if (key === S.currentKey) return S.current;
    S.currentKey = key;
    S.current = null;
    renderAll();
    if (!ref) return null;
    try {
      const c = await lookupChannel(ref);
      if (S.currentKey === key) {
        S.current = c;
        renderAll();
      }
    } catch (_) { /* page non reconnue */ }
    return S.current;
  }

  // ---------- Vidéo regardée ----------
  let lastWatchedMark = "";
  function trackWatched() {
    let vid = null;
    if (location.pathname === "/watch") vid = new URLSearchParams(location.search).get("v");
    else {
      const m = location.pathname.match(/^\/shorts\/([\w-]{11})/);
      if (m) vid = m[1];
    }
    if (vid && vid !== lastWatchedMark) {
      lastWatchedMark = vid;
      if (!S.watched[vid]) setWatched([vid], true);
    }
  }

  // ---------- Fenêtres (popovers) ----------
  function closePopover() {
    if (popover) popover.remove();
    popover = null;
  }

  function placePopover(anchor) {
    const r = anchor.getBoundingClientRect();
    const w = popover.offsetWidth;
    const hgt = popover.offsetHeight;
    const inGuide = anchor.closest("ytd-guide-renderer, ytd-mini-guide-renderer");
    let left;
    let top;
    if (inGuide) {
      left = r.right + 8;
      top = Math.min(r.top, window.innerHeight - hgt - 12);
    } else {
      left = Math.min(r.left, window.innerWidth - w - 12);
      top = r.bottom + 8;
      if (top + hgt > window.innerHeight - 8) top = Math.max(8, r.top - hgt - 8);
    }
    Object.assign(popover.style, { left: Math.max(8, left) + "px", top: Math.max(8, top) + "px" });
  }

  function openFilePopover(anchor, { heading = tr("organizeIn"), subscribed = false, suggested = [] } = {}) {
    closePopover();
    if (!S.current) return;
    const c = S.current;
    const toggle = (gid, on) =>
      mutate((d) => {
        const g = d.groups.find((x) => x.id === gid);
        if (!g) return;
        if (on) {
          if (!g.channelIds.includes(c.id)) g.channelIds.push(c.id);
          g.excluded = (g.excluded || []).filter((id) => id !== c.id);
          ensureChannel(d, c, subscribed);
        } else {
          g.channelIds = g.channelIds.filter((id) => id !== c.id);
          // retrait manuel : les règles automatiques ne la remettront pas
          if (ruleKeywords(g).length && !(g.excluded || []).includes(c.id)) g.excluded = [...(g.excluded || []), c.id];
        }
      });
    const render = () => {
      if (!popover) return;
      fillEl(popover, 
        h("div", { class: "yta-pop-title" }, heading),
        h("div", { class: "yta-pop-sub" }, c.title || c.handle),
        h("div", { class: "yta-pop-list" },
          S.data.groups.map((g) => {
            const on = g.channelIds.includes(c.id);
            // case à cocher dessinée : YouTube peut annuler l'effet normal d'un clic, on gère le clic nous-mêmes
            return h("div", {
                class: "yta-pop-item" + (on ? " yta-on" : ""),
                role: "checkbox",
                "aria-checked": on ? "true" : "false",
                tabindex: "0",
                onclick: (e) => {
                  e.preventDefault();
                  toggle(g.id, !on).then(render, (err) => showError(err));
                },
                onkeydown: (e) => {
                  if (e.key === " " || e.key === "Enter") {
                    e.preventDefault();
                    e.stopPropagation();
                    toggle(g.id, !on).then(render, (err) => showError(err));
                  }
                },
              },
              h("span", { class: "yta-box" }, on ? "✓" : ""),
              gMark(g),
              h("span", null, g.name),
              suggested.includes(g.id) ? h("span", { class: "yta-auto", title: tr("addedByRule") }, tr("autoTag")) : null);
          })),
        h("div", { class: "yta-pop-new" },
          h("input", {
            type: "text",
            placeholder: tr("newGroupPh"),
            maxlength: "60",
            onkeydown: (e) => {
              e.stopPropagation(); // pas de raccourcis YouTube pendant la saisie
              if (e.key === "Enter") {
                e.preventDefault();
                create(e.currentTarget);
              } else if (e.key === "Escape") closePopover();
            },
            onkeyup: (e) => e.stopPropagation(),
            onkeypress: (e) => e.stopPropagation(),
          }),
          h("button", { type: "button", onclick: (e) => { e.preventDefault(); create(e.currentTarget.parentNode.querySelector("input")); } }, tr("create"))),
        h("div", { class: "yta-pop-err" })
      );
    };
    const showError = (err) => {
      logDiag("ranger", String((err && err.message) || err));
      const el = popover && popover.querySelector(".yta-pop-err");
      if (el) el.textContent = tr("failedX", (err && err.message) || err);
    };
    const create = (input) => {
      const name = (input.value || "").trim().slice(0, 60);
      if (!name) {
        input.focus();
        return;
      }
      mutate((d) => {
        d.groups.push({ id: uid(), name, color: GROUP_COLORS[d.groups.length % GROUP_COLORS.length], channelIds: [c.id] });
        ensureChannel(d, c, subscribed);
      }).then(render, showError);
    };
    popover = h("div", { class: "yta-popover", onclick: (e) => e.stopPropagation() });
    popover._render = render;
    document.body.append(popover);
    render();
    placePopover(anchor);
  }

  // ---------- Ajout à une playlist ----------
  async function openPlaylistPopover(anchor, vids) {
    closePopover();
    const yt = globalThis.__ytAbos;
    popover = h("div", { class: "yta-popover", onclick: (e) => e.stopPropagation() },
      h("div", { class: "yta-pop-title" }, vids.length > 1 ? tr("addNVideosTo", vids.length) : tr("addToEllipsis")),
      h("div", { class: "yta-pop-sub" }, tr("loadingPlaylists")));
    document.body.append(popover);
    placePopover(anchor);
    if (!yt) return;
    const pop = popover;
    try {
      const { playlists } = await yt.getPlaylists({ videoId: vids[0] });
      if (popover !== pop) return;
      fillEl(pop, 
        h("div", { class: "yta-pop-title" }, vids.length > 1 ? tr("addNVideosTo", vids.length) : tr("addToEllipsis")),
        h("div", { class: "yta-pop-list" },
          playlists.map((p) =>
            h("div", {
                class: "yta-pop-item",
                role: "button",
                tabindex: "0",
                onclick: async (e) => {
                  const row = e.currentTarget;
                  row.classList.add("yta-busy");
                  try {
                    await yt.addToPlaylist({ playlistId: p.id, videoIds: vids });
                    row.querySelector(".yta-state").textContent = tr("addedCheck");
                  } catch (err) {
                    row.querySelector(".yta-state").textContent = tr("failedLower");
                    logDiag("playlists", String(err.message || err));
                  }
                  row.classList.remove("yta-busy");
                },
              },
              h("span", { class: "yta-ico" }, p.id === "WL" ? "🕒" : "≡"),
              h("span", { class: "yta-name" }, p.title),
              h("span", { class: "yta-state yta-count" }, p.has && vids.length === 1 ? tr("alreadyIn") : "")))));
      placePopover(anchor);
    } catch (e) {
      if (popover === pop) pop.querySelector(".yta-pop-sub").textContent = tr("cantReadPlaylists", e.message || e);
    }
  }

  function openGroupsPopover(anchor) {
    closePopover();
    popover = h("div", { class: "yta-popover", onclick: (e) => e.stopPropagation() });
    popover.append(
      h("div", { class: "yta-pop-title" }, tr("myGroups")),
      S.data.groups.length
        ? h("div", { class: "yta-pop-list" },
            S.data.groups.map((g) => {
              const n = newCount(g);
              return h("div", { class: "yta-pop-item", role: "button", tabindex: "0", onclick: () => openPanel(g.id) },
                gMark(g),
                h("span", { class: "yta-name" }, g.name),
                n ? h("span", { class: "yta-new" }, String(n)) : h("span", { class: "yta-count" }, String(g.channelIds.length)));
            }))
        : h("a", { class: "yta-pop-item", href: managerUrl(), target: "_blank" }, tr("createGroupPlus"))
    );
    document.body.append(popover);
    placePopover(anchor);
  }

  // ---------- Proposition de ranger après un abonnement ----------
  function onSubscribeClick(e) {
    if (!S.settings.promptOnSubscribe || !extAlive()) return;
    const btn = e.target.closest && e.target.closest("button");
    if (!btn) return;
    const host = btn.closest("#subscribe-button, ytd-subscribe-button-renderer, yt-subscribe-button-view-model");
    if (!host) return;
    // Seulement quand on s'abonne (pas quand on ouvre le menu « Abonné » pour se désabonner)
    const re = /^(s['’]abonner|subscribe)\b/i;
    if (!re.test((btn.textContent || "").trim()) && !re.test((btn.getAttribute("aria-label") || "").trim())) return;
    setTimeout(async () => {
      const c = await updateCurrent();
      if (!c) return;
      let suggested = [];
      await mutate((d) => {
        ensureChannel(d, c, true);
        const cache = S.cache;
        for (const g of d.groups) {
          if (!g.channelIds.includes(c.id) && !(g.excluded || []).includes(c.id) && matchesRules(g, d.channels[c.id], cache[c.id])) {
            g.channelIds.push(c.id);
            suggested.push(g.id);
          }
        }
      });
      S.current = S.data.channels[c.id] || c;
      if (document.contains(host)) openFilePopover(host, { heading: tr("subscribedOrganize"), subscribed: true, suggested });
    }, 1200);
  }

  // ---------- Filtres sur la page Abonnements de YouTube ----------
  let subsGroup = "all";
  function subsFilter() {
    const on = S.settings.subsFilter && location.pathname === "/feed/subscriptions";
    const browse = document.querySelector('ytd-browse[page-subtype="subscriptions"]');
    if (!on || !browse) {
      document.querySelectorAll(".yta-subsbar").forEach((b) => b.remove());
      document.querySelectorAll(".yta-hidden").forEach((el) => el.classList.remove("yta-hidden"));
      return;
    }
    const grid = browse.querySelector("ytd-rich-grid-renderer, ytd-section-list-renderer");
    if (!grid) return;
    let bar = browse.querySelector(".yta-subsbar");
    const sig = JSON.stringify([subsGroup, S.settings.hideWatched, S.settings.hideShorts, S.data.groups.map((g) => [g.id, g.name, g.icon, g.color])]);
    if (!bar) {
      bar = h("div", { class: "yta-subsbar" });
      grid.before(bar);
    }
    if (bar.dataset.sig !== sig) {
      bar.dataset.sig = sig;
      const chip = (key, label, mark) =>
        h("button", { class: "yta-chip" + (subsGroup === key ? " yta-on" : ""), onclick: () => { subsGroup = key; subsFilter(); } }, mark || null, label);
      const toggle = settingToggle;
      fillEl(bar, 
        h("div", { class: "yta-chips" },
          chip("all", tr("all")),
          S.data.groups.map((g) => chip(g.id, g.name, gMark(g))),
          chip("none", tr("viewNone"))),
        h("div", { class: "yta-subs-toggles" }, toggle("hideWatched", tr("hideWatched")), toggle("hideShorts", tr("hideShorts"))));
    }
    // Correspondance @pseudo → chaîne
    const byHandle = new Map();
    for (const c of Object.values(S.data.channels)) if (c.handle) byHandle.set(norm(c.handle), c.id);
    const inAnyGroup = new Set(S.data.groups.flatMap((g) => g.channelIds));
    const g = gById(subsGroup);
    const members = g ? new Set(g.channelIds) : null;
    grid.querySelectorAll("ytd-rich-item-renderer, ytd-video-renderer, ytd-grid-video-renderer").forEach((item) => {
      if (item.closest("ytd-rich-shelf-renderer")) return; // étagère Shorts, traitée plus bas
      const ch = item.querySelector('a[href^="/@"], a[href^="/channel/"]');
      let cid = null;
      if (ch) {
        const href = decodeURIComponent(ch.getAttribute("href"));
        const m = href.match(/^\/channel\/(UC[\w-]{22})/);
        cid = m ? m[1] : byHandle.get(norm(href.slice(1).split(/[/?]/)[0])) || null;
      }
      const link = item.querySelector('a[href*="/watch?v="], a[href^="/shorts/"]');
      const href = link ? link.getAttribute("href") : "";
      const vm = href.match(/[?&]v=([\w-]{11})|\/shorts\/([\w-]{11})/);
      const vid = vm ? vm[1] || vm[2] : null;
      const progress = item.querySelector("ytd-thumbnail-overlay-resume-playback-renderer, yt-thumbnail-overlay-progress-bar-view-model, [class*='WatchedProgressBar']");
      let hide = false;
      if (members) hide = !cid || !members.has(cid);
      else if (subsGroup === "none") hide = !!cid && inAnyGroup.has(cid);
      if (!hide && S.settings.hideWatched && ((vid && S.watched[vid]) || progress)) hide = true;
      if (!hide && S.settings.hideShorts && href.startsWith("/shorts/")) hide = true;
      item.classList.toggle("yta-hidden", hide);
    });
    grid.querySelectorAll("ytd-rich-section-renderer").forEach((sec) => {
      const shorts = sec.querySelector("ytd-rich-shelf-renderer[is-shorts], ytd-reel-shelf-renderer");
      sec.classList.toggle("yta-hidden", !!shorts && (S.settings.hideShorts || subsGroup !== "all"));
    });
  }

  // ---------- Raccourcis clavier ----------
  function onKey(e) {
    if (!S.settings.shortcuts || e.ctrlKey || e.metaKey || !extAlive()) return;
    const t = e.target;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    // Alt+G : ouvrir / fermer les groupes
    if (e.altKey && e.code === "KeyG") {
      e.preventDefault();
      e.stopPropagation();
      if (panel.el) closePanel();
      else if (S.data.groups.length) openPanel(panel.lastGroup && gById(panel.lastGroup) ? panel.lastGroup : S.data.groups[0].id);
      return;
    }
    if (!panel.el || e.altKey) return;
    const groups = S.data.groups;
    const i = groups.findIndex((g) => g.id === panel.groupId);
    let next = null;
    if (/^Digit[1-9]$/.test(e.code)) next = groups[Number(e.code.slice(5)) - 1];
    else if (e.key === "ArrowRight" || e.key === "j") next = groups[(i + 1) % groups.length];
    else if (e.key === "ArrowLeft" || e.key === "k") next = groups[(i - 1 + groups.length) % groups.length];
    else if (e.key === "m" && panel.tab === "videos") {
      const g = gById(panel.groupId);
      if (!g) return;
      const vids = buildVideos(g.channelIds.map((id) => S.data.channels[id]).filter(Boolean), S.cache, { hideShorts: S.settings.hideShorts, watched: S.watched })
        .filter((v) => !v.watched).map((v) => v.vid);
      if (vids.length) setWatched(vids, true);
    } else if (e.key === "p") {
      const a = panel.el.querySelector(".yta-action.yta-primary");
      if (a) a.click();
    } else return;
    e.preventDefault();
    e.stopPropagation();
    if (next) openPanel(next.id);
  }

  // ---------- Fiche de chaîne au survol ----------
  const infoCache = new Map(); // "id:UC…" ou "h:@pseudo" → infos
  const cardFeeds = new Map(); // id → flux (indépendant du cache des groupes, qui est rechargé)
  const hover = { el: null, key: "", anchor: null, showT: null, hideT: null, token: 0 };
  const CHANNEL_HREF = /^(?:https?:\/\/(?:www\.)?youtube\.com)?\/(?:channel\/(UC[\w-]{22})|(@[^/?#]+))(?:\/(?:featured|videos|shorts|streams|about|playlists|community))?\/?(?:[?#].*)?$/;

  function jsonText(s) {
    try {
      return JSON.parse('"' + s + '"');
    } catch (_) {
      return s;
    }
  }

  async function channelInfo(ref) {
    const key = ref.id ? "id:" + ref.id : "h:" + norm(ref.handle);
    if (infoCache.has(key)) return infoCache.get(key);
    const p = (async () => {
      const path = ref.id ? `/channel/${ref.id}` : `/${encodeURIComponent(ref.handle).replace(/^%40/, "@")}`;
      const r = await fetch(`https://www.youtube.com${path}`, { credentials: "include" });
      if (!r.ok) throw new Error("HTTP " + r.status);
      const html = await r.text();
      const pick = (re) => { const m = html.match(re); return m ? m[1] : ""; };
      const decode = (x) => new DOMParser().parseFromString(x, "text/html").documentElement.textContent || "";
      const id = ref.id || pick(/<link rel="canonical" href="https:\/\/www\.youtube\.com\/channel\/(UC[\w-]{22})"/) || pick(/"externalId":"(UC[\w-]{22})"/);
      if (!id) throw new Error("Chaîne introuvable");
      const subs = pick(/"(?:simpleText|content|text)":"([^"]{1,40}?(?:abonnés|abonné|subscribers?))"/i);
      const videos = pick(/"(?:simpleText|content|text)":"([^"]{1,30}?(?:vidéos|vidéo|videos?))"/i);
      const handle = ref.handle || pick(/"canonicalBaseUrl":"\/(@[^"]+)"/) || (pick(/"vanityChannelUrl":"https?:\/\/www\.youtube\.com\/(@[^"]+)"/));
      const sub = html.match(/"subscribed":(true|false)/);
      const liveNow = /BADGE_STYLE_TYPE_LIVE_NOW|"style":"LIVE"|THUMBNAIL_OVERLAY_BADGE_STYLE_LIVE/.test(html);
      const info = {
        id,
        title: decode(pick(/<meta property="og:title" content="([^"]*)"/)),
        thumb: pick(/<meta property="og:image" content="([^"]*)"/),
        description: decode(pick(/<meta property="og:description" content="([^"]*)"/)),
        handle: handle ? decodeURIComponent(handle) : "",
        subs: jsonText(subs),
        videos: jsonText(videos),
        subscribed: sub ? sub[1] === "true" : null,
        liveNow,
      };
      return info;
    })();
    infoCache.set(key, p);
    p.catch(() => infoCache.delete(key));
    return p;
  }

  function hideCard() {
    clearTimeout(hover.showT);
    clearTimeout(hover.hideT);
    if (hover.el) hover.el.remove();
    hover.el = null;
    hover.key = "";
    hover.info = null;
    hover.token++;
  }

  // Position réelle de la souris (plus fiable que :hover quand le contenu est redessiné)
  const mouse = { x: -1, y: -1 };
  document.addEventListener("mousemove", (e) => { mouse.x = e.clientX; mouse.y = e.clientY; }, { passive: true, capture: true });
  function pointerInside(el) {
    const r = el.getBoundingClientRect();
    return mouse.x >= r.left - 4 && mouse.x <= r.right + 4 && mouse.y >= r.top - 4 && mouse.y <= r.bottom + 4;
  }

  function scheduleHide() {
    clearTimeout(hover.hideT);
    hover.hideT = setTimeout(() => {
      // la souris est encore sur la fiche (son contenu a pu être redessiné) : on la garde
      if (hover.el && (hover.busy || pointerInside(hover.el))) return;
      hideCard();
    }, 350);
  }

  function placeCard(anchor) {
    const el = hover.el;
    const r = anchor.getBoundingClientRect();
    const w = el.offsetWidth;
    const hgt = el.offsetHeight;
    let left = Math.min(Math.max(8, r.left), window.innerWidth - w - 12);
    let top = r.bottom + 8;
    if (top + hgt > window.innerHeight - 8) top = Math.max(8, r.top - hgt - 8);
    Object.assign(el.style, { left: left + "px", top: top + "px" });
  }

  async function showCard(anchor, ref) {
    const key = ref.id || norm(ref.handle);
    if (hover.el && hover.key === key) return;
    hideCard();
    hover.key = key;
    const token = ++hover.token;
    hover.el = h("div", {
      class: "yta-hovercard",
      onmouseenter: () => clearTimeout(hover.hideT),
      onmouseleave: scheduleHide,
    }, h("div", { class: "yta-hc-loading" }, tr("loading")));
    document.body.append(hover.el);
    placeCard(anchor);
    let info;
    try {
      info = await channelInfo(ref);
    } catch (e) {
      if (token === hover.token && hover.el) fillEl(hover.el, h("div", { class: "yta-hc-loading" }, tr("cantLoadChannel")));
      return;
    }
    if (token !== hover.token || !hover.el) return;
    // on garde la description pour la recherche de la page de gestion
    const known = S.data.channels[info.id];
    if (known && info.description && !known.description) mutate((d) => { if (d.channels[info.id]) d.channels[info.id].description = info.description.slice(0, 400); }).catch(() => {});
    hover.info = info;
    hover.anchorEl = anchor;
    hover.sort = "recent";
    renderCard(info, anchor);
    loadCardVideos(info, "recent");
    // Flux RSS : utilisé pour les règles automatiques (titres des vidéos) et en secours
    refreshFeeds([info.id], { concurrency: 1 }).then((cache) => {
      cardFeeds.set(info.id, cache[info.id]);
      const st = vidCache.get(info.id + ":recent");
      if (st && st.error && !st.items.length && token === hover.token) {
        st.items = rssItems(cache[info.id]);
        drawVideoList(info);
      }
    });
  }

  // ---------- Liste de vidéos de la fiche (défilement + tri) ----------
  const vidCache = new Map(); // "UC…:recent|popular|oldest" → { items, next, done, loading, error }
  const SORTS = [["recent", "sortRecent"], ["popular", "sortPopular"], ["oldest", "sortOldest"], ["live", "sortLive"]];

  function rssItems(feed) {
    return ((feed && feed.items) || [])
      .filter((v) => !v.short)
      .map((v) => ({ vid: v.vid, title: v.title, when: timeAgo(v.published), views: fmtViews(v.views).replace(/ · $/, ""), duration: "" }));
  }

  async function loadCardVideos(info, sort, more = false) {
    const key = info.id + ":" + sort;
    let st = vidCache.get(key);
    if (!st) vidCache.set(key, (st = { items: [], next: null, done: false, loading: false, error: null }));
    if (st.loading) return;
    if (more ? !st.next : st.items.length || st.done || st.error) {
      drawVideoList(info);
      return;
    }
    const yt = globalThis.__ytAbos;
    st.loading = true;
    drawVideoList(info);
    try {
      if (!yt) throw new Error("module YouTube indisponible");
      const r = await yt.channelVideos({ channelId: info.id, sort, continuation: more ? st.next : null });
      const seen = new Set(st.items.map((v) => v.vid));
      st.items.push(...r.videos.filter((v) => v.vid && !seen.has(v.vid) && seen.add(v.vid)));
      st.next = r.next || null;
      st.done = !st.next;
      st.fallback = !!r.fallback;
    } catch (e) {
      st.error = String(e.message || e);
      logDiag("fiche de survol", `Vidéos (${sort}) : ${st.error}`);
      if (sort === "recent" && !st.items.length) st.items = rssItems(cardFeeds.get(info.id) || S.cache[info.id]);
      st.done = true;
    }
    st.loading = false;
    drawVideoList(info);
    // si la liste ne remplit pas sa zone, on charge la suite
    const list = hover.el && hover.el.querySelector(".yta-hc-list");
    if (list && hover.info === info && hover.sort === sort && st.next && list.scrollHeight <= list.clientHeight + 40) loadCardVideos(info, sort, true);
  }

  function drawVideoList(info) {
    if (!hover.el || hover.info !== info) return;
    const box = hover.el.querySelector(".yta-hc-videos");
    if (!box) return;
    const sort = hover.sort;
    const st = vidCache.get(info.id + ":" + sort) || { items: [], loading: true };
    box.querySelectorAll(".yta-hc-tab").forEach((t) => t.classList.toggle("yta-on", t.dataset.sort === sort));
    const list = box.querySelector(".yta-hc-list");
    fillEl(list,
      st.items.map((v) =>
        h("a", { class: "yta-hc-row", href: `/watch?v=${v.vid}`, title: v.title },
          h("span", { class: "yta-hc-th" },
            h("img", { src: `https://i.ytimg.com/vi/${v.vid}/mqdefault.jpg`, alt: "", loading: "lazy" }),
            v.live
              ? h("span", { class: "yta-hc-dur yta-hc-live" }, tr("liveNow"))
              : v.upcoming
                ? h("span", { class: "yta-hc-dur yta-hc-up" }, tr("upcoming"))
                : v.duration ? h("span", { class: "yta-hc-dur" }, v.duration) : null,
            S.watched[v.vid] ? h("span", { class: "yta-hc-seen" }, tr("seenTag")) : null),
          h("span", { class: "yta-hc-rt" },
            h("span", { class: "yta-hc-vt" }, v.title),
            h("span", { class: "yta-hc-vm" },
              v.upcoming && v.startTime
                ? tr("scheduledFor", new Date(v.startTime).toLocaleString(UI_LANG, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }))
                : [v.views, v.when].filter(Boolean).join(" · "))))),
      st.loading ? h("div", { class: "yta-hc-more" }, tr("loading")) : null,
      !st.loading && !st.items.length
        ? h("div", { class: "yta-hc-more" }, sort === "live" && !st.error ? tr("noLives") : st.fallback && sort === "oldest" ? tr("sortUnavailable") : st.error ? tr("videosUnavailable") : tr("noVideo"))
        : null,
      !st.loading && st.fallback && sort === "popular" && st.items.length ? h("div", { class: "yta-hc-more" }, tr("approxRanking")) : null
    );
    if (hover.anchorEl && !box.dataset.placed && st.items.length) {
      box.dataset.placed = "1";
      placeCard(hover.anchorEl);
    }
  }

  function renderCard(info, anchor) {
    const el = hover.el;
    const known = S.data.channels[info.id];
    const subscribed = known && S.data.lastSync ? !!known.subscribed : info.subscribed != null ? info.subscribed : !!(known && known.subscribed);
    const groups = S.data.groups;
    const oldList = el.querySelector(".yta-hc-list");
    const keepScroll = oldList ? oldList.scrollTop : 0;
    const chan = { id: info.id, title: info.title, handle: info.handle, thumb: info.thumb };
    const url = info.handle ? `/${info.handle}` : `/channel/${info.id}`;

    const toggleGroup = (g, on) =>
      mutate((d) => {
        const gg = d.groups.find((x) => x.id === g.id);
        if (!gg) return;
        if (on) {
          if (!gg.channelIds.includes(info.id)) gg.channelIds.push(info.id);
          gg.excluded = (gg.excluded || []).filter((x) => x !== info.id);
          ensureChannel(d, chan, false);
        } else {
          gg.channelIds = gg.channelIds.filter((x) => x !== info.id);
          if (ruleKeywords(gg).length && !(gg.excluded || []).includes(info.id)) gg.excluded = [...(gg.excluded || []), info.id];
        }
      }).then(() => hover.el && renderCard(info, anchor));

    const subBtn = h("button", {
      class: "yta-hc-sub" + (subscribed ? " yta-hc-subbed" : ""),
      onclick: async (e) => {
        const b = e.currentTarget;
        const yt = globalThis.__ytAbos;
        if (!yt) return;
        if (subscribed && b.dataset.confirm !== "1") {
          b.dataset.confirm = "1";
          b.textContent = tr("confirmUnsubBtn");
          b.classList.add("yta-hc-danger");
          return;
        }
        b.disabled = true;
        hover.busy = true;
        b.textContent = subscribed ? tr("unsubscribing") : tr("subscribing");
        try {
          await yt.setSubscription({ action: subscribed ? "unsubscribe" : "subscribe", channelId: info.id });
          info.subscribed = !subscribed;
          let auto = [];
          await mutate((d) => {
            ensureChannel(d, chan, !subscribed);
            d.channels[info.id].subscribed = !subscribed;
            if (!subscribed) {
              const before = new Set(d.groups.filter((g) => g.channelIds.includes(info.id)).map((g) => g.id));
              applyRules(d, { [info.id]: cardFeeds.get(info.id) }, [info.id]);
              auto = d.groups.filter((g) => g.channelIds.includes(info.id) && !before.has(g.id)).map((g) => g.name);
            }
          });
          if (hover.el) {
            renderCard(info, anchor);
            if (auto.length) {
              const note = hover.el.querySelector(".yta-hc-note");
              if (note) note.textContent = tr("autoOrganizedIn", auto.join(", "));
            }
          }
        } catch (err) {
          b.disabled = false;
          b.textContent = tr("failedRetry");
          logDiag("fiche de survol", String(err.message || err));
        } finally {
          hover.busy = false;
        }
      },
    }, subscribed ? tr("subscribed") : tr("subscribe"));

    fillEl(el, 
      h("div", { class: "yta-hc-head" },
        h("a", { href: url }, h("img", { class: "yta-hc-avatar", src: info.thumb || api.runtime.getURL("icons/icon48.png"), alt: "" })),
        h("div", { class: "yta-hc-id" },
          h("a", { class: "yta-hc-title", href: url }, info.title || info.handle),
          h("div", { class: "yta-hc-meta" }, [info.handle, info.subs, info.videos].filter(Boolean).join(" · ")),
          info.liveNow
            ? h("button", { class: "yta-hc-livepill", onclick: () => { hover.sort = "live"; loadCardVideos(info, "live"); } }, h("span", { class: "yta-live-dot" }), tr("liveNow"))
            : null)),
      info.description ? h("div", { class: "yta-hc-desc" }, info.description) : null,
      h("div", { class: "yta-hc-videos", dataset: oldList ? { placed: "1" } : {} },
        h("div", { class: "yta-hc-tabs" },
          SORTS.map(([key, label]) =>
            h("button", { class: "yta-hc-tab", dataset: { sort: key }, onclick: () => {
              if (hover.sort === key) return;
              hover.sort = key;
              const l = hover.el && hover.el.querySelector(".yta-hc-list");
              if (l) l.scrollTop = 0;
              loadCardVideos(info, key);
            } }, key === "live" && info.liveNow ? h("span", { class: "yta-live-dot" }) : null, tr(label)))),
        h("div", { class: "yta-hc-list", onscroll: (e) => {
          const l = e.currentTarget;
          if (l.scrollTop + l.clientHeight > l.scrollHeight - 120) loadCardVideos(info, hover.sort, true);
        } })),
      groups.length
        ? h("div", { class: "yta-hc-groups" },
            h("span", { class: "yta-hc-label" }, tr("groupsLabel")),
            groups.map((g) => {
              const on = g.channelIds.includes(info.id);
              return h("button", { class: "yta-hc-chip" + (on ? " yta-on" : ""), title: on ? tr("removeFromThisGroup") : tr("addToThisGroup"), onclick: () => toggleGroup(g, !on) },
                gMark(g), g.name, on ? " ✓" : "");
            }))
        : null,
      h("div", { class: "yta-hc-note" }),
      h("div", { class: "yta-hc-actions" },
        subBtn,
        h("a", { class: "yta-hc-link", href: url }, tr("viewChannel")),
        h("button", {
          class: "yta-hc-mute",
          title: tr("muteChannelTip"),
          onclick: async () => {
            const st = await loadSettings();
            const list = (st.mutedChannels || []).filter((c) => c.id !== info.id);
            list.push({ id: info.id, handle: info.handle || "", title: info.title || "" });
            await saveSettings({ mutedChannels: list });
            hideCard();
          },
        }, "🚫 " + tr("muteChannel"))));
    drawVideoList(info);
    const newList = el.querySelector(".yta-hc-list");
    if (newList) newList.scrollTop = keepScroll;
    if (!oldList) placeCard(anchor);
  }

  function channelRefFromLink(a) {
    const href = a.getAttribute("href") || "";
    const m = href.match(CHANNEL_HREF);
    if (!m) return null;
    return m[1] ? { id: m[1] } : { handle: decodeURIComponent(m[2]) };
  }

  function onHoverIn(e) {
    if (!S.settings.hoverCard || !extAlive()) return;
    const a = e.target.closest && e.target.closest("a[href]");
    if (!a || a.closest(".yta-hovercard, ytd-guide-renderer, ytd-mini-guide-renderer, #masthead-container, .yta-section")) return;
    const ref = channelRefFromLink(a);
    if (!ref) return;
    // Pas de fiche pour la chaîne de la page de chaîne affichée
    const here = location.pathname.match(CHANNEL_HREF);
    if (here && /^\/(@|channel\/)/.test(location.pathname) && ((ref.id && ref.id === here[1]) || (ref.handle && here[2] && norm(ref.handle) === norm(decodeURIComponent(here[2]))))) return;
    clearTimeout(hover.hideT);
    if (hover.anchor === a) return; // déjà suivi
    hover.anchor = a;
    clearTimeout(hover.showT);
    hover.showT = setTimeout(() => showCard(a, ref), 550);
    a.addEventListener("mouseleave", () => {
      if (hover.anchor === a) hover.anchor = null;
      clearTimeout(hover.showT);
      if (hover.el) scheduleHide();
    }, { once: true });
  }

  // ---------- Rendu global ----------
  function renderAll() {
    injectSection();
    document.querySelectorAll(".yta-section").forEach(renderSection);
    injectMini();
    updateOwnerButtons();
    subsFilter();
  }

  // ---------- Démarrage ----------
  async function start() {
    await reload();
    renderAll();
    updateCurrent();
    trackWatched();

    // Thème de YouTube (clair/sombre) mémorisé pour la page de gestion
    const saveTheme = async () => {
      const t = document.documentElement.hasAttribute("dark") ? "dark" : "light";
      if (S.settings.ytTheme !== t) await saveSettings({ ytTheme: t });
    };
    saveTheme();
    new MutationObserver(saveTheme).observe(document.documentElement, { attributes: true, attributeFilter: ["dark"] });

    // Textes pour le cas où l'extension est mise à jour pendant que la page est ouverte (pris maintenant, tant que c'est possible)
    const staleMsg = tr("extUpdated");
    const staleBtn = tr("reloadPage");
    let staleShown = false;
    const tick = setInterval(() => {
      if (!extAlive()) {
        if (staleShown) return;
        staleShown = true;
        clearInterval(tick);
        // on retire les éléments de l'ancienne version, qui ne marchent plus
        document.querySelectorAll(".yta-section, .yta-mini, .yta-owner-btn, .yta-subsbar, .yta-panel, .yta-popover, .yta-hovercard").forEach((el) => el.remove());
        document.querySelectorAll(".yta-hidden").forEach((el) => el.classList.remove("yta-hidden"));
        document.documentElement.classList.remove("yta-panel-open");
        document.body.append(h("div", { class: "yta-stale" },
          h("span", null, staleMsg),
          h("button", { onclick: () => location.reload() }, staleBtn),
          h("button", { class: "yta-stale-x", onclick: (e) => e.currentTarget.parentNode.remove() }, "✕")));
        return;
      }
      injectSection();
      injectMini();
      updateOwnerButtons();
      updateCurrent();
      trackWatched();
      subsFilter();
    }, 800);

    setTimeout(() => backgroundRefresh(), 4000);
    setInterval(() => backgroundRefresh(), 15 * 60 * 1000);

    document.addEventListener("yt-navigate-start", () => {
      hideCard();
      closePanel();
      closePopover();
    });
    document.addEventListener("yt-navigate-finish", () => {
      setTimeout(updateCurrent, 300);
      trackWatched();
    });
    document.addEventListener("click", onSubscribeClick, true);
    document.addEventListener("mouseover", onHoverIn, true);
    window.addEventListener("scroll", () => hover.el && !pointerInside(hover.el) && hideCard(), { passive: true });
    document.addEventListener("click", (e) => {
      if (popover && !popover.contains(e.target) && !e.target.closest(".yta-file, .yta-owner-btn, .yta-mini")) closePopover();
    });
    window.addEventListener("keydown", onKey, true);
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      if (hover.el) hideCard();
      else if (popover) closePopover();
      else if (panel.el) closePanel();
    });
    window.addEventListener("resize", layoutPanel);
    new MutationObserver(layoutPanel).observe(document.querySelector("ytd-app") || document.documentElement, {
      attributes: true,
      attributeFilter: ["guide-persistent-and-visible", "mini-guide-visible"],
    });

    // Changements faits ailleurs (page de gestion, autre onglet, mise à jour des flux)
    let timer = null;
    let needsPanel = false;
    api.storage.onChanged.addListener((changes, area) => {
      if (area !== "local") return;
      const keys = Object.keys(changes);
      const relevant = keys.some((k) => ["data", "settings", "watched", "seen", "inprogress"].includes(k) || k.startsWith("feed:"));
      if (!relevant) return;
      if (keys.some((k) => ["data", "settings", "watched", "inprogress"].includes(k))) needsPanel = true;
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const seenGroup = panel.groupId;
        await reload();
        if (seenGroup) S.seen[seenGroup] = Date.now(); // le groupe ouvert reste « vu »
        if (S.current && S.data.channels[S.current.id]) S.current = S.data.channels[S.current.id];
        renderAll();
        if (panel.el && needsPanel) renderPanel();
        if (popover && popover._render) popover._render();
        needsPanel = false;
      }, 250);
    });
  }

  start();
})();
