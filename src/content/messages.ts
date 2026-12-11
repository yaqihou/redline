// Messages from the content script to the service worker.

export type BgMessage =
  | { type: 'download'; filename: string; content: string; mime: string }
  | { type: 'state'; on: boolean; count: number }
  /** Resize the viewport: `width` = desired innerWidth; `frame` = outer − inner size measured by the page. */
  | { type: 'viewport'; width: number; height: number; frame: [number, number] }
  | { type: 'viewport-restore' }
  | { type: 'help'; section?: string };

export interface DownloadResult { ok: boolean; id?: number; error?: string }
export interface ViewportResult { ok: boolean; error?: string; popup?: boolean }

export function sendToBackground<T = unknown>(msg: BgMessage): Promise<T> {
  return chrome.runtime.sendMessage(msg) as Promise<T>;
}
