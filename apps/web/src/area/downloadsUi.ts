import { formatPackSize } from "../adapter/packSize";
import { t } from "../i18n/en";
import type { AreaDownloads, DownloadableArea, DownloadedArea } from "../offline/areaDownloads";
import { backHeader, phoneShell, type FrameOpts } from "../screens/shell";
import { esc } from "../ui/html";
import { downloadErrorText, extractDownloadErrorCode } from "./downloadErrors";

/** Feature flag for the stubbed "save nearby areas" option (Sean product decision; disabled). */
export const ENABLE_SAVE_NEARBY_STUB = false;

export interface CatalogDownloadItem extends DownloadableArea {
  readonly bytes?: number;
}

export interface DownloadProgressItem {
  readonly areaId: string;
  readonly areaName: string;
  readonly percent: number;
}

export interface DownloadErrorItem {
  readonly areaId: string;
  readonly areaName: string;
  readonly message: string;
  readonly retryable?: boolean;
}

export interface DownloadedAreasScreenState {
  readonly backHref: string;
  readonly downloaded: readonly DownloadedArea[];
  readonly totalBytes: number;
  readonly activeAreaId?: string;
  readonly directionsActive: boolean;
  readonly catalog: readonly CatalogDownloadItem[];
  readonly catalogOpen: boolean;
  readonly inProgress: readonly DownloadProgressItem[];
  readonly doneAreaName?: string;
  readonly error?: DownloadErrorItem;
  readonly showSaveNearbyStub?: boolean;
}

const MONTHS_UTC = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/** Format an ISO timestamp as a deterministic UTC date string, e.g. "Jun 1, 2026". */
export function formatDataDate(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  const d = new Date(ms);
  return `${MONTHS_UTC[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
}

export function formatDownloadsTotal(count: number, totalBytes: number): string {
  const total = formatPackSize(totalBytes) || "0 B";
  if (count === 1) {
    return t("area.downloads.totalOne", { total });
  }
  return t("area.downloads.totalMany", { n: count, total });
}

export function downloadedAreasBodyHtml(state: DownloadedAreasScreenState): string {
  const downloadedIds = new Set(state.downloaded.map((d) => d.areaId));
  const inProgressIds = new Set(state.inProgress.map((p) => p.areaId));
  const availableCatalog = state.catalog
    .filter((item) => !downloadedIds.has(item.areaId) && !inProgressIds.has(item.areaId))
    .sort((a, b) => a.name.localeCompare(b.name, "en") || (a.areaId < b.areaId ? -1 : a.areaId > b.areaId ? 1 : 0));

  const totalLine = formatDownloadsTotal(state.downloaded.length, state.totalBytes);

  const doneHtml = state.doneAreaName
    ? `<div class="download-status download-done" role="status" data-download-done>${esc(
        t("area.downloads.done", { areaName: state.doneAreaName }),
      )}</div>`
    : "";

  const errorHtml = state.error
    ? `<div class="download-status download-error" role="alert" data-download-error data-error-area="${esc(state.error.areaId)}"><p>${esc(
        state.error.message,
      )}</p>${
        state.error.retryable === false
          ? ""
          : `<button type="button" class="area-button" data-retry-download="${esc(state.error.areaId)}">${esc(
              t("area.downloads.tryAgain"),
            )}</button>`
      }</div>`
    : "";

  const progressHtml = state.inProgress
    .map(
      (item) => `<div class="download-progress-card" role="status" data-download-progress="${esc(item.areaId)}"><div class="download-progress-main">${esc(
        t("area.downloads.progress", { areaName: item.areaName, percent: item.percent }),
      )}</div><p class="download-progress-sub">${esc(t("area.downloads.keepOpen"))}</p><div class="download-progress-actions"><button type="button" class="area-button" data-cancel-download="${esc(
        item.areaId,
      )}">${esc(t("area.delete.cancel"))}</button></div></div>`,
    )
    .join("");

  const rowsHtml = state.downloaded
    .map((entry) => {
      const isActive = entry.areaId === state.activeAreaId;
      const blockedByDirections = isActive && state.directionsActive;
      const rowTitle = t("area.downloads.row", {
        areaName: entry.name,
        size: formatPackSize(entry.bytes),
      });
      const dataDate = t("area.downloads.dataFrom", { date: formatDataDate(entry.builtAt) });
      const blockedId = `delete-blocked-${entry.areaId}`;
      return `<article class="download-row${isActive ? " download-row-active" : ""}" data-downloaded-row="${esc(entry.areaId)}"><div class="download-row-info"><div class="download-row-title">${esc(
        rowTitle,
      )}${isActive ? ` <span class="area-in-use-tag" data-area-in-use>${esc(t("area.downloads.inUse"))}</span>` : ""}</div><div class="download-row-sub" data-area-data-date>${esc(
        dataDate,
      )}</div>${
        blockedByDirections
          ? `<p class="download-delete-blocked" id="${esc(blockedId)}" data-delete-blocked="${esc(entry.areaId)}">${esc(
              t("area.delete.directionsActive"),
            )}</p>`
          : ""
      }</div><div class="download-row-actions"><button type="button" class="area-button area-delete-btn" data-delete-area="${esc(
        entry.areaId,
      )}"${
        blockedByDirections ? ` disabled aria-disabled="true" aria-describedby="${esc(blockedId)}"` : ""
      }>${esc(t("area.delete.action"))}</button></div></article>`;
    })
    .join("");

  const catalogListHtml = availableCatalog
    .map((item) => {
      const label =
        item.bytes != null && item.bytes > 0
          ? t("area.downloads.row", { areaName: item.name, size: formatPackSize(item.bytes) })
          : item.name;
      return `<button type="button" class="area-option download-catalog-item" data-start-download="${esc(
        item.areaId,
      )}"><span class="area-option-name">${esc(label)}</span></button>`;
    })
    .join("");

  const saveNearbyStubHtml =
    (state.showSaveNearbyStub ?? ENABLE_SAVE_NEARBY_STUB)
      ? `<label class="download-stub-row" data-save-nearby-stub aria-disabled="true"><input type="checkbox" disabled aria-disabled="true" /><span>${esc(
          t("area.downloads.saveNearbyStub"),
        )}</span></label>`
      : "";

  return `<div class="body area-downloads-body" data-downloads-screen><h1 class="h-status page-title-tight">${esc(
    t("area.downloads.title"),
  )}</h1><p class="downloads-total" data-downloads-total>${esc(
    totalLine,
  )}</p>${doneHtml}${errorHtml}${progressHtml}<div class="downloads-list" data-downloaded-list>${rowsHtml}</div><div class="downloads-catalog-section"><button type="button" class="area-button area-primary" data-toggle-catalog aria-expanded="${
    state.catalogOpen ? "true" : "false"
  }">${esc(t("area.downloads.downloadAnother"))}</button><div class="downloads-catalog-list" data-downloads-catalog${
    state.catalogOpen ? "" : " hidden"
  }>${catalogListHtml}</div></div>${saveNearbyStubHtml}<div class="spacer"></div></div>`;
}

