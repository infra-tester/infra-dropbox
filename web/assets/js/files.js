let lastRenderedFilesKey = null;
let filesTodayOnly = false;
let allowedExtensions = new Set();

function isFileToday(createdAt) {
  const date = new Date(createdAt);

  if (Number.isNaN(date.getTime())) {
    return false;
  }

  const now = new Date();

  return (
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  );
}

function setStatus(id, text, tone = "") {
  IDB.setStatus(document.getElementById(id), text, tone);
}

function setUploadStatus(text, tone = "") {
  setStatus("file-upload-status", text, tone);
}

function setFileStatus(text, tone = "") {
  setStatus("file-status", text, tone);
}

function renderFiles(data) {
  const container = document.getElementById("file-list");
  const count = document.getElementById("file-count");
  const storage = document.getElementById("file-storage");

  if (!container || !count || !storage) {
    return;
  }

  const visibleFiles = filesTodayOnly
    ? data.files.filter((file) => isFileToday(file.created_at))
    : data.files;
  const noun = data.files.length === 1 ? "file" : "files";

  count.textContent = filesTodayOnly
    ? `${visibleFiles.length} of ${data.files.length} ${noun}`
    : `${data.files.length} ${noun}`;
  storage.textContent = `${IDB.formatBytes(data.used_bytes)} / ${IDB.formatBytes(
    data.max_bytes
  )} used`;

  const progress = document.getElementById("storage-progress");

  if (progress && data.max_bytes > 0) {
    progress.max = data.max_bytes;
    progress.value = Math.min(data.used_bytes, data.max_bytes);
  }

  if (Array.isArray(data.allowed_extensions)) {
    allowedExtensions = new Set(
      data.allowed_extensions
        .map((extension) => String(extension).toLowerCase())
        .filter(Boolean)
    );
    updateSelectedName();
  }

  const renderKey = JSON.stringify([
    IDB.admin.isUnlocked(),
    filesTodayOnly,
    data.files,
  ]);

  if (renderKey === lastRenderedFilesKey) {
    return;
  }

  container.replaceChildren();

  if (visibleFiles.length === 0) {
    container.appendChild(
      IDB.emptyState(
        data.files.length === 0
          ? "No files shared yet."
          : "No files match this filter."
      )
    );
    lastRenderedFilesKey = renderKey;
    return;
  }

  visibleFiles.forEach((file) => {
    const card = document.createElement("article");
    const details = document.createElement("div");
    const link = document.createElement("a");
    const meta = document.createElement("span");
    const actions = document.createElement("div");
    const download = document.createElement("a");
    const downloadUrl = `/api/files/${file.id}/download`;

    card.className = "file-card";
    details.className = "file-details";
    link.className = "file-name";
    link.href = downloadUrl;
    link.textContent = file.filename;
    meta.className = "file-meta";
    meta.textContent = `${IDB.formatBytes(file.size)} · ${IDB.formatTimestamp(
      file.created_at
    )}`;
    actions.className = "file-actions";

    download.className = "copy-btn";
    download.href = downloadUrl;
    download.textContent = "Download";
    actions.appendChild(download);

    details.append(link, meta);
    card.append(details, actions);

    if (IDB.admin.isUnlocked()) {
      const remove = document.createElement("button");

      remove.type = "button";
      remove.className = "card-close-btn";
      remove.dataset.deleteFileId = file.id;
      remove.dataset.deleteFileName = file.filename;
      remove.setAttribute("aria-label", `Delete ${file.filename}`);
      remove.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';

      card.appendChild(remove);
    }

    container.appendChild(card);
  });

  lastRenderedFilesKey = renderKey;
}

