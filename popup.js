"use strict";

localizePage();
applyTheme();

(async () => {
  const data = await loadData();
  const subs = Object.values(data.channels).filter((c) => c.subscribed).length;
  document.getElementById("info").textContent = data.lastSync
    ? tr("popupStats", subs, data.groups.length, timeAgo(data.lastSync))
    : tr("notSyncedYet");
})();

function openManager(query = "") {
  api.tabs.create({ url: api.runtime.getURL("manager.html") + query });
  window.close();
}

document.getElementById("open").addEventListener("click", () => openManager());
document.getElementById("sync").addEventListener("click", () => openManager("?sync=1"));

(async () => {
  const box = document.getElementById("sidebar");
  box.checked = (await loadSettings()).sidebar;
  box.addEventListener("change", () => saveSettings({ sidebar: box.checked }));
})();

(async () => {
  const box = document.getElementById("focus");
  box.checked = (await loadSettings()).focus;
  box.addEventListener("change", () => saveSettings({ focus: box.checked }));
})();