export function downloadedAreasScreen(frame: FrameOpts, state: DownloadedAreasScreenState): string {
  return phoneShell({
    frame,
    top: backHeader(state.backHref, frame),
    body: downloadedAreasBodyHtml(state),
  });
}

export interface DeleteAreaDialogOpts {
  readonly areaName: string;
  readonly isActive: boolean;
  readonly isOnlyArea: boolean;
  readonly opener?: HTMLElement | null;
  readonly onConfirm: () => void | Promise<void>;
  readonly onCancel?: () => void;
}

export interface DeleteAreaDialogHandle {
  close: () => void;
}

/**
 * Open the destructive delete confirmation alertdialog.
 * - `role="alertdialog"`, labelled and described.
 * - Cancel is the default button and receives initial focus.
 * - Focus trap cycles Tab / Shift+Tab inside the dialog.
 * - Escape triggers Cancel without deleting.
 */
export function openDeleteAreaDialog(
  host: HTMLElement,
  opts: DeleteAreaDialogOpts,
): DeleteAreaDialogHandle {
  host.querySelector("[data-delete-scrim]")?.remove();

  const scrim = document.createElement("div");
  scrim.className = "area-delete-scrim";
  scrim.setAttribute("data-delete-scrim", "1");
  scrim.innerHTML = `<div class="area-delete-dialog" role="alertdialog" aria-modal="true" aria-labelledby="area-delete-title" aria-describedby="area-delete-body" data-delete-dialog><h2 id="area-delete-title" class="area-delete-title">${esc(
    t("area.delete.confirmTitle", { areaName: opts.areaName }),
  )}</h2><div id="area-delete-body" class="area-delete-body"><p>${esc(t("area.delete.confirmBody"))}${
    opts.isActive ? `</p><p data-delete-active-line>${esc(t("area.delete.confirmActive"))}` : ""
  }${
    opts.isOnlyArea ? `</p><p data-delete-only-line>${esc(t("area.delete.confirmOnly"))}` : ""
  }</p></div><div class="area-delete-actions"><button type="button" class="area-button area-primary" data-delete-cancel>${esc(
    t("area.delete.cancel"),
  )}</button><button type="button" class="area-button area-destructive" data-delete-confirm>${esc(
    t("area.delete.action"),
  )}</button></div></div>`;

  host.appendChild(scrim);

  const cancelBtn = scrim.querySelector<HTMLButtonElement>("[data-delete-cancel]")!;
  const confirmBtn = scrim.querySelector<HTMLButtonElement>("[data-delete-confirm]")!;
  const focusables = [cancelBtn, confirmBtn];

  let closed = false;
  const close = (restoreFocus = true) => {
    if (closed) return;
    closed = true;
    document.removeEventListener("keydown", onKeyDown, true);
    scrim.remove();
    if (restoreFocus) opts.opener?.focus?.();
  };

  const handleCancel = () => {
    close(true);
    opts.onCancel?.();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      handleCancel();
      return;
    }
    if (event.key === "Tab") {
      event.preventDefault();
      const idx = focusables.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.shiftKey
        ? focusables[(idx <= 0 ? focusables.length : idx) - 1]!
        : focusables[(idx + 1) % focusables.length]!;
      next.focus();
    }
  };

  cancelBtn.addEventListener("click", handleCancel);
  confirmBtn.addEventListener("click", () => {
    close(false);
    void opts.onConfirm();
  });
  document.addEventListener("keydown", onKeyDown, true);

  // Cancel is the default action and receives initial focus.
  cancelBtn.focus();

  return { close: () => close(true) };
}