async function loadFiles() {
  const container = document.getElementById("file-list");
  const storage = document.getElementById("file-storage");

  if (!container || !storage) {
    return;
  }

  try {
    const response = await fetch("/api/files");

    if (!response.ok) {
      throw new Error(await IDB.readError(response, "Could not retrieve files."));
    }

    renderFiles(await response.json());
    IDB.setConnection(true);
  } catch (error) {
    console.error("File list error:", error);
    lastRenderedFilesKey = null;
    container.replaceChildren(IDB.emptyState("Could not load files. Retrying...", true));
    IDB.setConnection(false);
  }
}

function formatDuration(ms) {
  const seconds = ms / 1000;

  if (seconds < 0.1) {
    return "<0.1 s";
  }

  if (seconds < 60) {
    return `${seconds.toFixed(1)} s`;
  }

  const minutes = Math.floor(seconds / 60);
  return `${minutes} min ${Math.round(seconds % 60)} s`;
}

function getUploadProgressElements() {
  return {
    card: document.getElementById("upload-progress"),
    name: document.getElementById("upload-progress-name"),
    size: document.getElementById("upload-progress-size"),
    bar: document.getElementById("upload-progress-bar"),
    percent: document.getElementById("upload-progress-percent"),
    detail: document.getElementById("upload-progress-detail"),
  };
}

function showUploadProgress(file) {
  const elements = getUploadProgressElements();

  if (!elements.card) {
    return;
  }

  elements.card.hidden = false;
  elements.card.classList.remove("is-done", "is-error");
  elements.name.textContent = file.name;
  elements.size.textContent = IDB.formatBytes(file.size);
  elements.bar.value = 0;
  elements.percent.textContent = "0%";
  elements.detail.textContent = "";
}

function setUploadProgress(percent) {
  const elements = getUploadProgressElements();
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));

  if (!elements.card) {
    return;
  }

  elements.bar.value = clamped;
  elements.percent.textContent = `${clamped}%`;

  if (clamped >= 100 && !elements.card.classList.contains("is-done")) {
    elements.detail.textContent = "Saving on server. Please wait.";
    setUploadStatus("Saving on server...");
  }
}

function hideUploadProgress() {
  const { card } = getUploadProgressElements();

  if (card) {
    card.hidden = true;
  }
}

function sendUpload(formData, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();

    xhr.open("POST", "/api/files");
    xhr.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable && event.total > 0) {
        onProgress((event.loaded / event.total) * 100);
      }
    });
    xhr.addEventListener("load", () => {
      let data = null;

      try {
        data = xhr.responseText ? JSON.parse(xhr.responseText) : null;
      } catch {
        data = null;
      }

      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(data || {});
      } else {
        reject(
          new Error(
            (data && data.error) || "Could not upload this file."
          )
        );
      }
    });
    xhr.addEventListener("error", () => {
      reject(new Error("Could not reach the server."));
    });
    xhr.addEventListener("abort", () => {
      reject(new Error("Upload cancelled."));
    });
    xhr.send(formData);
  });
}

async function uploadFile(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const input = document.getElementById("file-input");
  const button = document.getElementById("file-upload-button");

  if (
    !(form instanceof HTMLFormElement) ||
    !(input instanceof HTMLInputElement)
  ) {
    return;
  }

  if (!input.files || input.files.length === 0) {
    setUploadStatus("Choose a file to upload.", "error");
    return;
  }

  const file = input.files[0];

  if (!isAllowedFile(file)) {
    updateSelectedName();
    return;
  }

  const formData = new FormData(form);
  const elements = getUploadProgressElements();

  if (button) {
    button.dataset.uploading = "true";
    button.disabled = true;
  }
  setUploadStatus("Uploading...");
  showUploadProgress(file);
  const startedAt = performance.now();

  try {
    const result = await sendUpload(formData, setUploadProgress);
    const elapsedMs = performance.now() - startedAt;
    const elapsedSeconds = elapsedMs / 1000;
    const speed =
      elapsedSeconds > 0 ? `${IDB.formatBytes(file.size / elapsedSeconds)}/s` : "";
    const detailParts = [`Uploaded in ${formatDuration(elapsedMs)}`];

    if (speed) {
      detailParts.push(speed);
    }

    setUploadProgress(100);
    if (elements.card) {
      elements.card.classList.add("is-done");
      elements.detail.textContent = detailParts.join(" · ");
    }

    form.reset();
    setUploadStatus(`${result.file.filename} uploaded.`, "ok");
    IDB.refreshAll();
  } catch (error) {
    console.error("Upload failed:", error);

    if (elements.card) {
      elements.card.classList.add("is-error");
      elements.detail.textContent = error.message || "Could not reach the server.";
    }
    setUploadStatus(error.message || "Could not reach the server.", "error");
  } finally {
    if (button) {
      delete button.dataset.uploading;
      updateSelectedName();
    }
  }
}

