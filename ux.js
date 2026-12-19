// Confort sur YouTube :
// - dernière fois qu'on a regardé chaque chaîne ;
// - vidéos commencées et pas finies (« En cours ») ;
// - vitesse de lecture mémorisée par chaîne ;
// - mode concentration (accueil, suggestions, fins de vidéo, Shorts, commentaires) ;
// - chaînes et mots-clés masqués partout.
// Utilise common.js ; la chaîne de la page vient de sidebar.js (globalThis.__ytAbosState).
(() => {
  "use strict";
  if (window.__ytAbosUx) return;
  window.__ytAbosUx = true;

  let settings = { ...DEFAULT_SETTINGS };
  let data = emptyData();
  let speeds = {};
  let lastInput = 0;

  const currentChannel = () => {
    const st = globalThis.__ytAbosState;
    if (!st || !st.current || location.pathname !== "/watch") return null;
    const flexy = document.querySelector("ytd-watch-flexy");
    const vid = new URLSearchParams(location.search).get("v");
    if (flexy && flexy.hasAttribute("video-id") && flexy.getAttribute("video-id") !== vid) return null;
    return st.current;
  };
  const videoId = () => (location.pathname === "/watch" ? new URLSearchParams(location.search).get("v") : null);
  const player = () => document.querySelector("#movie_player video, video.html5-main-video");

  async function reload() {
    [settings, data] = await Promise.all([loadSettings(), loadData()]);
    const r = await api.storage.local.get("speeds");
    speeds = r.speeds && typeof r.speeds === "object" ? r.speeds : {};
    applyFocusClasses();
  }

  // ---------- Petit message en bas de l'écran ----------
  let toastEl = null;
  let toastT = null;
  function toast(msg) {
    if (!toastEl) {
      toastEl = h("div", { class: "yta-toast" });
      document.body.append(toastEl);
    }
    toastEl.textContent = msg;
    toastEl.classList.add("yta-show");
    clearTimeout(toastT);
    toastT = setTimeout(() => toastEl.classList.remove("yta-show"), 2500);
  }

  // ---------- Mode concentration ----------
  function applyFocusClasses() {
    const on = !!settings.focus;
    const cl = document.documentElement.classList;
    cl.toggle("yta-f-related", on && settings.focusRelated);
    cl.toggle("yta-f-end", on && settings.focusEndscreen);
    cl.toggle("yta-f-shorts", on && settings.focusShorts);
    cl.toggle("yta-f-comments", on && settings.focusComments);
    cl.toggle("yta-f-home", on && settings.focusHome);
  }

  function redirects() {
    const p = location.pathname;
    if (settings.focus && settings.focusHome && p === "/") {
      location.replace("/feed/subscriptions");
      return true;
    }
    const m = p.match(/^\/shorts\/([\w-]{11})/);
    if (m && (settings.shortsAsVideo || (settings.focus && settings.focusShorts))) {
      location.replace(`/watch?v=${m[1]}`);
      return true;
    }
    return false;
  }

  // ---------- Masquer chaînes et mots-clés partout ----------
  const ITEM_SEL = [
    "ytd-rich-item-renderer",
    "ytd-video-renderer",
    "ytd-compact-video-renderer",
    "ytd-grid-video-renderer",
    "ytd-reel-item-renderer",
    "ytd-channel-renderer",
    "yt-lockup-view-model",
  ].join(",");

  function hideMuted() {
    const chans = settings.mutedChannels || [];
    const kws = settings.mutedKeywords || [];
    const onChannelPage = /^\/(@|channel\/|c\/|user\/)/.test(location.pathname);
    const active = (chans.length || kws.length) && !onChannelPage;
    if (!active) {
      document.querySelectorAll(".yta-muted-item").forEach((el) => el.classList.remove("yta-muted-item"));
      return;
    }
    const ids = new Set(chans.map((c) => c.id).filter(Boolean));
    const handles = new Set(chans.map((c) => norm(c.handle)).filter(Boolean));
    const titles = new Set(chans.map((c) => norm(c.title)).filter(Boolean));
    document.querySelectorAll(ITEM_SEL).forEach((item) => {
      if (item.closest(".yta-panel, .yta-hovercard")) return;
      const outer = (item.tagName === "YT-LOCKUP-VIEW-MODEL" && item.closest("ytd-rich-item-renderer")) || item;
      let hide = false;
      const a = item.querySelector('a[href^="/@"], a[href^="/channel/"]');
      if (a) {
        const href = decodeURIComponent(a.getAttribute("href"));
        const m = href.match(/^\/channel\/(UC[\w-]{22})/);
        if (m) hide = ids.has(m[1]);
        else hide = handles.has(norm(href.slice(1).split(/[/?]/)[0]));
      }
      if (!hide && titles.size) {
        const name = item.querySelector("ytd-channel-name #text, #channel-name #text, ytd-channel-name a");
        if (name && titles.has(norm(name.textContent))) hide = true;
      }
      if (!hide && kws.length) {
        const t = item.querySelector("#video-title, a#video-title-link, h3 a, h3, [title]");
        const title = t ? t.getAttribute("title") || t.textContent : "";
        hide = isMutedText(title, settings);
      }
      outer.classList.toggle("yta-muted-item", hide);
    });
  }

  // ---------- Suivi de lecture ----------
  const watchState = { vid: null, counted: false, lastSave: 0, lastT: -1, speedApplied: null };

  async function markChannelWatched(cid) {
    const w = await loadChWatch();
    const e = w[cid] || { n: 0 };
    w[cid] = { last: Date.now(), n: (e.n || 0) + 1 };
    await api.storage.local.set({ chWatch: w });
  }

  async function saveProgress(video, force = false) {
    if (!settings.trackProgress) return;
    const vid = watchState.vid;
    const d = video.duration;
    const t = video.currentTime;
    if (!vid || !isFinite(d) || d < 120) return;
    if (!force && Math.abs(t - watchState.lastT) < 8) return;
    watchState.lastT = t;
    const list = await loadProgress();
    const finished = t / d >= 0.95 || d - t <= 45;
    if (finished || t < 30) {
      if (list[vid]) {
        delete list[vid];
        await api.storage.local.set({ inprogress: list });
      }
      return;
    }
    const ch = currentChannel();
    const titleEl = document.querySelector("ytd-watch-metadata h1, h1.ytd-watch-metadata");
    list[vid] = {
      vid,
      title: (titleEl && titleEl.textContent.trim()) || document.title.replace(/ - YouTube$/, ""),
      channelId: ch ? ch.id : "",
      channelTitle: ch ? ch.title : "",
      t: Math.floor(t),
      d: Math.floor(d),
      at: Date.now(),
    };
    // au plus 150 vidéos, les plus récentes
    const entries = Object.values(list).sort((a, b) => b.at - a.at).slice(0, 150);
    await api.storage.local.set({ inprogress: Object.fromEntries(entries.map((e) => [e.vid, e])) });
  }

  function speedKey(ch) {
    return ch ? ch.id || "h:" + norm(ch.handle) : null;
  }

  function attachVideo(video) {
    if (video.__ytaBound) return;
    video.__ytaBound = true;
    video.addEventListener("pause", () => saveProgress(video, true));
    video.addEventListener("ratechange", () => {
      // seulement si c'est vous qui avez changé la vitesse (clic ou touche juste avant)
      if (!settings.speedPerChannel || Date.now() - lastInput > 1500) return;
      const ch = currentChannel();
      const key = speedKey(ch);
      if (!key) return;
      const r = Math.round(video.playbackRate * 100) / 100;
      if (r === 1) delete speeds[key];
      else speeds[key] = r;
      watchState.speedApplied = watchState.vid;
      api.storage.local.set({ speeds });
      toast(r === 1 ? tr("speedReset", ch.title || ch.handle) : tr("speedSaved", "×" + r, ch.title || ch.handle));
    });
  }

  function tick() {
    if (!extAlive()) {
      // extension mise à jour : on arrête et on rend la page normale
      document.querySelectorAll(".yta-muted-item").forEach((el) => el.classList.remove("yta-muted-item"));
      ["yta-f-related", "yta-f-end", "yta-f-shorts", "yta-f-comments", "yta-f-home"].forEach((c) => document.documentElement.classList.remove(c));
      return;
    }
    if (redirects()) return;
    hideMuted();
    const vid = videoId();
    const video = vid ? player() : null;
    if (!vid || !video) {
      watchState.vid = null;
      return;
    }
    attachVideo(video);
    if (vid !== watchState.vid) {
      watchState.vid = vid;
      watchState.counted = false;
      watchState.lastT = -1;
      watchState.speedApplied = null;
    }
    const ch = currentChannel();
    // vitesse mémorisée pour cette chaîne
    if (settings.speedPerChannel && ch && watchState.speedApplied !== vid) {
      watchState.speedApplied = vid;
      const r = speeds[speedKey(ch)];
      if (r && Math.abs(video.playbackRate - r) > 0.01) {
        video.playbackRate = r;
        toast(tr("speedApplied", "×" + r, ch.title || ch.handle));
      }
    }
    // chaîne « regardée » après 30 secondes de lecture
    if (!watchState.counted && ch && ch.id && video.currentTime > 30) {
      watchState.counted = true;
      markChannelWatched(ch.id);
    }
    if (!video.paused) saveProgress(video);
  }

  async function start() {
    await reload();
    const { trackingSince } = await api.storage.local.get("trackingSince");
    if (!trackingSince) api.storage.local.set({ trackingSince: Date.now() });
    if (redirects()) return;
    const note = () => (lastInput = Date.now());
    window.addEventListener("keydown", note, true);
    window.addEventListener("pointerdown", note, true);
    setInterval(tick, 1000);
    document.addEventListener("yt-navigate-finish", () => setTimeout(tick, 200));
    window.addEventListener("beforeunload", () => {
      const v = player();
      if (v && watchState.vid) saveProgress(v, true);
    });
    api.storage.onChanged.addListener((changes, area) => {
      if (area !== "local") return;
      if (changes.settings || changes.data || changes.speeds) reload().then(hideMuted);
    });
  }

  start();
})();