export function deletedActiveNoticeText(areaName: string, remainingCount: number): string {
  return remainingCount > 0
    ? t("area.delete.deletedActiveNotice", { areaName })
    : t("area.delete.deletedLastNotice", { areaName });
}

export interface DownloadSessionOpts {
  readonly downloads: AreaDownloads;
  readonly catalog: readonly CatalogDownloadItem[];
  readonly initialDownloaded?: readonly DownloadedArea[];
  readonly initialTotalBytes?: number;
  readonly initialCatalogOpen?: boolean;
  readonly onAfterDownload?: (area: DownloadedArea) => void | Promise<void>;
  readonly onAfterRemove?: (areaId: string, wasActive: boolean) => void | Promise<void>;
  readonly onActiveDeleted?: (noticeText: string, remainingCount: number) => void;
}

export interface DownloadSession {
  catalogOpen: boolean;
  doneAreaName?: string;
  errorState?: DownloadErrorItem;
  downloaded: DownloadedArea[];
  totalBytes: number;
  readonly inProgress: Map<string, { areaName: string; percent: number; controller: AbortController }>;
  subscribe: (listener: (progressAreaId?: string) => void) => () => void;
  notify: (progressAreaId?: string) => void;
  refresh: () => Promise<void>;
  startDownload: (areaId: string) => Promise<void>;
  removeArea: (areaId: string, areaName: string, isActiveHint: boolean) => Promise<{ removed: boolean; wasActive: boolean }>;
  cancelDownload: (areaId: string) => void;
  abortAll: () => void;
  snapshotInProgress: () => DownloadProgressItem[];
}

