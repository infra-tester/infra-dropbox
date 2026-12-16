(() => {
  const SVG_NS = "http://www.w3.org/2000/svg";
  const FILE_ICON_PATHS = [
    "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z",
    "M14 2v6h6",
  ];

  let lastStats = null;
  let oldFilesDays = 30;
  let storageBaseline = { file: "", storage: "" };
  let extensionsBaseline = "";
  let settingsStatusTimer = null;

  function setStatus(id, text, tone = "") {
    IDB.setStatus(document.getElementById(id), text, tone);
  }

  function setSettingsStatus(text, tone = "", autoHide = false) {
    clearTimeout(settingsStatusTimer);
    document.querySelectorAll(".settings-status").forEach((element) => {
      IDB.setStatus(element, text, tone);
    });

    if (autoHide && text) {
      settingsStatusTimer = setTimeout(() => {
        document.querySelectorAll(".settings-status").forEach((element) => {
          IDB.setStatus(element, "");
        });
      }, 3500);
    }
  }

  function createIcon(paths, className) {
    const svg = document.createElementNS(SVG_NS, "svg");

    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");

    if (className) {
      svg.setAttribute("class", className);
    }

    paths.forEach((d) => {
      const path = document.createElementNS(SVG_NS, "path");

      path.setAttribute("d", d);
      svg.appendChild(path);
    });

    return svg;
  }

  async function reportError(response, fallback) {
    return IDB.readError(response, fallback);
  }

  const signedOut = document.getElementById("admin-signed-out");
  const signedIn = document.getElementById("admin-signed-in");

  function showSignedIn(unlocked) {
    if (!signedOut || !signedIn) {
      return;
    }

    signedOut.hidden = unlocked;
    signedIn.hidden = !unlocked;
  }

  function isVisible() {
    return signedIn && !signedIn.hidden;
  }

  /* Tabs */
  const tabButtons = Array.from(document.querySelectorAll("[data-admin-tab]"));
  const tabPanels = Array.from(document.querySelectorAll("[data-admin-panel]"));

  function switchTab(name, moveFocus = false) {
    tabButtons.forEach((button) => {
      const active = button.dataset.adminTab === name;

      button.classList.toggle("is-active", active);
      button.setAttribute("aria-selected", active ? "true" : "false");
      button.tabIndex = active ? 0 : -1;

      if (active && moveFocus) {
        button.focus();
      }
    });

    tabPanels.forEach((panel) => {
      panel.hidden = panel.dataset.adminPanel !== name;
    });
  }

  tabButtons.forEach((button, index) => {
    button.addEventListener("click", () => switchTab(button.dataset.adminTab));

    button.addEventListener("keydown", (event) => {
      const keys = ["ArrowLeft", "ArrowRight", "Home", "End"];

      if (!keys.includes(event.key)) {
        return;
      }

      event.preventDefault();
      let next = index;

      if (event.key === "ArrowLeft") {
        next = (index - 1 + tabButtons.length) % tabButtons.length;
      } else if (event.key === "ArrowRight") {
        next = (index + 1) % tabButtons.length;
      } else if (event.key === "Home") {
        next = 0;
      } else if (event.key === "End") {
        next = tabButtons.length - 1;
      }

      switchTab(tabButtons[next].dataset.adminTab, true);
    });
  });

  /* Sign in */
  const signinForm = document.getElementById("admin-signin-form");
  const passwordInput = document.getElementById("admin-signin-password");
  const passwordToggle = document.getElementById("admin-password-toggle");
  const signinError = document.getElementById("admin-signin-error");

  function setSigninError(text) {
    if (signinError) {
      signinError.textContent = text;
      signinError.hidden = !text;
    }

    if (passwordInput) {
      passwordInput.classList.toggle("is-invalid", Boolean(text));
      passwordInput.setAttribute("aria-invalid", text ? "true" : "false");
    }
  }

  if (passwordToggle && passwordInput) {
    passwordToggle.addEventListener("click", () => {
      const showing = passwordInput.type === "text";

      passwordInput.type = showing ? "password" : "text";
      passwordToggle.textContent = showing ? "Show" : "Hide";
      passwordToggle.setAttribute("aria-pressed", showing ? "false" : "true");
      passwordToggle.setAttribute(
        "aria-label",
        showing ? "Show password" : "Hide password"
      );
      passwordInput.focus();
    });
  }

  if (passwordInput) {
    passwordInput.addEventListener("input", () => {
      if (passwordInput.classList.contains("is-invalid")) {
        setSigninError("");
      }
    });
  }

  if (signinForm) {
    const signinButton = document.getElementById("admin-signin-btn");

    signinForm.addEventListener("submit", async (event) => {
      event.preventDefault();

      if (!passwordInput || passwordInput.value.length === 0) {
        setSigninError("Enter the admin password.");
        passwordInput?.focus();
        return;
      }

      signinButton.disabled = true;
      setSigninError("");

      try {
        const response = await fetch("/api/admin/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ password: passwordInput.value }),
        });

        if (!response.ok) {
          setSigninError(
            await reportError(response, "Could not sign in.")
          );
          passwordInput.focus();
          passwordInput.select();
          return;
        }

        passwordInput.value = "";
        showSignedIn(true);
        switchTab("overview");
        await IDB.admin.sync();
        loadStats();
        loadSettings();
        IDB.refreshAll();
      } catch (error) {
        console.error("Sign-in failed:", error);
        setSigninError("Could not reach the server. Try again.");
      } finally {
        signinButton.disabled = false;
      }
    });
  }

  if (passwordInput && signedOut && !signedOut.hidden) {
    passwordInput.focus();
  }

  /* Sign out */
  const lockButton = document.getElementById("admin-lock-btn");

  if (lockButton) {
    lockButton.addEventListener("click", async () => {
      try {
        const response = await fetch("/api/admin/logout", { method: "POST" });

        if (!response.ok) {
          throw new Error(
            await reportError(response, "Could not sign out.")
          );
        }

        setStatus("danger-status", "");
        showSignedIn(false);
        await IDB.admin.sync();
        IDB.refreshAll();
        passwordInput?.focus();
      } catch (error) {
        console.error("Sign-out failed:", error);
        setStatus(
          "danger-status",
          "Could not sign out. Please try again.",
          "error"
        );
      }
    });
  }

  /* Overview */
  function setText(id, text) {
    const element = document.getElementById(id);

    if (element) {
      element.textContent = text;
    }
  }

  function setStatsLoading(loading) {
    document.querySelectorAll(".admin-stat").forEach((card) => {
      card.classList.toggle("is-loading", loading);
    });
  }

  function extensionLabel(filename) {
    const match = /\.([^.]+)$/.exec(filename || "");

    return match ? match[1].slice(0, 4).toUpperCase() : "FILE";
  }

  function emptyListMessage(text, isError = false) {
    const item = document.createElement("li");
    const label = document.createElement("span");

    item.className = isError ? "admin-empty is-error" : "admin-empty";
    item.appendChild(createIcon(FILE_ICON_PATHS, "admin-empty-icon"));
    label.textContent = text;
    item.appendChild(label);

    return item;
  }

  function renderLargestFiles(files) {
    const list = document.getElementById("admin-largest-files");

    if (!list) {
      return;
    }

    list.replaceChildren();
    list.setAttribute("aria-busy", "false");

    if (!files || files.length === 0) {
      list.appendChild(emptyListMessage("No files yet. Upload one to see it here."));
      return;
    }

    files.forEach((file, index) => {
      const item = document.createElement("li");
      const rank = document.createElement("span");
      const ext = document.createElement("span");
      const name = document.createElement("span");
      const size = document.createElement("span");

      item.className = "admin-file-item";
      rank.className = "admin-file-rank";
      rank.textContent = String(index + 1);
      ext.className = "admin-file-ext";
      ext.textContent = extensionLabel(file.filename);
      name.className = "admin-file-name";
      name.textContent = file.filename;
      name.title = file.filename;
      size.className = "admin-file-size";
      size.textContent = IDB.formatBytes(file.size);

      item.append(rank, ext, name, size);
      list.appendChild(item);
    });
  }

  function updateDangerCounts(stats) {
    const days = stats.old_files_days || oldFilesDays;
    const messages = stats.messages || 0;
    const files = stats.files || 0;
    const oldCount = stats.old_files_count || 0;
    const usedBytes = stats.used_bytes || 0;
    const oldBytes = stats.old_files_bytes || 0;
    const segment = (prefix, impact, note, count, buttonId) => {
      setText(`${prefix}-impact`, impact);
      setText(`${prefix}-count`, count > 0 ? String(count) : "");

      const noteElement = document.getElementById(`${prefix}-note`);

      if (noteElement) {
        noteElement.textContent = note;
        noteElement.hidden = !note;
      }

      const button = document.getElementById(buttonId);

      if (button) {
        button.disabled = count <= 0;
      }
    };

    oldFilesDays = days;
    setText("admin-clear-old-days", String(days));

    segment(
      "admin-clear-messages",
      `Removes ${messages} ${messages === 1 ? "message" : "messages"} for everyone.`,
      messages > 0 ? "" : "No messages to delete.",
      messages,
      "admin-clear-messages"
    );
    segment(
      "admin-clear-files",
      `Removes ${files} ${files === 1 ? "file" : "files"} (${IDB.formatBytes(
        usedBytes
      )}) for everyone.`,
      files > 0 ? "" : "No files to delete.",
      files,
      "admin-clear-files"
    );
    segment(
      "admin-clear-old-files",
      `Removes ${oldCount} ${oldCount === 1 ? "file" : "files"} (${IDB.formatBytes(
        oldBytes
      )}) older than ${days} days for everyone.`,
      oldCount > 0 ? "" : `No files older than ${days} days.`,
      oldCount,
      "admin-clear-old-files"
    );
  }

  async function loadStats() {
    if (!isVisible() || !document.getElementById("admin-stats")) {
      return;
    }

    try {
      const response = await fetch("/api/admin/stats");

      if (!response.ok) {
        throw new Error(await reportError(response, "Could not load stats."));
      }

      const data = await response.json();

      lastStats = data;
      setStatsLoading(false);
      setText("stat-messages", String(data.messages));
      setText("stat-messages-today", `${data.messages_today ?? 0} today`);
      setText("stat-files", String(data.files));
      setText("stat-files-today", `${data.files_today ?? 0} today`);
      setText(
        "stat-storage",
        `${IDB.formatBytes(data.used_bytes)} / ${IDB.formatBytes(data.max_bytes)}`
      );

      const percent =
        data.max_bytes > 0
          ? Math.min(100, (data.used_bytes / data.max_bytes) * 100)
          : 0;
      const percentBadge = document.getElementById("stat-storage-percent");
      const progress = document.getElementById("admin-storage-progress");
      const isDanger = percent >= 95;
      const isWarn = percent >= 80 && !isDanger;

      setText("stat-storage-percent", `${percent.toFixed(1)}% used`);

      [percentBadge, progress].forEach((element) => {
        if (element) {
          element.classList.toggle("is-warn", isWarn);
          element.classList.toggle("is-danger", isDanger);
        }
      });

      if (progress) {
        progress.max = 100;
        progress.value = percent;
      }

      renderLargestFiles(data.largest_files);
      updateDangerCounts(data);
      setText(
        "admin-stats-updated",
        `Updated ${new Date().toLocaleTimeString()}`
      );
    } catch (error) {
      console.error("Stats load failed:", error);

      if (!isVisible()) {
        return;
      }

      setStatsLoading(false);
      setText("stat-messages", "unavailable");
      setText("stat-files", "unavailable");
      setText("stat-storage", "unavailable");
      setText("stat-messages-today", "");
      setText("stat-files-today", "");
      setText("stat-storage-percent", "");
      setText("admin-stats-updated", "Could not update");

      const list = document.getElementById("admin-largest-files");

      if (list) {
        list.replaceChildren(emptyListMessage("Could not load files.", true));
        list.setAttribute("aria-busy", "false");
      }
    }
  }

  const refreshStatsButton = document.getElementById("admin-stats-refresh");

  if (refreshStatsButton) {
    refreshStatsButton.addEventListener("click", loadStats);
  }

  /* Settings */
  const fileInput = document.getElementById("setting-max-file");
  const storageInput = document.getElementById("setting-max-storage");
  const extensionsInput = document.getElementById("setting-extensions");
  const storageForm = document.getElementById("admin-settings-form");
  const filetypesForm = document.getElementById("admin-filetypes-form");

  function updateExtensionCount() {
    const countElement = document.getElementById("admin-extensions-count");

    if (!countElement || !extensionsInput) {
      return;
    }

    const count = extensionsInput.value
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean).length;

    countElement.textContent = `${count} ${count === 1 ? "type" : "types"}`;
  }

  function isStorageDirty() {
    if (!fileInput || !storageInput) {
      return false;
    }

    return (
      fileInput.value !== storageBaseline.file ||
      storageInput.value !== storageBaseline.storage
    );
  }

  function isFiletypesDirty() {
    return Boolean(extensionsInput && extensionsInput.value !== extensionsBaseline);
  }

  function setFormDirtyState() {
    const dirtyStates = [
      [storageForm, isStorageDirty(), "admin-tab-storage-unsaved"],
      [filetypesForm, isFiletypesDirty(), "admin-tab-filetypes-unsaved"],
    ];

    dirtyStates.forEach(([form, dirty, badgeId]) => {
      if (!form) {
        return;
      }

      const button = form.querySelector("button[type='submit']");

      if (button) {
        button.disabled = !dirty;
      }

      const badge = document.getElementById(badgeId);

      if (badge) {
        badge.hidden = !dirty;
      }
    });
  }

  if (fileInput) {
    fileInput.addEventListener("input", setFormDirtyState);
  }

  if (storageInput) {
    storageInput.addEventListener("input", setFormDirtyState);
  }

  if (extensionsInput) {
    extensionsInput.addEventListener("input", () => {
      updateExtensionCount();
      setFormDirtyState();
    });
  }

  async function loadSettings() {
    if (!isVisible() || !fileInput || !storageInput || !extensionsInput) {
      return;
    }

    try {
      const response = await fetch("/api/admin/settings");

      if (!response.ok) {
        throw new Error(await reportError(response, "Could not load settings."));
      }

      const data = await response.json();

      fileInput.value = data.max_file_bytes / (1024 * 1024);
      storageInput.value = data.max_storage_bytes / (1024 ** 3);
      extensionsInput.value = data.allowed_extensions.join(", ");
      storageBaseline = { file: fileInput.value, storage: storageInput.value };
      extensionsBaseline = extensionsInput.value;
      updateExtensionCount();
      setFormDirtyState();
    } catch (error) {
      console.error("Settings load failed:", error);
      setSettingsStatus(error.message, "error");
    }
  }

  document.querySelectorAll(".admin-settings-form").forEach((form) => {
    form.addEventListener("submit", async (event) => {
      event.preventDefault();

      const submitButton = form.querySelector("button[type='submit']");
      const maxFileMb = Number(fileInput?.value);
      const maxStorageGb = Number(storageInput?.value);
      const allowedExtensions = (extensionsInput?.value || "")
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);

      if (!(maxFileMb > 0) || !(maxStorageGb > 0)) {
        setSettingsStatus("Enter positive numbers for both limits.", "error");
        return;
      }

      if (allowedExtensions.length === 0) {
        setSettingsStatus("Add at least one file extension.", "error");
        return;
      }

      if (submitButton) {
        submitButton.disabled = true;
      }
      setSettingsStatus("Saving...");

      try {
        const response = await fetch("/api/admin/settings", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            max_file_bytes: Math.round(maxFileMb * 1024 * 1024),
            max_storage_bytes: Math.round(maxStorageGb * 1024 ** 3),
            allowed_extensions: allowedExtensions,
          }),
        });

        if (!response.ok) {
          setSettingsStatus(
            await reportError(response, "Could not save settings."),
            "error"
          );
          setFormDirtyState();
          return;
        }

        storageBaseline = { file: fileInput.value, storage: storageInput.value };
        extensionsBaseline = extensionsInput.value;
        setFormDirtyState();
        setSettingsStatus("Settings saved.", "ok", true);
        loadStats();
      } catch (error) {
        console.error("Settings save failed:", error);
        setSettingsStatus("Could not reach the server.", "error");
        setFormDirtyState();
      }
    });
  });

  /* File type quick-add presets */
  const EXTENSION_PRESETS = {
    image: [
      ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".tif", ".tiff",
      ".heic", ".heif", ".avif",
    ],
    document: [
      ".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".odt",
      ".ods", ".odp", ".rtf", ".txt", ".md", ".csv",
    ],
    media: [
      ".mp3", ".wav", ".ogg", ".m4a", ".aac", ".flac", ".mp4", ".mov",
      ".mkv", ".webm", ".avi", ".3gp",
    ],
    archive: [".zip", ".7z", ".rar", ".tar", ".gz"],
  };

  document.querySelectorAll("[data-extension-preset]").forEach((button) => {
    button.addEventListener("click", () => {
      if (!extensionsInput) {
        return;
      }

      const additions = EXTENSION_PRESETS[button.dataset.extensionPreset] || [];
      const existing = extensionsInput.value
        .split(",")
        .map((item) => item.trim().toLowerCase())
        .filter(Boolean);
      const present = new Set(existing);

      additions.forEach((extension) => {
        if (!present.has(extension)) {
          existing.push(extension);
          present.add(extension);
        }
      });

      extensionsInput.value = existing.join(", ");
      updateExtensionCount();
      setFormDirtyState();
      setSettingsStatus(`${button.textContent.trim()} types added. Save to apply.`);
    });
  });

  /* Danger zone */
  async function runBulkAction({ url, title, message, body, successText }) {
    const confirmed = await IDB.confirm({
      title,
      message,
      confirmLabel: "Delete",
      cancelLabel: "Cancel",
      requireText: "DELETE",
    });

    if (!confirmed) {
      return;
    }

    const options = { method: "POST" };

    if (body) {
      options.headers = { "Content-Type": "application/json" };
      options.body = JSON.stringify(body);
    }

    try {
      const response = await fetch(url, options);

      if (!response.ok) {
        if (response.status === 401) {
          IDB.admin.sync();
        }
        setStatus(
          "danger-status",
          await reportError(response, "Could not complete the action."),
          "error"
        );
        return;
      }

      setStatus("danger-status", successText, "ok");
      loadStats();
      IDB.refreshAll();
    } catch (error) {
      console.error("Bulk action failed:", error);
      setStatus("danger-status", "Could not reach the server.", "error");
    }
  }

  const clearMessagesButton = document.getElementById("admin-clear-messages");

  if (clearMessagesButton) {
    clearMessagesButton.addEventListener("click", () => {
      const total = lastStats ? lastStats.messages : 0;

      runBulkAction({
        url: "/api/messages/clear",
        title: "Delete every message?",
        message:
          `${total} ${total === 1 ? "message" : "messages"} will be removed ` +
          "for everyone. This cannot be undone.",
        successText: "All messages deleted.",
      });
    });
  }

  const clearFilesButton = document.getElementById("admin-clear-files");

  if (clearFilesButton) {
    clearFilesButton.addEventListener("click", () => {
      const total = lastStats ? lastStats.files : 0;

      runBulkAction({
        url: "/api/files/clear",
        title: "Delete every shared file?",
        message:
          `${total} ${total === 1 ? "file" : "files"} will be removed ` +
          "for everyone. This cannot be undone.",
        successText: "All files deleted.",
      });
    });
  }

  const clearOldFilesButton = document.getElementById("admin-clear-old-files");

  if (clearOldFilesButton) {
    clearOldFilesButton.addEventListener("click", () => {
      const oldStats = lastStats || { old_files_count: 0, old_files_bytes: 0 };

      runBulkAction({
        url: "/api/files/clear",
        title: `Delete files older than ${oldFilesDays} days?`,
        message:
          `${oldStats.old_files_count} ${
            oldStats.old_files_count === 1 ? "file" : "files"
          } (${IDB.formatBytes(oldStats.old_files_bytes || 0)}) will be ` +
          "removed for everyone. This cannot be undone.",
        body: { older_than_days: oldFilesDays },
        successText: `Files older than ${oldFilesDays} days deleted.`,
      });
    });
  }

  IDB.onRefresh(() => showSignedIn(IDB.admin.isUnlocked()));

  loadStats();
  loadSettings();
  setInterval(loadStats, 15000);
})();
