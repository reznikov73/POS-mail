/** Keyboard shortcuts cheat-sheet modal (`?`). */

const SHORTCUTS: Array<[string, string]> = [
  ["Ctrl + K", "Командная палитра: быстрые команды, папки и настройки"],
  ["/", "Перейти к поиску (поддерживает from: и has:attach)"],
  ["j / k  или  ↓ / ↑", "Следующее / предыдущее письмо в списке"],
  ["Enter", "Открыть выбранное письмо"],
  ["Средняя кнопка мыши", "Открыть письмо в отдельном окне"],
  ["r / a / f", "Ответить / Ответить всем / Переслать"],
  ["e", "Пометить прочитанным / непрочитанным"],
  ["s", "Поставить / снять звезду"],
  ["Delete", "Удалить в корзину"],
  ["u", "Проверить почту во всех ящиках"],
  ["?", "Показать / скрыть эту шпаргалку"],
  ["Esc", "Закрыть окно, меню или палитру"],
];

let overlay: HTMLDivElement | null = null;

function ensureOverlay(): HTMLDivElement {
  if (overlay) return overlay;
  const el = document.createElement("div");
  el.id = "shortcuts-overlay";
  el.className = "cmd-overlay hidden";
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-label", "Горячие клавиши");
  el.innerHTML = `
    <div class="cmd-dialog shortcuts-dialog">
      <div class="shortcuts-head">
        <strong>Горячие клавиши</strong>
        <button type="button" class="dlg-x" data-sc-close title="Закрыть (Esc)">✕</button>
      </div>
      <div class="shortcuts-grid">
        ${SHORTCUTS.map(
          ([k, desc]) =>
            `<div class="sc-row"><kbd class="sc-key">${k}</kbd><span class="sc-desc">${desc}</span></div>`,
        ).join("")}
      </div>
    </div>
  `;
  el.addEventListener("mousedown", (e) => {
    if (e.target === el) closeShortcutsHelp();
  });
  el.querySelector("[data-sc-close]")?.addEventListener("click", closeShortcutsHelp);
  document.body.appendChild(el);
  overlay = el;
  return el;
}

export function isShortcutsHelpOpen(): boolean {
  return Boolean(overlay && !overlay.classList.contains("hidden"));
}

export function openShortcutsHelp(): void {
  ensureOverlay().classList.remove("hidden");
}

export function closeShortcutsHelp(): void {
  overlay?.classList.add("hidden");
}

export function toggleShortcutsHelp(): void {
  if (isShortcutsHelpOpen()) closeShortcutsHelp();
  else openShortcutsHelp();
}
