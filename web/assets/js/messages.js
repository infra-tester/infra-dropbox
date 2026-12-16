let lastRenderedMessagesKey = null;

const messageInput = document.getElementById("message-input");
const characterCount = document.getElementById("character-count");

function setMessageStatus(text, tone = "") {
  IDB.setStatus(document.getElementById("message-status"), text, tone);
}

function messagesEndpoint() {
  return "/api/messages";
}

const copyFeedbackTimers = new WeakMap();

async function handleCopy(card, text, line = null) {
  const feedback = card.querySelector(".message-copy-feedback");

  if (!feedback) {
    return;
  }

  clearTimeout(copyFeedbackTimers.get(feedback));
  card.querySelector(".message-line.is-copied")?.classList.remove("is-copied");
  feedback.textContent = "Copying...";
  feedback.classList.remove("is-failed");
  feedback.classList.add("is-visible");
  line?.classList.add("is-copied");

  try {
    const successful = await IDB.copyText(text);

    feedback.textContent = successful
      ? line
        ? "Line copied"
        : "Message copied"
      : "Copy failed";
    feedback.classList.toggle("is-failed", !successful);
    line?.classList.toggle("is-copied", successful);

    if (!successful) {
      console.error("Copy failed: clipboard operation was unsuccessful.");
    }
  } catch (error) {
    console.error("Copy failed:", error);
    feedback.textContent = "Copy failed";
    feedback.classList.add("is-failed");
    line?.classList.remove("is-copied");
  }

  feedback.classList.add("is-visible");
  clearTimeout(copyFeedbackTimers.get(feedback));

  copyFeedbackTimers.set(
    feedback,
    setTimeout(() => {
      feedback.classList.remove("is-visible", "is-failed");
      line?.classList.remove("is-copied");
    }, 1500)
  );
}

function showListMessage(container, text, isError = false) {
  lastRenderedMessagesKey = null;
  container.replaceChildren(IDB.emptyState(text, isError));
}

function renderMessages(messages) {
  const container = document.getElementById("message-list");
  const count = document.getElementById("message-count");

  if (!container || !count) {
    return;
  }

  const noun = messages.length === 1 ? "message" : "messages";
  const label = `${messages.length} ${noun}`;

  if (count.textContent !== label) {
    count.textContent = label;
  }

  const renderKey = JSON.stringify([
    IDB.admin.isUnlocked(),
    messages,
  ]);

  if (renderKey === lastRenderedMessagesKey) {
    return;
  }

  container.replaceChildren();

  if (messages.length === 0) {
    showListMessage(
      container,
      "No messages yet."
    );
    lastRenderedMessagesKey = renderKey;
    return;
  }

  messages.forEach((message) => {
    const card = document.createElement("article");

    card.className = "message-card";

    card.dataset.copyText = message.content;

    const content = document.createElement("div");

    content.className = "message-content";

    message.content.split(/\r\n|\n|\r/).forEach((text, index) => {
      const line = document.createElement("button");

      line.type = "button";
      line.className = "message-line";
      line.textContent = text;
      line.dataset.copyLine = "";
      line.setAttribute("aria-label", `Copy message line ${index + 1}`);
      content.appendChild(line);
    });

    const meta = document.createElement("span");

    meta.className = "message-meta";

    const time = document.createElement("time");

    time.className = "message-time";
    time.dateTime = message.created_at;
    time.textContent = IDB.formatTimestamp(message.created_at);

    if (message.sender) {
      meta.append(`${message.sender} · `, time);
    } else {
      meta.appendChild(time);
    }

    card.append(content, meta);

    if (IDB.admin.isUnlocked()) {
      const remove = document.createElement("button");

      remove.type = "button";
      remove.className = "card-close-btn";
      remove.dataset.deleteId = message.id;
      remove.setAttribute("aria-label", "Delete message");
      remove.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';

      card.appendChild(remove);
    }

    const feedback = document.createElement("span");

    feedback.className = "message-copy-feedback";
    feedback.setAttribute("role", "status");
    feedback.setAttribute("aria-live", "polite");

    card.appendChild(feedback);
    container.appendChild(card);
  });

  lastRenderedMessagesKey = renderKey;
}

async function loadMessages() {
  const container = document.getElementById("message-list");
  const count = document.getElementById("message-count");

  if (!container || !count) {
    return;
  }

  try {
    const response = await fetch(messagesEndpoint());

    if (!response.ok) {
      throw new Error(await IDB.readError(response, "Could not retrieve messages."));
    }

    renderMessages(await response.json());
    IDB.setConnection(true);
  } catch (error) {
    console.error("Dashboard error:", error);
    showListMessage(container, "Could not load messages. Retrying...", true);
    IDB.setConnection(false);
  }
}

async function deleteMessage(id) {
  if (!IDB.admin.isUnlocked()) {
    return;
  }

  const confirmed = await IDB.confirm({
    title: "Delete this message?",
    message:
      "This message will be removed for everyone. It cannot be recovered.",
    confirmLabel: "Delete message",
    cancelLabel: "Keep message",
  });

  if (!confirmed) {
    return;
  }

  try {
    const response = await fetch(`/api/messages/${id}/delete`, {
      method: "POST",
    });

    if (!response.ok) {
      if (response.status === 401) {
        IDB.admin.sync();
      }
      setMessageStatus(
        await IDB.readError(response, "Could not delete."),
        "error"
      );
      return;
    }

    setMessageStatus("Message deleted.", "ok");
    loadMessages();
  } catch (error) {
    console.error("Delete failed:", error);
    setMessageStatus("Could not reach the server.", "error");
  }
}

if (messageInput && characterCount) {
  const updateCharacterCount = () => {
    characterCount.textContent = messageInput.maxLength - messageInput.value.length;
  };

  messageInput.addEventListener("input", updateCharacterCount);
  updateCharacterCount();
}

const messageForm = document.getElementById("message-form");

if (messageForm && messageInput) {
  messageForm.addEventListener("submit", async (event) => {
    event.preventDefault();

    const sendStatus = document.getElementById("message-send-status");
    const sendButton = messageForm.querySelector("button[type='submit']");

    if (sendButton) {
      sendButton.disabled = true;
    }
    IDB.setStatus(sendStatus, "Sending...");

    try {
      const response = await fetch("/send", {
        method: "POST",
        body: new FormData(messageForm),
      });

      if (!response.ok) {
        throw new Error(await IDB.readError(response, "Could not send the message."));
      }

      messageForm.reset();
      if (characterCount) {
        characterCount.textContent = messageInput.maxLength;
      }
      IDB.setStatus(sendStatus, "Message sent.", "ok");
    } catch (error) {
      console.error("Send failed:", error);
      IDB.setStatus(
        sendStatus,
        error.message || "Could not reach the server.",
        "error"
      );
    } finally {
      if (sendButton) {
        sendButton.disabled = false;
      }
    }
  });
}

if (document.getElementById("message-list")) {
  loadMessages();
  IDB.onRefresh(loadMessages);
  setInterval(loadMessages, 2000);
}

document.addEventListener("click", (event) => {
  if (!(event.target instanceof Element)) {
    return;
  }

  const deleteButton = event.target.closest("[data-delete-id]");

  if (deleteButton) {
    deleteMessage(deleteButton.dataset.deleteId);
    return;
  }

  const line = event.target.closest("[data-copy-line]");

  if (line) {
    const card = line.closest(".message-card");

    if (card) {
      handleCopy(card, line.textContent ?? "", line);
    }
    return;
  }

  const card = event.target.closest(".message-card");

  if (card) {
    handleCopy(card, card.dataset.copyText ?? "");
  }
});
