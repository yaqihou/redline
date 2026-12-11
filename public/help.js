// Show the installed version in the help page footer (inline scripts are not allowed in extension pages).
try { document.getElementById('v').textContent = 'v' + chrome.runtime.getManifest().version; } catch { /* opened outside the extension */ }