export function createDownloadSession(opts: DownloadSessionOpts): DownloadSession {
  const listeners = new Set<(progressAreaId?: string) => void>();
  const inProgress = new Map<string, { areaName: string; percent: number; controller: AbortController }>();

  const session: DownloadSession = {
    catalogOpen: opts.initialCatalogOpen ?? false,
    doneAreaName: undefined,
    errorState: undefined,
    downloaded: opts.initialDownloaded ? [...opts.initialDownloaded] : [],
    totalBytes: opts.initialTotalBytes ?? 0,
    inProgress,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    notify(progressAreaId?: string) {
      for (const listener of [...listeners]) {
        listener(progressAreaId);
      }
    },
    async refresh() {
      try {
        const list = await opts.downloads.list();
        let total = 0;
        for (const entry of list) total += entry.bytes;
        session.downloaded = list;
        session.totalBytes = total;
        if (session.errorState?.retryable === false && session.errorState.areaId === "") {
          session.errorState = undefined;
        }
      } catch {
        session.errorState = {
          areaId: "",
          areaName: "",
          message: t("area.downloads.failed"),
          retryable: false,
        };
      }
      session.notify();
    },
    async startDownload(areaId: string) {
      if (inProgress.has(areaId)) return;
      const item = opts.catalog.find((c) => c.areaId === areaId);
      if (!item) return;

      const controller = new AbortController();
      inProgress.set(areaId, { areaName: item.name, percent: 0, controller });
      session.doneAreaName = undefined;
      if (session.errorState?.areaId === areaId) session.errorState = undefined;
      session.notify();

      try {
        const saved = await opts.downloads.download(
          { areaId: item.areaId, name: item.name, dir: item.dir, ...(item.lineage !== undefined ? { lineage: item.lineage } : {}) },
          {
            signal: controller.signal,
            onProgress: (doneBytes, total) => {
              const current = inProgress.get(areaId);
              if (!current) return;
              const pct = total > 0 ? Math.min(100, Math.max(0, Math.round((doneBytes / total) * 100))) : 0;
              if (pct !== current.percent) {
                current.percent = pct;
                session.notify(areaId);
              }
            },
          },
        );
        inProgress.delete(areaId);
        session.doneAreaName = saved.name;
        session.errorState = undefined;
        await session.refresh();
        await opts.onAfterDownload?.(saved);
      } catch (err) {
        inProgress.delete(areaId);
        const code = extractDownloadErrorCode(err);
        const message = downloadErrorText(code, { areaName: item.name, bytes: item.bytes });
        if (message !== null) {
          session.errorState = { areaId: item.areaId, areaName: item.name, message, retryable: true };
        } else if (session.errorState?.areaId === areaId) {
          session.errorState = undefined;
        }
        await session.refresh();
      }
    },
    async removeArea(areaId: string, areaName: string, isActiveHint: boolean) {
      try {
        const result = await opts.downloads.remove(areaId);
        const wasActive = result.removed && (result.wasActive || isActiveHint);
        await opts.onAfterRemove?.(areaId, wasActive);
        if (wasActive) {
          let remainingCount = 0;
          try {
            const remaining = await opts.downloads.list();
            remainingCount = remaining.length;
            let total = 0;
            for (const entry of remaining) total += entry.bytes;
            session.downloaded = remaining;
            session.totalBytes = total;
          } catch {
            remainingCount = Math.max(0, session.downloaded.length - 1);
          }
          session.notify();
          const notice = deletedActiveNoticeText(areaName, remainingCount);
          opts.onActiveDeleted?.(notice, remainingCount);
        } else {
          await session.refresh();
        }
        return { removed: result.removed, wasActive };
      } catch {
        session.errorState = {
          areaId,
          areaName,
          message: t("area.downloads.failed"),
          retryable: false,
        };
        await session.refresh();
        return { removed: false, wasActive: false };
      }
    },
    cancelDownload(areaId: string) {
      const entry = inProgress.get(areaId);
      if (!entry) return;
      entry.controller.abort();
    },
    abortAll() {
      for (const entry of inProgress.values()) {
        entry.controller.abort();
      }
      inProgress.clear();
    },
    snapshotInProgress() {
      return [...inProgress.entries()].map(([areaId, p]) => ({
        areaId,
        areaName: p.areaName,
        percent: p.percent,
      }));
    },
  };

  return session;
}

export interface DownloadManagerControllerOpts {
  readonly host: HTMLElement;
  readonly frame: FrameOpts;
  readonly backHref: string;
  readonly downloads: AreaDownloads;
  readonly catalog: readonly CatalogDownloadItem[];
  readonly activeAreaId: () => string | undefined;
  readonly isDirectionsRunning: () => boolean;
  readonly initialDownloaded?: readonly DownloadedArea[];
  readonly initialTotalBytes?: number;
  readonly session?: DownloadSession;
  readonly showSaveNearbyStub?: boolean;
  readonly onActiveDeleted?: (noticeText: string, remainingCount: number) => void;
  readonly onAfterRemove?: (areaId: string, wasActive: boolean) => void | Promise<void>;
  readonly onAfterDownload?: (area: DownloadedArea) => void | Promise<void>;
}

export interface DownloadManagerHandle {
  refresh: () => Promise<void>;
  startDownload: (areaId: string) => Promise<void>;
  cancelDownload: (areaId: string) => void;
  destroy: () => void;
}

