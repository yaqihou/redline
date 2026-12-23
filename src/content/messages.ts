// Messages from the content script to the service worker.

export type BgMessage =
  | { type: 'download'; filename: string; content: string; mime: string }
  | { type: 'state'; on: boolean; count: number }
  /** Resize the viewport: `width` = desired innerWidth; `frame` = outer − inner size measured by the page. */
  | { type: 'viewport'; width: number; height: number; frame: [number, number] }
  | { type: 'viewport-restore' }
  | { type: 'help'; section?: string }
  /**
   * A thread write may make the site reload the page (docs/review-threads.md §4.3): come back to
   * this review (and thread) once it has; `note` is said again there (the reload took it away). `cancel`: it didn't reload after all.
   */
  | { type: 'resume'; session: string; thread?: string; note?: string }
  | { type: 'resume'; cancel: true }
  /** Send to agent (design §14): the background talks to the local bridge (content scripts can't reach 127.0.0.1). */
  | { type: 'bridge'; op: 'targets'; url: string }
  | { type: 'bridge'; op: 'send'; body: BridgeSendBody }
  /** Copilot suggestions, when turned on: the bridge runs GitHub's language server. */
  | { type: 'bridge'; op: 'copilot' }
  | { type: 'bridge'; op: 'copilot-login' }
  | { type: 'bridge'; op: 'complete'; body: { before: string; after: string } }
  | { type: 'bridge'; op: 'complete-accept'; body: { id: string } };

export interface CopilotStatus { state: 'ready' | 'signed-out' | 'no-access' | 'missing' | 'error'; user?: string; message?: string }
export interface CopilotLogin { state: CopilotStatus['state']; user_code?: string; url?: string }
export interface Suggestion { text: string; id: string }

export interface BridgeSendBody {
  target: string;
  prompt: string;
  url: string;
  title: string;
  /** The JSON export, kept with the job for reference. */
  review?: unknown;
  /** Pane targets: press Enter after pasting (default true). */
  submit?: boolean;
}

export interface BridgeTarget {
  id: string;
  kind: 'pane' | 'msg' | 'launch';
  group: string;
  label: string;
  detail?: string;
  disabled?: string;
  in_project?: boolean;
}

export interface BridgeTargets { project: { dir?: string } | null; suggested: string; targets: BridgeTarget[] }
export interface BridgeJob { id: string; state: string; where?: string; error?: string }

/** `setup`: the bridge isn't connected yet (no token / permission, or the token was refused). */
export type BridgeResult<T> = { ok: true; data: T } | { ok: false; error: string; setup?: boolean };

export interface DownloadResult { ok: boolean; id?: number; error?: string }
export interface ViewportResult { ok: boolean; error?: string; popup?: boolean }

/**
 * False once the extension was reloaded, updated or removed while this page stayed open: this
 * content script is then orphaned, and chrome.* calls throw "Extension context invalidated".
 */
export function extensionAlive(): boolean {
  try { return !!chrome.runtime?.id; } catch { return false; }
}

export function sendToBackground<T = unknown>(msg: BgMessage): Promise<T> {
  // An orphaned script's sendMessage throws synchronously; callers handle a rejection.
  try { return chrome.runtime.sendMessage(msg) as Promise<T>; } catch (e) { return Promise.reject(e); }
}
