# Privacy

Redline has no server, no analytics and makes no network requests, except to your own Redline bridge on `127.0.0.1` if you set one up.

- **Where it runs:** only on the tab where you start review mode (Chrome's `activeTab` permission), and only until you leave it. It has no access to other tabs or sites.
- **What it stores:** your current review for each site (the items, their quotes and selectors), in the browser's local extension storage (`chrome.storage.local`), so it can be restored next time; and one preference (whether to show the legacy Text tool). **Clear** in the review list removes a review. Uninstalling Redline removes everything.
- **What leaves the browser:** only what you choose to copy (your clipboard), download (your downloads folder), or send to your own local bridge (Send to agent: the review and your instructions go to `http://127.0.0.1:<port>`, which hands them to a coding agent on your computer).
- **Send to agent settings:** the bridge's port and token, the target you last used for each site, and your recent instructions, also in `chrome.storage.local`.

Permissions: `activeTab` and `scripting` (start review mode on the current tab), `storage` (the above),
`downloads` (Download .md / .json), `clipboardWrite` (Copy). Optional, asked for only when you connect
the bridge: `http://127.0.0.1/*` (reach the local bridge).