/**
 * Stateful controller that mounts and manages the Download Manager UI inside `host`.
 * - Never lists an area as downloaded until `downloads.download()` resolves.
 * - Keeps previous pack and totals unchanged on failure/cancel/bad signature.
 * - Maps every `AreaDownloadErrorCode` to its Lawyer-cleared string (and none for `aborted`).
 * - Blocks delete of the active area while directions are running.
 */
export function mountDownloadManager(opts: DownloadManagerControllerOpts): DownloadManagerHandle {
  let destroyed = false;
  let activeDialog: DeleteAreaDialogHandle | null = null;

  const session =
    opts.session ??
    createDownloadSession({
      downloads: opts.downloads,
      catalog: opts.catalog,
      initialDownloaded: opts.initialDownloaded,
      initialTotalBytes: opts.initialTotalBytes,
      onAfterDownload: opts.onAfterDownload,
      onAfterRemove: opts.onAfterRemove,
      onActiveDeleted: opts.onActiveDeleted,
    });

  function renderView() {
    if (destroyed) return;
    const screenSlot = opts.host.querySelector<HTMLElement>("[data-downloads-screen]");
    const state: DownloadedAreasScreenState = {
      backHref: opts.backHref,
      downloaded: session.downloaded,
      totalBytes: session.totalBytes,
      activeAreaId: opts.activeAreaId(),
      directionsActive: opts.isDirectionsRunning(),
      catalog: opts.catalog,
      catalogOpen: session.catalogOpen,
      inProgress: session.snapshotInProgress(),
      doneAreaName: session.doneAreaName,
      error: session.errorState,
      showSaveNearbyStub: opts.showSaveNearbyStub,
    };
    if (screenSlot) {
      screenSlot.outerHTML = downloadedAreasBodyHtml(state);
    } else {
      opts.host.innerHTML = downloadedAreasScreen(opts.frame, state);
    }
  }

  const unsubscribe = session.subscribe((progressAreaId) => {
    if (destroyed) return;
    if (progressAreaId) {
      const current = session.inProgress.get(progressAreaId);
      const progressMain = opts.host.querySelector<HTMLElement>(
        `[data-download-progress="${progressAreaId}"] .download-progress-main`,
      );
      if (current && progressMain) {
        progressMain.textContent = t("area.downloads.progress", {
          areaName: current.areaName,
          percent: current.percent,
        });
        return;
      }
    }
    renderView();
  });

  async function refresh() {
    if (destroyed) return;
    await session.refresh();
  }

  async function startDownload(areaId: string) {
    if (destroyed) return;
    await session.startDownload(areaId);
  }

  function cancelDownload(areaId: string) {
    session.cancelDownload(areaId);
  }

  const onClick = (event: Event) => {
    const target = (event.target as HTMLElement | null)?.closest<HTMLElement>(
      "[data-toggle-catalog], [data-start-download], [data-retry-download], [data-cancel-download], [data-delete-area]",
    );
    if (!target || destroyed) return;

    if (target.hasAttribute("data-toggle-catalog")) {
      session.catalogOpen = !session.catalogOpen;
      renderView();
      return;
    }

    const startId = target.dataset.startDownload ?? target.dataset.retryDownload;
    if (startId) {
      void startDownload(startId);
      return;
    }

    const cancelId = target.dataset.cancelDownload;
    if (cancelId) {
      cancelDownload(cancelId);
      return;
    }

    const deleteId = target.dataset.deleteArea;
    if (deleteId) {
      const entry = session.downloaded.find((d) => d.areaId === deleteId);
      if (!entry) return;
      const isActive = entry.areaId === opts.activeAreaId();
      if (isActive && opts.isDirectionsRunning()) return;
      activeDialog = openDeleteAreaDialog(opts.host, {
        areaName: entry.name,
        isActive,
        isOnlyArea: session.downloaded.length === 1,
        opener: target,
        onConfirm: async () => {
          activeDialog = null;
          const res = await session.removeArea(entry.areaId, entry.name, isActive);
          if (destroyed) return;
          if (!res.wasActive) {
            const focusTarget = res.removed
              ? "[data-delete-area], [data-downloads-total]"
              : "[data-downloads-total], h1";
            opts.host.querySelector<HTMLElement>(focusTarget)?.focus?.();
          }
        },
        onCancel: () => {
          activeDialog = null;
        },
      });
    }
  };

  opts.host.addEventListener("click", onClick);

  return {
    refresh,
    startDownload,
    cancelDownload,
    destroy() {
      destroyed = true;
      unsubscribe();
      opts.host.removeEventListener("click", onClick);
      activeDialog?.close();
      activeDialog = null;
    },
  };
}
