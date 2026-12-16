window.IDB = {
  refreshers: [],

  onRefresh(callback) {
    this.refreshers.push(callback);
  },

  refreshAll() {
    this.refreshers.forEach((callback) => callback());
  },
};

IDB.formatTimestamp = function formatTimestamp(iso) {
  const date = new Date(iso);

  if (Number.isNaN(date.getTime())) {
    return iso;
  }

  return date.toLocaleString();
};

IDB.formatBytes = function formatBytes(bytes) {
  if (bytes < 1024) {
    return `${bytes} B`;
  }

  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;

  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }

  return `${value.toFixed(1)} ${units[unit]}`;
};

IDB.readError = async function readError(response, fallback) {
  try {
    const data = await response.json();

    return data.error || fallback;
  } catch {
    return fallback;
  }
};

IDB.emptyState = function emptyState(text, isError = false) {
  const message = document.createElement("div");

  message.className = isError ? "empty-state is-error" : "empty-state";
  message.textContent = text;

  return message;
};

IDB.setStatus = function setStatus(element, text, tone = "") {
  if (!element) {
    return;
  }

  element.textContent = text;
  element.classList.toggle("is-error", tone === "error");
  element.classList.toggle("is-ok", tone === "ok");
};

IDB.onClick = function onClick(selector, handler) {
  document.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) {
      return;
    }

    const target = event.target.closest(selector);

    if (target) {
      handler(target, event);
    }
  });
};

IDB.setConnection = function setConnection(online) {
  const badge = document.getElementById("connection-status");

  document.body.classList.toggle("is-offline", !online);

  if (!badge) {
    return;
  }

  badge.hidden = online;
  badge.textContent = online ? "" : "Offline — retrying";
  badge.classList.toggle("is-offline", !online);
};

let activeDialog = null;

IDB.confirm = function confirmDialog(options = {}) {
  if (activeDialog) {
    return Promise.resolve(false);
  }

  const {
    title = "Are you sure?",
    message = "",
    confirmLabel = "Delete",
    cancelLabel = "Cancel",
    tone = "danger",
    requireText = null,
  } = options;

  return new Promise((resolve) => {
    const previousFocus = document.activeElement;
    const stamp = Date.now();
    const titleId = `modal-title-${stamp}`;
    const messageId = `modal-message-${stamp}`;
    const inputId = `modal-input-${stamp}`;

    const backdrop = document.createElement("div");
    backdrop.className = "modal-backdrop";

    const dialog = document.createElement("div");
    dialog.className = "modal";
    dialog.setAttribute("role", "alertdialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-labelledby", titleId);
    dialog.setAttribute("aria-describedby", messageId);

    const icon = document.createElement("div");
    icon.className = tone === "danger" ? "modal-icon is-danger" : "modal-icon";
    icon.setAttribute("aria-hidden", "true");
    icon.innerHTML =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>';

    const heading = document.createElement("h2");
    heading.className = "modal-title";
    heading.id = titleId;
    heading.textContent = title;

    const body = document.createElement("p");
    body.className = "modal-message";
    body.id = messageId;
    body.textContent = message;

    const actions = document.createElement("div");
    actions.className = "modal-actions";

    const cancelButton = document.createElement("button");
    cancelButton.type = "button";
    cancelButton.className = "btn btn-ghost";
    cancelButton.textContent = cancelLabel;

    const confirmButton = document.createElement("button");
    confirmButton.type = "button";
    confirmButton.className = tone === "danger" ? "btn btn-danger" : "btn";
    confirmButton.textContent = confirmLabel;

    let input = null;
    let field = null;

    if (requireText) {
      field = document.createElement("div");
      field.className = "modal-field";

      const label = document.createElement("label");
      label.className = "field-label";
      label.htmlFor = inputId;
      label.textContent = `Type ${requireText} to confirm`;

      input = document.createElement("input");
      input.className = "search-input";
      input.type = "text";
      input.id = inputId;
      input.autocomplete = "off";
      input.spellcheck = false;
      confirmButton.disabled = true;

      input.addEventListener("input", () => {
        confirmButton.disabled = input.value.trim() !== requireText;
      });

      input.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && !confirmButton.disabled) {
          event.preventDefault();
          close(true);
        }
      });

      field.append(label, input);
    }

    actions.append(cancelButton, confirmButton);
    dialog.append(icon, heading, body);
    if (field) {
      dialog.appendChild(field);
    }
    dialog.appendChild(actions);
    backdrop.appendChild(dialog);

    function close(result) {
      document.removeEventListener("keydown", onKeydown, true);
      backdrop.remove();
      document.body.classList.remove("modal-open");
      activeDialog = null;

      if (previousFocus instanceof HTMLElement && document.contains(previousFocus)) {
        previousFocus.focus();
      }
      resolve(result);
    }

    function onKeydown(event) {
      if (event.key === "Escape") {
        event.preventDefault();
        close(false);
        return;
      }

      if (event.key !== "Tab") {
        return;
      }

      const focusable = [input, cancelButton, confirmButton].filter(
        (element) => element && !element.disabled
      );
      const index = focusable.indexOf(document.activeElement);

      if (event.shiftKey) {
        event.preventDefault();
        const next =
          index <= 0 ? focusable.length - 1 : index - 1;
        focusable[next].focus();
      } else {
        event.preventDefault();
        const next =
          index === -1 || index === focusable.length - 1 ? 0 : index + 1;
        focusable[next].focus();
      }
    }

    backdrop.addEventListener("mousedown", (event) => {
      if (event.target === backdrop) {
        close(false);
      }
    });

    cancelButton.addEventListener("click", () => close(false));
    confirmButton.addEventListener("click", () => close(true));
    dialog.addEventListener("click", (event) => event.stopPropagation());

    activeDialog = backdrop;
    document.body.appendChild(backdrop);
    document.body.classList.add("modal-open");
    document.addEventListener("keydown", onKeydown, true);
    (input || cancelButton).focus();
  });
};

