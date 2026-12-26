// Incremental message-list rendering: appends new messages and replaces the streaming draft
// node in place instead of rebuilding the whole list (and every chart) on each poll.
// A full rebuild happens only when the visible window slides or history changes underneath.
// Returns whether anything changed, so the caller can decide about scrolling.

export function createMessageList(container, createMessage, welcomeText) {
  let rendered = [];
  let draftNode = null;
  let renderedDraft = "";
  let welcomeNode = null;

  function fullRebuild(messages) {
    for (const chart of container.querySelectorAll(".chart")) chart._plotCleanup?.();
    container.replaceChildren(...messages.map((m) => createMessage(m.role, m.text)));
    rendered = [...messages];
    draftNode = null;
    renderedDraft = "";
    welcomeNode = null;
  }

  function removeWelcome() {
    if (welcomeNode) { welcomeNode.remove(); welcomeNode = null; }
  }

  return {
    sync(messages, draft) {
      let changed = false;
      const samePrefix = rendered.length <= messages.length
        && rendered.every((m, i) => m.role === messages[i].role && m.text === messages[i].text);
      if (!samePrefix) {
        fullRebuild(messages);
        changed = true;
      } else if (messages.length > rendered.length) {
        removeWelcome();
        container.append(...messages.slice(rendered.length).map((m) => createMessage(m.role, m.text)));
        rendered = [...messages];
        changed = true;
      }
      if (draft !== renderedDraft) {
        if (draftNode) { draftNode.remove(); draftNode = null; }
        if (draft) {
          removeWelcome();
          draftNode = createMessage("assistant", draft);
          container.append(draftNode);
        }
        renderedDraft = draft;
        changed = true;
      }
      if (!messages.length && !draft && !welcomeNode) {
        welcomeNode = createMessage("assistant", welcomeText);
        container.append(welcomeNode);
        changed = true;
      }
      return changed;
    },
  };
}