async function deleteFile(id, filename = "this file") {
  if (!IDB.admin.isUnlocked()) {
    return;
  }

  const confirmed = await IDB.confirm({
    title: "Delete this file?",
    message: `"${filename}" will be removed for everyone. It cannot be recovered.`,
    confirmLabel: "Delete file",
    cancelLabel: "Keep file",
  });

  if (!confirmed) {
    return;
  }

  try {
    const response = await fetch(`/api/files/${id}/delete`, {
      method: "POST",
    });

    if (!response.ok) {
      if (response.status === 401) {
        IDB.admin.sync();
      }
      setFileStatus(
        await IDB.readError(response, "Could not delete the file."),
        "error"
      );
      return;
    }

    setFileStatus("File deleted.", "ok");
    loadFiles();
  } catch (error) {
    console.error("File deletion failed:", error);
    setFileStatus("Could not reach the server.", "error");
  }
}

const fileUploadForm = document.getElementById("file-upload-form");
const fileInput = document.getElementById("file-input");
const uploadZone = document.getElementById("upload");
const selectedName = document.getElementById("upload-selected-name");
const unsupportedBox = document.getElementById("upload-unsupported");
const unsupportedText = document.getElementById("upload-unsupported-text");
const requestTypeButton = document.getElementById("request-file-type");

if (fileUploadForm) {
  try {
    const initial = JSON.parse(fileUploadForm.dataset.allowedExtensions || "[]");

    if (Array.isArray(initial)) {
      allowedExtensions = new Set(
        initial.map((extension) => String(extension).toLowerCase()).filter(Boolean)
      );
    }
  } catch (error) {
    console.error("Could not read allowed file types:", error);
  }
}

function getFileExtension(filename) {
  const name = String(filename || "");
  const index = name.lastIndexOf(".");

  if (index <= 0 || index === name.length - 1) {
    return "";
  }

  return name.slice(index).toLowerCase();
}

function isAllowedFile(file) {
  return Boolean(file) && allowedExtensions.has(getFileExtension(file.name));
}

function showUnsupported(file, extension) {
  if (!unsupportedBox || !unsupportedText) {
    return;
  }

  unsupportedBox.hidden = false;

  if (!extension) {
    unsupportedText.textContent =
      `${file.name} has no file extension, so it is not supported.`;
    if (requestTypeButton) {
      requestTypeButton.hidden = true;
    }
    return;
  }

  unsupportedText.textContent =
    `${file.name} is not supported (${extension}). ` +
    "You can request this type from the admin.";

  if (requestTypeButton) {
    requestTypeButton.hidden = false;

    if (requestTypeButton.dataset.requestedExtension !== extension) {
      delete requestTypeButton.dataset.requestedExtension;
      requestTypeButton.disabled = false;
      requestTypeButton.textContent = "Request this type";
    }
  }
}

function hideUnsupported() {
  if (unsupportedBox) {
    unsupportedBox.hidden = true;
  }

  if (unsupportedText) {
    unsupportedText.textContent = "";
  }
}

