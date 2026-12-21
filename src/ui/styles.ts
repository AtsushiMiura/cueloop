export const styles = String.raw`
:root {
  --surface-canvas: #f4f5f1;
  --surface-card: #ffffff;
  --surface-subtle: #f7f9f7;
  --ink-primary: #142a26;
  --ink-secondary: #415c56;
  --ink-muted: #69807a;
  --border-subtle: #dce4df;
  --border-strong: #bccbc3;
  --accent-primary: #0f6b5a;
  --accent-hover: #0a5446;
  --accent-soft: #e8f5f1;
  --accent-border: #8ec9b9;
  --fact-bg: #f2f7f5;
  --fact-border: #6ba196;
  --exec-bg: #eef7f4;
  --exec-border: #9fd0c2;
  --guard-bg: #fdf7eb;
  --guard-border: #e4c17d;
  --guard-ink: #6e4a07;
  --warn-bg: #fff6e5;
  --warn-border: #e5b24d;
  --warn-ink: #7a4c04;
  --danger-bg: #fdf0ed;
  --danger-border: #e3a293;
  --danger-ink: #9c2b16;
  --mem-bg: #f1f4f6;
  --mem-border: #d4dde3;
  --mem-ink: #384c56;
  --radius-sm: 8px;
  --radius-md: 12px;
  --radius-lg: 18px;
  --shadow-card: 0 2px 10px rgba(20, 42, 38, 0.05);
}
* {
  box-sizing: border-box;
}
body {
  margin: 0 auto;
  padding: 20px 16px 76px;
  max-width: 700px;
  background: var(--surface-canvas);
  color: var(--ink-primary);
  font: 15px/1.65 -apple-system, BlinkMacSystemFont, "Hiragino Sans", "Yu Gothic UI", system-ui, sans-serif;
  overflow-wrap: anywhere;
  -webkit-font-smoothing: antialiased;
}
a {
  color: var(--accent-primary);
  text-decoration: none;
  font-weight: 600;
}
a:hover {
  text-decoration: underline;
}
header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 14px;
}
.brand {
  display: flex;
  align-items: center;
  gap: 10px;
}
.brand strong {
  font-size: 22px;
  letter-spacing: -0.5px;
  font-weight: 750;
}
.brand strong::before {
  content: "↻";
  color: var(--accent-primary);
  margin-right: 7px;
}
.env-pill {
  display: inline-flex;
  align-items: center;
  padding: 2px 9px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  background: var(--mem-bg);
  color: var(--mem-ink);
  border: 1px solid var(--mem-border);
}
.health {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 10px;
  margin-bottom: 12px;
  font-size: 12.5px;
  color: var(--ink-muted);
}
.health-stale {
  color: var(--warn-ink);
  background: var(--warn-bg);
  border: 1px solid var(--warn-border);
  padding: 1px 8px;
  border-radius: 999px;
  font-weight: 600;
}
nav {
  display: flex;
  align-items: center;
  gap: 8px;
  overflow-x: auto;
  padding: 2px 0 8px;
  margin-bottom: 6px;
}
nav button {
  font-size: 13.5px;
  white-space: nowrap;
  border-radius: 999px;
  padding: 8px 14px;
  min-height: 38px;
  background: var(--surface-card);
  border: 1px solid var(--border-subtle);
  color: var(--ink-secondary);
}
nav button[aria-pressed="true"] {
  background: var(--accent-primary);
  border-color: var(--accent-primary);
  color: #fff;
}
button,
input,
textarea {
  font: inherit;
  font-size: 16px;
  color: inherit;
  border-radius: var(--radius-md);
  max-width: 100%;
}
button {
  cursor: pointer;
  font-weight: 600;
  background: var(--surface-card);
  border: 1px solid var(--border-strong);
  padding: 10px 14px;
  min-height: 44px;
  transition: background-color 0.12s ease, border-color 0.12s ease;
}
button:hover:not(:disabled) {
  border-color: var(--accent-primary);
}
button:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
#refresh {
  min-height: 44px;
  padding: 8px 14px;
  font-size: 14px;
}
form#login,
article {
  background: var(--surface-card);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-lg);
  padding: 20px;
  margin: 14px 0;
  box-shadow: var(--shadow-card);
}
input:not([type="checkbox"]),
textarea {
  display: block;
  width: 100%;
  background: var(--surface-card);
  border: 1px solid var(--border-strong);
  padding: 11px 13px;
  margin: 6px 0 0;
}
textarea {
  min-height: 82px;
  resize: vertical;
  line-height: 1.6;
}
textarea:focus,
input:focus,
button:focus-visible {
  outline: 2px solid var(--accent-primary);
  outline-offset: 1px;
}
#msg {
  margin: 8px 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--danger-ink);
}
#msg:empty {
  display: none;
}
.meta-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 10px;
}
.meta-left,
.meta-right {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.work-title {
  font-size: 13.5px;
  font-weight: 700;
  color: var(--ink-secondary);
}
.chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 9px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  border: 1px solid var(--border-subtle);
  background: var(--surface-subtle);
  color: var(--ink-secondary);
}
.chip-dest {
  background: var(--accent-soft);
  border-color: var(--accent-border);
  color: var(--accent-hover);
}
.chip-warn {
  background: var(--warn-bg);
  border-color: var(--warn-border);
  color: var(--warn-ink);
}
.chip-danger {
  background: var(--danger-bg);
  border-color: var(--danger-border);
  color: var(--danger-ink);
}
.chip-ok {
  background: var(--accent-soft);
  border-color: var(--accent-border);
  color: var(--accent-hover);
}
.memory-strip {
  background: var(--mem-bg);
  border: 1px solid var(--mem-border);
  border-radius: var(--radius-sm);
  padding: 8px 12px;
  margin-bottom: 12px;
  font-size: 13px;
  color: var(--mem-ink);
}
.memory-strip strong {
  font-size: 12px;
  margin-right: 6px;
}
h2 {
  font-size: 19px;
  line-height: 1.48;
  margin: 4px 0 14px;
  letter-spacing: -0.2px;
}
.proposal-box {
  background: var(--accent-soft);
  border-left: 4px solid var(--accent-primary);
  border-radius: 0 var(--radius-md) var(--radius-md) 0;
  padding: 11px 14px;
  margin: 0 0 14px;
  font-size: 14.5px;
}
.section-label {
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.03em;
  color: var(--ink-muted);
  margin: 14px 0 6px;
}
.options-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin: 8px 0 14px;
}
.opt-card {
  display: block;
  width: 100%;
  text-align: left;
  padding: 13px 14px;
  border-radius: var(--radius-md);
  border: 1.5px solid var(--border-subtle);
  background: var(--surface-card);
  font-weight: 400;
}
.opt-card[aria-pressed="true"] {
  border-color: var(--accent-primary);
  background: var(--accent-soft);
  box-shadow: 0 0 0 1px var(--accent-primary);
}
.opt-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.opt-title {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 15.5px;
  font-weight: 700;
  color: var(--ink-primary);
}
.opt-radio {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  border-radius: 999px;
  border: 2px solid var(--border-strong);
  flex-shrink: 0;
  font-size: 11px;
  color: #fff;
}
.opt-card[aria-pressed="true"] .opt-radio {
  background: var(--accent-primary);
  border-color: var(--accent-primary);
}
.opt-effect {
  margin-top: 6px;
  padding-left: 26px;
  font-size: 13.5px;
  color: var(--ink-secondary);
}
.opt-preview {
  margin: 8px 0 0 26px;
  padding: 9px 11px;
  border-radius: var(--radius-sm);
  background: var(--surface-card);
  border: 1px solid var(--border-subtle);
  font-size: 13px;
  line-height: 1.55;
  white-space: pre-wrap;
  color: var(--ink-primary);
}
.scope-grid {
  display: grid;
  gap: 8px;
  margin: 12px 0;
}
.scope-exec {
  background: var(--exec-bg);
  border: 1px solid var(--exec-border);
  border-radius: var(--radius-md);
  padding: 11px 13px;
  font-size: 14px;
}
.scope-guard {
  background: var(--guard-bg);
  border: 1px solid var(--guard-border);
  border-radius: var(--radius-md);
  padding: 11px 13px;
  font-size: 13.5px;
  color: var(--guard-ink);
}
.scope-title {
  font-size: 12px;
  font-weight: 700;
  margin-bottom: 4px;
}
.scope-list {
  margin: 0;
  padding-left: 18px;
}
.scope-list li {
  margin: 2px 0;
}
.steer-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 12px;
}
.steer-label {
  font-size: 13px;
  font-weight: 600;
  color: var(--ink-secondary);
}
.wide-toggle {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 10px;
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  font-size: 13.5px;
  color: var(--ink-secondary);
  cursor: pointer;
}
.wide-toggle.active {
  background: var(--warn-bg);
  color: var(--warn-ink);
  border: 1px solid var(--warn-border);
}
.wide-toggle input {
  width: 18px;
  height: 18px;
  margin: 0;
  accent-color: var(--accent-primary);
}
.wide-preview {
  margin-top: 6px;
  padding: 9px 12px;
  border-radius: var(--radius-sm);
  background: var(--warn-bg);
  border: 1px solid var(--warn-border);
  color: var(--warn-ink);
  font-size: 13px;
  line-height: 1.55;
}
.wide-preview div + div {
  margin-top: 3px;
}
.prior-ref {
  padding: 9px 12px;
  margin: 8px 0 12px;
  border-radius: var(--radius-sm);
  background: var(--mem-bg);
  border: 1px solid var(--mem-border);
  color: var(--mem-ink);
  font-size: 13px;
}
.primary {
  width: 100%;
  margin-top: 12px;
  background: var(--accent-primary);
  border-color: var(--accent-primary);
  color: #fff;
  font-size: 16px;
  padding: 13px 16px;
  min-height: 48px;
}
.primary:hover:not(:disabled) {
  background: var(--accent-hover);
  border-color: var(--accent-hover);
}
.subactions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px dashed var(--border-subtle);
}
.subactions button {
  flex: 1 1 auto;
  min-height: 40px;
  padding: 7px 11px;
  font-size: 13px;
  font-weight: 600;
  color: var(--ink-secondary);
  background: var(--surface-subtle);
  border-color: var(--border-subtle);
}
.subactions button[data-action="cancel"] {
  color: var(--danger-ink);
}
.provenance {
  margin-top: 16px;
  padding-top: 14px;
  border-top: 1px solid var(--border-subtle);
}
.provenance.top-first {
  margin-top: 0;
  margin-bottom: 14px;
  padding-top: 0;
  padding-bottom: 14px;
  border-top: none;
  border-bottom: 1px solid var(--border-subtle);
}
.fact-card {
  margin: 8px 0;
  padding: 10px 13px;
  background: var(--fact-bg);
  border-left: 3px solid var(--fact-border);
  border-radius: 0 var(--radius-sm) var(--radius-sm) 0;
}
.fact-quote {
  white-space: pre-wrap;
  font-size: 14px;
}
.fact-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 5px;
  font-size: 12.5px;
  color: var(--ink-muted);
}
.diff-note {
  margin: 10px 0 0;
  font-size: 14px;
  color: var(--ink-secondary);
}
.assumption-box {
  margin-top: 10px;
  padding: 9px 12px;
  border-radius: var(--radius-sm);
  background: var(--warn-bg);
  border: 1px solid var(--warn-border);
  color: var(--warn-ink);
  font-size: 13.5px;
}
.extra-note {
  margin-top: 8px;
  font-size: 13px;
  color: var(--ink-muted);
}
.status-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 13px;
  border-radius: var(--radius-md);
  margin: 10px 0 12px;
  font-size: 13.5px;
  font-weight: 600;
  background: var(--surface-subtle);
  border: 1px solid var(--border-subtle);
}
.status-banner.ok {
  background: var(--accent-soft);
  border-color: var(--accent-border);
  color: var(--accent-hover);
}
.status-banner.warn {
  background: var(--warn-bg);
  border-color: var(--warn-border);
  color: var(--warn-ink);
}
.status-banner.danger {
  background: var(--danger-bg);
  border-color: var(--danger-border);
  color: var(--danger-ink);
}
.decision-summary {
  padding: 10px 13px;
  border-radius: var(--radius-sm);
  background: var(--surface-subtle);
  border: 1px solid var(--border-subtle);
  margin: 8px 0 12px;
  font-size: 13.5px;
}
.result-box {
  margin-top: 10px;
  padding: 13px 14px;
  border-radius: var(--radius-md);
  background: var(--surface-subtle);
  border: 1px solid var(--border-subtle);
  font-size: 14px;
}
.patch-box {
  margin-top: 10px;
  padding: 11px 13px;
  border-radius: var(--radius-sm);
  background: var(--surface-card);
  border: 1px solid var(--border-strong);
}
.patch-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
}
.patch-head button {
  min-height: 44px;
  padding: 6px 12px;
  font-size: 13px;
}
.patch-body {
  margin: 0;
  white-space: pre-wrap;
  word-break: break-word;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 13px;
}
.empty-state {
  text-align: center;
  padding: 36px 16px;
  color: var(--ink-muted);
  font-size: 14.5px;
}
.card-hint {
  margin-top: 8px;
  font-size: 13px;
  font-weight: 600;
  color: var(--danger-ink);
}
`;
