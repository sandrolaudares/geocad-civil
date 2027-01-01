const COMPACT_QUERY = "(max-width: 980px), (max-height: 540px)";

export function isCompactLayout(): boolean {
  return window.matchMedia(COMPACT_QUERY).matches;
}

function app(): HTMLElement {
  return document.getElementById("app")!;
}

function setOpen(flag: "menu-open" | "tools-open" | "panel-open" | "status-open", on: boolean): void {
  app().classList.toggle(flag, on);
  if (flag === "menu-open") {
    document.getElementById("btn-menu")?.setAttribute("aria-expanded", on ? "true" : "false");
  }
  syncBackdrop();
}

function anySheetOpen(): boolean {
  const el = app();
  return el.classList.contains("menu-open") || el.classList.contains("tools-open") || el.classList.contains("panel-open");
}

function syncBackdrop(): void {
  const backdrop = document.getElementById("sheet-backdrop");
  if (!backdrop) return;
  backdrop.hidden = !isCompactLayout() || !anySheetOpen();
}

export function closeCompactSheets(): void {
  setOpen("menu-open", false);
  setOpen("tools-open", false);
  setOpen("panel-open", false);
}

export function syncDockTool(tool: string): void {
  document.querySelectorAll<HTMLButtonElement>("#dock [data-dock-tool]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.dockTool === tool);
  });
}

export function syncFinishButton(visible: boolean): void {
  const btn = document.getElementById("btn-finish");
  if (btn) btn.hidden = !visible;
}

export function bindShell(hooks: {
  setTool: (tool: string) => void;
  fit: () => void;
  finish: () => void;
  resize: () => void;
}): void {
  const mq = window.matchMedia(COMPACT_QUERY);
  const syncMode = () => {
    app().classList.toggle("compact", mq.matches);
    if (!mq.matches) {
      closeCompactSheets();
      app().classList.remove("status-open");
    }
    syncBackdrop();
    hooks.resize();
  };
  mq.addEventListener("change", syncMode);
  syncMode();

  document.getElementById("btn-menu")?.addEventListener("click", () => {
    const open = !app().classList.contains("menu-open");
    closeCompactSheets();
    setOpen("menu-open", open);
  });
  document.getElementById("btn-palette")?.addEventListener("click", () => {
    const open = !app().classList.contains("tools-open");
    closeCompactSheets();
    setOpen("tools-open", open);
  });
  document.getElementById("btn-palette-close")?.addEventListener("click", () => setOpen("tools-open", false));
  document.getElementById("btn-panel")?.addEventListener("click", () => {
    const open = !app().classList.contains("panel-open");
    closeCompactSheets();
    setOpen("panel-open", open);
  });
  document.getElementById("btn-panel-close")?.addEventListener("click", () => setOpen("panel-open", false));
  document.getElementById("btn-status-more")?.addEventListener("click", () => {
    app().classList.toggle("status-open");
    hooks.resize();
  });
  document.getElementById("btn-dock-fit")?.addEventListener("click", () => hooks.fit());
  document.getElementById("btn-finish")?.addEventListener("click", () => hooks.finish());
  document.getElementById("sheet-backdrop")?.addEventListener("click", () => closeCompactSheets());

  document.querySelectorAll<HTMLButtonElement>("#dock [data-dock-tool]").forEach((btn) => {
    btn.addEventListener("click", () => {
      hooks.setTool(btn.dataset.dockTool || "select");
      closeCompactSheets();
    });
  });

  document.getElementById("tools")?.addEventListener("click", (ev) => {
    const btn = (ev.target as HTMLElement).closest("button");
    if (!btn || !isCompactLayout()) return;
    if (btn.id === "btn-palette-close") return;
    window.setTimeout(() => setOpen("tools-open", false), 0);
  });

  document.getElementById("top-actions")?.addEventListener("click", () => {
    if (isCompactLayout()) setOpen("menu-open", false);
  });

  window.visualViewport?.addEventListener("resize", () => hooks.resize());
}
