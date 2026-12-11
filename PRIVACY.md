# Privacy

Redline has no server, no analytics and makes no network requests.

- **Where it runs:** only on the tab where you start review mode (Chrome's `activeTab` permission), and only until you leave it. It has no access to other tabs or sites.
- **What it stores:** your current review for each site (the items, their quotes and selectors), in the browser's local extension storage (`chrome.storage.local`), so it can be restored next time; and one preference (whether to show the legacy Text tool). **Clear** in the review list removes a review. Uninstalling Redline removes everything.
- **What leaves the browser:** only what you choose to copy (your clipboard) or download (your downloads folder).

Permissions: `activeTab` and `scripting` (start review mode on the current tab), `storage` (the above),
`downloads` (Download .md / .json), `clipboardWrite` (Copy).