function updateSelectedName() {
  if (!selectedName || !fileInput) {
    return;
  }

  const file = fileInput.files?.[0];
  const button = document.getElementById("file-upload-button");
  const allowed = isAllowedFile(file);

  selectedName.textContent = file ? `${file.name} (${IDB.formatBytes(file.size)})` : "";
  selectedName.classList.toggle("is-selected", Boolean(file));

  if (file && !allowed) {
    showUnsupported(file, getFileExtension(file.name));
  } else {
    hideUnsupported();
  }

  if (button && !button.dataset.uploading) {
    button.disabled = !file || !allowed;
  }

  if (file && !button?.dataset.uploading) {
    hideUploadProgress();
  }
}

async function requestFileType() {
  if (!fileInput || !requestTypeButton) {
    return;
  }

  const file = fileInput.files?.[0];
  const extension = getFileExtension(file?.name);

  if (!extension) {
    return;
  }

  requestTypeButton.disabled = true;
  setUploadStatus("Sending request to the admin...");

  try {
    const response = await fetch("/api/files/type-requests", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ extension }),
    });

    if (!response.ok) {
      setUploadStatus(
        await IDB.readError(response, "Could not send the request."),
        "error"
      );
      requestTypeButton.disabled = false;
      return;
    }

    const data = await response.json();

    if (data.already_allowed) {
      setUploadStatus("This file type is already supported.", "ok");
      loadFiles();
      return;
    }

    requestTypeButton.dataset.requestedExtension = extension;
    requestTypeButton.disabled = true;
    requestTypeButton.textContent = "Requested";
    setUploadStatus(
      data.already_requested
        ? "This type was already requested. Please wait for the admin."
        : "Request sent to the admin.",
      "ok"
    );
  } catch (error) {
    console.error("Type request failed:", error);
    setUploadStatus("Could not reach the server.", "error");
    requestTypeButton.disabled = false;
  }
}

if (fileInput) {
  fileInput.addEventListener("change", updateSelectedName);
  updateSelectedName();
}

if (requestTypeButton) {
  requestTypeButton.addEventListener("click", requestFileType);
}

if (fileUploadForm) {
  fileUploadForm.addEventListener("submit", uploadFile);
  fileUploadForm.addEventListener("reset", updateSelectedName);
}

if (uploadZone && fileInput) {
  ["dragenter", "dragover"].forEach((type) => {
    uploadZone.addEventListener(type, (event) => {
      event.preventDefault();
      uploadZone.classList.add("is-dragging");
    });
  });

  uploadZone.addEventListener("dragleave", (event) => {
    event.preventDefault();
    uploadZone.classList.remove("is-dragging");
  });

  uploadZone.addEventListener("drop", (event) => {
    event.preventDefault();
    uploadZone.classList.remove("is-dragging");

    const dropped = event.dataTransfer?.files;

    if (!dropped || dropped.length === 0) {
      return;
    }

    if (dropped.length > 1) {
      setUploadStatus("Upload one file at a time.", "error");
      return;
    }

    try {
      fileInput.files = dropped;
      updateSelectedName();

      if (isAllowedFile(dropped[0])) {
        setUploadStatus(`${dropped[0].name} selected. Click Upload.`);
      } else {
        setUploadStatus("");
      }
    } catch (error) {
      console.error("File selection failed:", error);
      setUploadStatus("Could not use that file. Choose it manually.", "error");
    }
  });
}

const fileTodayFilter = document.getElementById("file-today-filter");

if (fileTodayFilter) {
  fileTodayFilter.addEventListener("click", () => {
    filesTodayOnly = !filesTodayOnly;
    fileTodayFilter.setAttribute("aria-pressed", String(filesTodayOnly));
    fileTodayFilter.classList.toggle("is-active", filesTodayOnly);
    loadFiles();
  });
}

if (document.getElementById("file-list")) {
  loadFiles();
  IDB.onRefresh(loadFiles);
  setInterval(loadFiles, 5000);
}

IDB.onClick("[data-delete-file-id]", (button) => {
  deleteFile(button.dataset.deleteFileId, button.dataset.deleteFileName);
});
