/** Reusable Ctrl+K Command Palette overlay for POS Mail. */

export interface PaletteCommand {
  id: string;
  label: string;
  group: string;
  keywords?: string;
  hint?: string;
  run: () => void;
}

let overlay: HTMLDivElement | null = null;
let input: HTMLInputElement | null = null;
let listEl: HTMLDivElement | null = null;
let getCommands: (() => PaletteCommand[]) | null = null;
let filtered: PaletteCommand[] = [];
let activeIdx = 0;

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderList(): void {
  if (!listEl) return;
  const q = (input?.value ?? "").trim().toLowerCase();
  const all = getCommands ? getCommands() : [];
  filtered = q
    ? all.filter((c) => {
        const hay = `${c.label} ${c.group} ${c.keywords ?? ""}`.toLowerCase();
        return q.split(/\s+/).every((w) => hay.includes(w));
      })
    : all;
  if (activeIdx >= filtered.length) activeIdx = Math.max(0, filtered.length - 1);
  if (filtered.length === 0) {
    listEl.innerHTML = '<div class="cmd-empty">Ничего не найдено</div>';
    return;
  }
  let html = "";
  let lastGroup = "";
  filtered.forEach((c, i) => {
    if (!q && c.group !== lastGroup) {
      lastGroup = c.group;
      html += `<div class="cmd-group">${esc(c.group)}</div>`;
    }
    html += `<button type="button" class="cmd-item${i === activeIdx ? " active" : ""}" data-cmd-idx="${i}">
      <span class="cmd-label">${esc(c.label)}</span>
      ${c.hint ? `<span class="cmd-hint">${esc(c.hint)}</span>` : ""}
    </button>`;
  });
  listEl.innerHTML = html;
  listEl.querySelector<HTMLElement>(".cmd-item.active")?.scrollIntoView({ block: "nearest" });
}

function ensureDom(): void {
  if (overlay) return;
  const el = document.createElement("div");
  el.id = "command-palette-overlay";
  el.className = "cmd-overlay hidden";
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-label", "Командная палитра");
  el.innerHTML = `
    <div class="cmd-dialog">
      <div class="cmd-in">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
        <input id="cmd-query" type="text" placeholder="Команда, папка, настройка или поиск…" autocomplete="off" />
        <kbd>Esc</kbd>
      </div>
      <div id="cmd-list" class="cmd-list"></div>
      <div class="cmd-foot">
        <span><kbd>↑</kbd> <kbd>↓</kbd> выбор</span>
        <span><kbd>Enter</kbd> выполнить</span>
        <span><kbd>Esc</kbd> закрыть</span>
      </div>
    </div>
  `;
  el.addEventListener("mousedown", (e) => {
    if (e.target === el) closeCommandPalette();
  });
  document.body.appendChild(el);
  overlay = el;
  input = el.querySelector<HTMLInputElement>("#cmd-query");
  listEl = el.querySelector<HTMLDivElement>("#cmd-list");

  input?.addEventListener("input", () => {
    activeIdx = 0;
    renderList();
  });
  input?.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (filtered.length > 0) {
        activeIdx = Math.min(filtered.length - 1, activeIdx + 1);
        renderList();
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (filtered.length > 0) {
        activeIdx = Math.max(0, activeIdx - 1);
        renderList();
      }
    } else if (e.key === "Enter") {
      e.preventDefault();
      const cmd = filtered[activeIdx];
      if (cmd) {
        closeCommandPalette();
        cmd.run();
      }
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeCommandPalette();
    }
  });
  listEl?.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>("[data-cmd-idx]");
    if (!btn) return;
    const cmd = filtered[Number(btn.dataset.cmdIdx)];
    if (cmd) {
      closeCommandPalette();
      cmd.run();
    }
  });
}

export function initCommandPalette(provider: () => PaletteCommand[]): void {
  getCommands = provider;
  ensureDom();
}

export function isCommandPaletteOpen(): boolean {
  return Boolean(overlay && !overlay.classList.contains("hidden"));
}

export function openCommandPalette(): void {
  ensureDom();
  if (!overlay || !input) return;
  input.value = "";
  activeIdx = 0;
  renderList();
  overlay.classList.remove("hidden");
  input.focus();
}

export function closeCommandPalette(): void {
  overlay?.classList.add("hidden");
}

export function toggleCommandPalette(): void {
  if (isCommandPaletteOpen()) closeCommandPalette();
  else openCommandPalette();
}