IDB.copyText = async function copyText(text) {
  // Use the modern Clipboard API when available in a secure context, but
  // fall back if the browser rejects the write (for example, no focus).
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to the selection-based copy below.
    }
  }

  // Fallback for browsers accessing the dashboard over local HTTP.
  const textarea = document.createElement("textarea");

  textarea.value = text;
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";

  document.body.appendChild(textarea);
  textarea.select();

  const successful = document.execCommand("copy");

  textarea.remove();

  return successful;
};

async function loadLanUrls() {
  const list = document.getElementById("lan-urls");
  const fallback = document.getElementById("lan-urls-fallback");

  if (!list || !fallback) {
    return;
  }

  try {
    const response = await fetch("/api/network");

    if (!response.ok) {
      throw new Error("Network info is unavailable.");
    }

    const data = await response.json();

    if (!data.urls || data.urls.length === 0) {
      fallback.hidden = false;
      return;
    }

    list.replaceChildren();

    data.urls.forEach((url) => {
      const item = document.createElement("li");
      const address = document.createElement("span");
      const copy = document.createElement("button");

      item.className = "lan-url-item";
      address.className = "lan-url";
      address.textContent = url;
      copy.type = "button";
      copy.className = "copy-btn";
      copy.textContent = "Copy";
      copy.dataset.copyUrl = url;

      item.append(address, copy);
      list.appendChild(item);
    });

    list.hidden = false;
  } catch (error) {
    console.error("LAN URL lookup failed:", error);
    fallback.hidden = false;
  }
}

IDB.onClick("[data-copy-url]", async (button) => {
  const status = document.getElementById("lan-urls-status");

  try {
    const copied = await IDB.copyText(button.dataset.copyUrl);

    IDB.setStatus(status, copied ? "Copied." : "Copy failed.", copied ? "ok" : "error");

    if (copied) {
      button.textContent = "Copied!";
      setTimeout(() => {
        button.textContent = "Copy";
      }, 1500);
    }
  } catch (error) {
    console.error("Copy failed:", error);
    IDB.setStatus(status, "Copy failed.", "error");
  }
});

loadLanUrls();
