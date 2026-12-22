// Only the bundled thread list's indicator slot. Keep native accessibility,
// hover actions, collapsed-child priority and animation. Unknown markup stays native.
const slot = "[data-sidebar-thread-trailing-indicator]";
export const styles = `
${slot}, [data-wkng-status] {
  --wts-input: #904900;
  --wts-running: #3357ac;
  --wts-done: #17653c;
  --wts-error: #b02734;
}
.dark ${slot}, .dark [data-wkng-status] {
  --wts-input: #ffae59;
  --wts-running: #a6bdfb;
  --wts-done: #8ed6a9;
  --wts-error: #ff9393;
}
[data-wkng-status] {
  font-size: 12px;
  line-height: 16px;
  font-weight: 500;
  white-space: nowrap;
  color: var(--muted-foreground);
}
[data-wkng-status="input"], ${slot} [aria-label="Thread needs user input"] {
  color: var(--wts-input);
}
[data-wkng-status="error"], ${slot} :is([aria-label="Unread thread failed"], [aria-label="Queued message failed to send"]) {
  color: var(--wts-error);
}
[data-wkng-status="running"], ${slot} :is([aria-label="Thread working"], [aria-label="Workflow running"],
    [aria-label="Background agent running"], [aria-label="Background command running"]) {
  color: var(--wts-running);
}
[data-wkng-status="done"] { color: var(--wts-done) }
${slot} > span[aria-label="Unread thread succeeded"]:empty {
  box-sizing: border-box;
  display: grid;
  place-items: center;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  border: 1.5px solid currentColor;
  color: var(--wts-done);
  background: transparent;
  box-shadow: none;
}
${slot} > span[aria-label="Unread thread succeeded"]:empty::before {
  content: "";
  box-sizing: border-box;
  width: 7px;
  height: 4px;
  border-left: 1.5px solid currentColor;
  border-bottom: 1.5px solid currentColor;
  transform: translateY(-1px) rotate(-45deg);
}
`;

export function mountStyles(doc: Document) {
  const sheet = doc.createElement("style");
  sheet.dataset.wkngThreadStatus = "";
  sheet.textContent = styles;
  doc.head.append(sheet);
  return () => sheet.remove();
}
