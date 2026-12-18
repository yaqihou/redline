// Show the installed version in the help page footer (inline scripts are not allowed in extension pages).
try { document.getElementById('v').textContent = 'v' + chrome.runtime.getManifest().version; } catch { /* opened outside the extension */ }

// Send to agent: connect to the local Redline bridge (design §14). The optional
// host permission can only be requested from an extension page, on a click: here.
(() => {
  const form = document.getElementById('bridge-form');
  if (!form || !globalThis.chrome?.storage) return;
  const KEY = 'redline:bridge';
  const ORIGIN = 'http://127.0.0.1/*';
  const port = document.getElementById('bridge-port');
  const token = document.getElementById('bridge-token');
  const status = document.getElementById('bridge-status');
  const say = (text, cls = '') => { status.textContent = text; status.className = 'note ' + cls; };

  async function check(p, t) {
    try {
      const res = await fetch(`http://127.0.0.1:${p}/targets`, { headers: { 'X-Redline-Token': t } });
      if (res.status === 401) return say('The bridge refused this token. Copy it again: python3 redline-bridge.py token', 'bad');
      if (!res.ok) return say(`The bridge answered HTTP ${res.status}.`, 'bad');
      const data = await res.json();
      const n = data.targets.filter((x) => !x.disabled).length;
      say(`Connected to the bridge on 127.0.0.1:${p}. ${n} target${n === 1 ? '' : 's'} available now. Press Send (Shift+S) in review mode.`, 'ok');
    } catch {
      say(`Saved, but no bridge answers on 127.0.0.1:${p}. Start it: python3 redline-bridge.py serve`, 'bad');
    }
  }

  chrome.storage.local.get(KEY).then(async (got) => {
    const s = got[KEY] || {};
    port.value = s.port || '';
    token.value = s.token || '';
    if (s.token && (await chrome.permissions.contains({ origins: [ORIGIN] }))) void check(s.port || 7339, s.token);
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const p = Number(port.value) || 7339;
    const t = token.value.trim();
    if (!t) { say('Paste the token first (python3 redline-bridge.py token).', 'bad'); token.focus(); return; }
    let granted = false;
    try { granted = await chrome.permissions.request({ origins: [ORIGIN] }); } catch (err) { say(String(err), 'bad'); return; }
    if (!granted) { say('Redline needs this permission to reach the bridge on your computer.', 'bad'); return; }
    await chrome.storage.local.set({ [KEY]: { port: p, token: t } });
    say('Checking…');
    await check(p, t);
  });

  document.getElementById('bridge-forget').addEventListener('click', async () => {
    await chrome.storage.local.remove(KEY);
    await chrome.permissions.remove({ origins: [ORIGIN] }).catch(() => {});
    port.value = '';
    token.value = '';
    say('Disconnected: the token is removed and Redline no longer has access to 127.0.0.1.');
  });
})();
