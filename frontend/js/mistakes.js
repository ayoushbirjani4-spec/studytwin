// One past wrong answer, with the line that went wrong. Shared by the
// student's "My mistakes" and the teacher's "See work", so both show the
// same thing. Exposes window.mistakeItemHtml and window.mistakeFilterHtml.
(() => {
  const escapeHtml = (value) => String(value ?? "")
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#039;");
  const topicName = (value) => {
    const text = String(value || "").replace(/_/g, " ").trim();
    return value === "class_questions" ? "Teacher's questions" : text.charAt(0).toUpperCase() + text.slice(1);
  };

  function stepsHtml(item) {
    if (!item.steps.length) return `<p class="my-mistake-answer">No working was written for this one.</p>`;
    const lines = item.steps.map((step, i) => {
      const wrong = i === item.firstErrorIndex;
      const kind = wrong ? "live-invalid" : step.status === "valid" ? "live-valid" : "";
      return `<li class="live-step ${kind}"><span class="live-icon" aria-hidden="true">${i + 1}</span>
        <div class="live-body"><span class="live-line">${escapeHtml(step.line)}</span>
        ${wrong ? `<span class="live-note">This is where it went wrong.</span>` : ""}</div></li>`;
    }).join("");
    const unmarked = item.firstErrorIndex === null
      ? `<p class="my-mistake-answer">The step checker didn't mark a line as wrong.</p>`
      : "";
    return `<ol class="live-steps">${lines}</ol>${unmarked}`;
  }

  // actionsHtml is trusted HTML from the page itself; everything else is escaped.
  window.mistakeItemHtml = (item, { answerLabel, actionsHtml = "" }) => {
    const when = new Date(item.createdAt).toLocaleDateString(undefined, { day: "numeric", month: "short" });
    return `
      <li class="my-mistake">
        <div class="my-mistake-top">
          <p class="my-mistake-question">${escapeHtml(item.question)}</p>
          <span class="my-mistake-meta">${escapeHtml(topicName(item.concept))} · ${escapeHtml(when)}</span>
        </div>
        ${item.mistake ? `<span class="mistake-tag">${escapeHtml(item.mistake.label)}</span>` : ""}
        ${item.fixedLater ? `<span class="my-mistake-fixed">Got it right later</span>` : ""}
        ${stepsHtml(item)}
        <p class="my-mistake-answer">${escapeHtml(answerLabel)} <strong>${escapeHtml(item.studentAnswer || "–")}</strong>${item.answerCorrect ? " (right, but the working had a mistake)" : ""}</p>
        ${actionsHtml}
      </li>`;
  };

  // One option per kind of mistake, most frequent first. Keeps `current` if it's still there.
  window.mistakeFilterHtml = (items, current = "") => {
    const counts = {};
    for (const { mistake } of items) {
      if (mistake) counts[mistake.type] = { label: mistake.label, n: (counts[mistake.type]?.n || 0) + 1 };
    }
    return `<option value="">All mistakes (${items.length})</option>` +
      Object.entries(counts).sort((a, b) => b[1].n - a[1].n).map(([type, { label, n }]) =>
        `<option value="${escapeHtml(type)}" ${type === current ? "selected" : ""}>${escapeHtml(label)} (${n})</option>`).join("");
  };
})();
