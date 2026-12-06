(() => {
  const invoke = window.__TAURI__?.core?.invoke;
  const listen = window.__TAURI__?.event?.listen;

  const projectListEl = document.getElementById("projectList");
  const loadingEl = document.getElementById("loadingSkeleton");
  const emptyEl = document.getElementById("emptyState");
  const errorBannerEl = document.getElementById("errorBanner");
  const errorTextEl = document.getElementById("errorText");
  const studioBannerEl = document.getElementById("studioBanner");
  const studioTextEl = document.getElementById("studioText");
  const cliStatusEl = document.getElementById("cliStatus");

  const refreshBtn = document.getElementById("refreshBtn");
  const quitBtn = document.getElementById("quitBtn");
  const addFolderBtn = document.getElementById("addFolderBtn");
  const emptyAddBtn = document.getElementById("emptyAddBtn");
  const toggleManualBtn = document.getElementById("toggleManualBtn");
  const manualForm = document.getElementById("manualForm");
  const manualPathInput = document.getElementById("manualPathInput");
  const retryBtn = document.getElementById("retryBtn");
  const stopStudioBtn = document.getElementById("stopStudioBtn");

  let activeStudioPath = null;
  let activeStudioUrl = null;
  let busy = false;

  function setError(message) {
    if (!message) {
      errorBannerEl.hidden = true;
      errorTextEl.textContent = "";
      return;
    }
    errorTextEl.textContent = String(message);
    errorBannerEl.hidden = false;
  }

  function setStudioStatus(studio) {
    if (!studio || !studio.url) {
      activeStudioPath = null;
      activeStudioUrl = null;
      studioBannerEl.hidden = true;
      studioTextEl.textContent = "";
      return;
    }
    activeStudioPath = studio.projectPath;
    activeStudioUrl = studio.url;
    studioTextEl.textContent = `Studio: ${studio.url}`;
    studioBannerEl.hidden = false;
  }

  function setBusy(nextBusy) {
    busy = nextBusy;
    refreshBtn.disabled = busy;
    addFolderBtn.disabled = busy;
    emptyAddBtn.disabled = busy;
  }

  function renderProjects(projects) {
    projectListEl.replaceChildren();
    if (!projects || projects.length === 0) {
      emptyEl.hidden = false;
      return;
    }
    emptyEl.hidden = true;

    for (const p of projects) {
      const li = document.createElement("li");
      li.className = "project-card";

      const info = document.createElement("div");
      info.className = "project-info";

      const top = document.createElement("div");
      top.className = "project-top";

      const name = document.createElement("span");
      name.className = "project-name";
      name.textContent = p.name;

      const statusBadge = document.createElement("span");
      statusBadge.className = `badge ${p.status === "ready" ? "badge-ready" : "badge-missing"}`;
      statusBadge.textContent = p.status;

      top.append(name, statusBadge);

      const pathEl = document.createElement("p");
      pathEl.className = "project-path";
      pathEl.title = p.path;
      pathEl.textContent = p.path;

      const metaEl = document.createElement("p");
      metaEl.className = "project-meta";
      const noun = p.memoryCount === 1 ? "memory" : "memories";
      metaEl.textContent = `${p.memoryCount} ${noun} · ${p.scope}`;

      info.append(top, pathEl, metaEl);

      const openBtn = document.createElement("button");
      openBtn.type = "button";
      openBtn.className = "btn btn-ghost btn-sm";
      const isRunningHere = activeStudioPath === p.path && Boolean(activeStudioUrl);
      openBtn.textContent = isRunningHere ? "Focus Studio" : "Open Studio";
      openBtn.disabled = busy;
      openBtn.addEventListener("click", () => handleOpenStudio(p));

      li.append(info, openBtn);
      projectListEl.append(li);
    }
  }

  async function refreshState() {
    if (!invoke) {
      setError("Tauri IPC bridge is unavailable.");
      return;
    }
    setBusy(true);
    setError(null);
    loadingEl.hidden = false;
    emptyEl.hidden = true;
    try {
      const state = await invoke("get_widget_state");
      setStudioStatus(state.activeStudio);
      cliStatusEl.textContent = state.cliPath ? `CLI: ${state.cliPath}` : "CLI: not found";
      if (state.cliError) {
        setError(state.cliError);
      }
      renderProjects(state.projects || []);
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      loadingEl.hidden = true;
      setBusy(false);
    }
  }

  async function handleAddFolder() {
    if (!invoke || busy) return;
    setBusy(true);
    setError(null);
    try {
      const added = await invoke("pick_and_add_folder");
      if (added) {
        await refreshState();
      }
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleManualAdd(event) {
    event.preventDefault();
    if (!invoke || busy) return;
    const path = manualPathInput.value.trim();
    if (!path) return;
    setBusy(true);
    setError(null);
    try {
      await invoke("add_project_folder", { path });
      manualPathInput.value = "";
      manualForm.hidden = true;
      toggleManualBtn.setAttribute("aria-expanded", "false");
      await refreshState();
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleOpenStudio(project) {
    if (!invoke || busy) return;
    setBusy(true);
    setError(null);
    try {
      const studio = await invoke("open_studio", {
        path: project.path,
        memoryDir: project.memoryDir,
        scope: project.scope,
      });
      setStudioStatus(studio);
      await refreshState();
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleStopStudio() {
    if (!invoke || busy) return;
    setBusy(true);
    try {
      await invoke("stop_studio");
      setStudioStatus(null);
      await refreshState();
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleQuit() {
    if (!invoke) return;
    try {
      await invoke("quit_app");
    } catch (err) {
      setError(err?.message || String(err));
    }
  }

  refreshBtn.addEventListener("click", refreshState);
  retryBtn.addEventListener("click", refreshState);
  addFolderBtn.addEventListener("click", handleAddFolder);
  emptyAddBtn.addEventListener("click", handleAddFolder);
  quitBtn.addEventListener("click", handleQuit);
  stopStudioBtn.addEventListener("click", handleStopStudio);
  manualForm.addEventListener("submit", handleManualAdd);

  toggleManualBtn.addEventListener("click", () => {
    const nextHidden = !manualForm.hidden;
    manualForm.hidden = nextHidden;
    toggleManualBtn.setAttribute("aria-expanded", String(!nextHidden));
    if (!nextHidden) {
      manualPathInput.focus();
    }
  });

  if (listen) {
    listen("projects-refresh", () => {
      refreshState();
    });
  }

  refreshState();
})();
