(() => {
  let lastStats = null;
  let oldFilesDays = 30;
  let storageBaseline = { file: "", storage: "", message: "" };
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

    if (name === "filetypes") {
      loadTypeRequests();
    }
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
        loadTypeRequests();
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
    }
  }

  const refreshStatsButton = document.getElementById("admin-stats-refresh");

  if (refreshStatsButton) {
    refreshStatsButton.addEventListener("click", loadStats);
  }

  /* Settings */
  const fileInput = document.getElementById("setting-max-file");
  const storageInput = document.getElementById("setting-max-storage");
  const messageInputSetting = document.getElementById("setting-max-message");
  const storageForm = document.getElementById("admin-settings-form");
  const filetypesForm = document.getElementById("admin-filetypes-form");

  /* File type state is filled from #admin-extension-groups[data-groups]. */
  const extensionGroups = document.getElementById("admin-extension-groups");
  const customExtensionInput = document.getElementById("setting-custom-extension");
  const addExtensionButton = document.getElementById("admin-add-extension");
  const EXTENSION_PATTERN = /^\.[a-z0-9]{1,16}$/;
  const MAX_EXTENSIONS = 300;
  let fileTypeGroups = [];
  let knownExtensions = new Set();
  let enabledExtensions = new Set();
  let customExtensions = new Set();
  let extensionsBaseline = "";

  function serializeExtensions(extensions) {
    return Array.from(extensions).sort().join(",");
  }

  function isStorageDirty() {
    if (!fileInput || !storageInput || !messageInputSetting) {
      return false;
    }

    return (
      fileInput.value !== storageBaseline.file ||
      storageInput.value !== storageBaseline.storage ||
      messageInputSetting.value !== storageBaseline.message
    );
  }

  function isFiletypesDirty() {
    return serializeExtensions(enabledExtensions) !== extensionsBaseline;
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

  if (messageInputSetting) {
    messageInputSetting.addEventListener("input", setFormDirtyState);
  }

  async function loadSettings() {
    if (!isVisible() || !fileInput || !storageInput || !messageInputSetting) {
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
      messageInputSetting.value = data.max_message_length;
      storageBaseline = {
        file: fileInput.value,
        storage: storageInput.value,
        message: messageInputSetting.value,
      };
      setAllowedExtensions(data.allowed_extensions || []);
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
      const maxMessageLength = Number(messageInputSetting?.value);

      if (!(maxFileMb > 0) || !(maxStorageGb > 0)) {
        setSettingsStatus("Enter positive numbers for both limits.", "error");
        return;
      }

      if (
        !Number.isInteger(maxMessageLength) ||
        maxMessageLength < 1 ||
        maxMessageLength > 10000
      ) {
        setSettingsStatus(
          "Enter a message character limit from 1 to 10000.",
          "error"
        );
        return;
      }

      if (enabledExtensions.size === 0) {
        setSettingsStatus("Turn on at least one file type.", "error");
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
            allowed_extensions: Array.from(enabledExtensions).sort(),
            max_message_length: maxMessageLength,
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

        storageBaseline = {
          file: fileInput.value,
          storage: storageInput.value,
          message: messageInputSetting.value,
        };
        customExtensions = new Set(
          Array.from(customExtensions).filter((extension) =>
            enabledExtensions.has(extension)
          )
        );
        extensionsBaseline = serializeExtensions(enabledExtensions);
        renderExtensionGroups();
                setFormDirtyState();
        setSettingsStatus("Settings saved.", "ok", true);
        document.dispatchEvent(
          new CustomEvent("idb:message-limit", { detail: maxMessageLength })
        );
        loadStats();
      } catch (error) {
        console.error("Settings save failed:", error);
        setSettingsStatus("Could not reach the server.", "error");
        setFormDirtyState();
      }
    });
  });

  /* File type groups */
  function loadFileTypeGroups() {
    if (!extensionGroups) {
      return;
    }

    try {
      const parsed = JSON.parse(extensionGroups.dataset.groups || "[]");

      if (Array.isArray(parsed)) {
        fileTypeGroups = parsed;
      }
    } catch (error) {
      console.error("Could not read file type groups:", error);
      fileTypeGroups = [];
    }

    knownExtensions = new Set(
      fileTypeGroups.flatMap((group) => group.extensions || [])
    );
  }

  function getGroupExtensions(groupId) {
    if (groupId === "custom") {
      return Array.from(customExtensions).sort();
    }

    const group = fileTypeGroups.find((item) => item.id === groupId);
    return group ? group.extensions : [];
  }

  function updateExtensionCount() {
    const countElement = document.getElementById("admin-extensions-count");

    if (!countElement) {
      return;
    }

    const total = new Set([...knownExtensions, ...customExtensions]).size;
    countElement.textContent = `${enabledExtensions.size} of ${total} types allowed`;
  }

  function createExtensionChip(extension) {
    const chip = document.createElement("button");

    chip.type = "button";
    chip.className = "admin-ext-chip";
    chip.dataset.extension = extension;
    chip.textContent = extension;
    return chip;
  }

  function renderExtensionGroups() {
    if (!extensionGroups) {
      return;
    }

    extensionGroups.replaceChildren();

    const groups = fileTypeGroups.slice();
    const customList = Array.from(customExtensions).sort();

    if (customList.length > 0) {
      groups.push({ id: "custom", label: "Custom", extensions: customList });
    }

    groups.forEach((group) => {
      const wrapper = document.createElement("div");
      const head = document.createElement("div");
      const name = document.createElement("span");
      const toggle = document.createElement("button");
      const chips = document.createElement("div");

      wrapper.className = "admin-extension-group";
      head.className = "admin-extension-group-head";
      name.className = "admin-extension-group-name";
      name.textContent = group.label;
      toggle.type = "button";
      toggle.className = "admin-extension-group-toggle";
      toggle.dataset.extensionGroup = group.id;
      chips.className = "admin-extension-chips";

      (group.extensions || []).forEach((extension) => {
        chips.appendChild(createExtensionChip(extension));
      });

      head.append(name, toggle);
      wrapper.append(head, chips);
      extensionGroups.appendChild(wrapper);
    });

    syncExtensionUi();
  }

  function syncExtensionUi() {
    if (!extensionGroups) {
      return;
    }

    extensionGroups.querySelectorAll("[data-extension]").forEach((chip) => {
      const enabled = enabledExtensions.has(chip.dataset.extension);

      chip.classList.toggle("is-active", enabled);
      chip.setAttribute("aria-pressed", enabled ? "true" : "false");
    });

    extensionGroups
      .querySelectorAll("[data-extension-group]")
      .forEach((toggle) => {
        const extensions = getGroupExtensions(toggle.dataset.extensionGroup);
        const allOn =
          extensions.length > 0 &&
          extensions.every((extension) => enabledExtensions.has(extension));
        const name = toggle
          .closest(".admin-extension-group")
          ?.querySelector(".admin-extension-group-name")?.textContent;

        toggle.textContent = allOn ? "None" : "All";
        toggle.setAttribute(
          "aria-label",
          allOn
            ? `Turn off all ${name || "group"} types`
            : `Turn on all ${name || "group"} types`
        );
      });

    updateExtensionCount();
  }

  function setAllowedExtensions(extensions) {
    enabledExtensions = new Set(
      extensions
        .map((item) => String(item).trim().toLowerCase())
        .filter(Boolean)
    );
    customExtensions = new Set(
      Array.from(enabledExtensions).filter(
        (extension) => !knownExtensions.has(extension)
      )
    );
    extensionsBaseline = serializeExtensions(enabledExtensions);
    renderExtensionGroups();
      }

  function addCustomExtension() {
    if (!customExtensionInput) {
      return;
    }

    const raw = customExtensionInput.value.trim().toLowerCase();

    if (!raw) {
      setSettingsStatus("Type a file extension, like .svg.", "error");
      customExtensionInput.focus();
      return;
    }

    const extension = raw.startsWith(".") ? raw : `.${raw}`;

    if (!EXTENSION_PATTERN.test(extension)) {
      setSettingsStatus(
        "Use a dot and up to 16 letters or numbers, like .svg.",
        "error"
      );
      customExtensionInput.focus();
      return;
    }

    if (knownExtensions.has(extension) || customExtensions.has(extension)) {
      enabledExtensions.add(extension);
      customExtensionInput.value = "";
      syncExtensionUi();
            setFormDirtyState();
      setSettingsStatus(`${extension} is already in the list.`);
      return;
    }

    if (new Set([...knownExtensions, ...customExtensions]).size >= MAX_EXTENSIONS) {
      setSettingsStatus(`You can allow up to ${MAX_EXTENSIONS} types.`, "error");
      return;
    }

    customExtensions.add(extension);
    enabledExtensions.add(extension);
    customExtensionInput.value = "";
    renderExtensionGroups();
        setFormDirtyState();
    setSettingsStatus(`${extension} added. Save to apply.`);
  }

  if (extensionGroups) {
    extensionGroups.addEventListener("click", (event) => {
      const chip = event.target.closest("[data-extension]");

      if (chip) {
        const extension = chip.dataset.extension;

        if (enabledExtensions.has(extension)) {
          enabledExtensions.delete(extension);
        } else {
          enabledExtensions.add(extension);
        }

        syncExtensionUi();
                setFormDirtyState();
        return;
      }

      const groupToggle = event.target.closest("[data-extension-group]");

      if (!groupToggle) {
        return;
      }

      const extensions = getGroupExtensions(groupToggle.dataset.extensionGroup);
      const allOn = extensions.every((extension) =>
        enabledExtensions.has(extension)
      );

      extensions.forEach((extension) => {
        if (allOn) {
          enabledExtensions.delete(extension);
        } else {
          enabledExtensions.add(extension);
        }
      });

      syncExtensionUi();
            setFormDirtyState();
    });
  }

  if (addExtensionButton) {
    addExtensionButton.addEventListener("click", addCustomExtension);
  }

  if (customExtensionInput) {
    customExtensionInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        addCustomExtension();
      }
    });
  }

  /* Requested file types */
  const typeRequestsBox = document.getElementById("admin-type-requests");
  const typeRequestList = document.getElementById("admin-type-request-list");
  const typeRequestStatus = document.getElementById("admin-type-request-status");

  function setTypeRequestStatus(text, tone = "") {
    IDB.setStatus(typeRequestStatus, text, tone);
  }

  async function loadTypeRequests() {
    if (!isVisible() || !typeRequestsBox || !typeRequestList) {
      return;
    }

    try {
      const response = await fetch("/api/admin/extension-requests");

      if (!response.ok) {
        throw new Error(await reportError(response, "Could not load requests."));
      }

      const data = await response.json();
      const requests = Array.isArray(data.requests) ? data.requests : [];

      typeRequestList.replaceChildren();

      requests.forEach((item) => {
        const row = document.createElement("li");
        const extension = document.createElement("span");
        const actions = document.createElement("div");
        const approve = document.createElement("button");
        const deny = document.createElement("button");

        row.className = "admin-type-request-item";
        extension.className = "admin-type-request-extension";
        extension.textContent = item.extension;
        actions.className = "admin-type-request-actions";
        approve.type = "button";
        approve.className = "copy-btn";
        approve.dataset.approveRequest = item.id;
        approve.textContent = "Approve";
        deny.type = "button";
        deny.className = "copy-btn";
        deny.dataset.denyRequest = item.id;
        deny.textContent = "Deny";

        actions.append(approve, deny);
        row.append(extension, actions);
        typeRequestList.appendChild(row);
      });

      typeRequestsBox.hidden = requests.length === 0;
    } catch (error) {
      console.error("Type request load failed:", error);
      setTypeRequestStatus(error.message, "error");
    }
  }

  async function handleTypeRequest(id, action) {
    if (!id) {
      return;
    }

    setTypeRequestStatus(action === "approve" ? "Approving..." : "Denying...");

    try {
      const response = await fetch(
        `/api/admin/extension-requests/${id}/${action}`,
        { method: "POST" }
      );

      if (!response.ok) {
        setTypeRequestStatus(
          await reportError(response, "Could not update the request."),
          "error"
        );
        return;
      }

      if (action === "approve") {
        setTypeRequestStatus("Type approved and added to the allowed list.", "ok");
        await loadSettings();
        IDB.refreshAll();
      } else {
        setTypeRequestStatus("Request denied.", "ok");
      }

      await loadTypeRequests();
    } catch (error) {
      console.error("Type request update failed:", error);
      setTypeRequestStatus("Could not reach the server.", "error");
    }
  }

  if (typeRequestList) {
    typeRequestList.addEventListener("click", (event) => {
      const approve = event.target.closest("[data-approve-request]");
      const deny = event.target.closest("[data-deny-request]");

      if (approve) {
        handleTypeRequest(approve.dataset.approveRequest, "approve");
      } else if (deny) {
        handleTypeRequest(deny.dataset.denyRequest, "deny");
      }
    });
  }

  loadFileTypeGroups();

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
  loadTypeRequests();
  setInterval(loadStats, 15000);
  setInterval(loadTypeRequests, 15000);
})();
