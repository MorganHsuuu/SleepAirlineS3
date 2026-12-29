// Loaded inline by the device's HTTP page. Passwords never enter APP/cloud storage.
const params = new URLSearchParams(location.hash.slice(1));
history.replaceState(null, '', location.pathname);
const form = document.getElementById('form');
const rows = document.getElementById('networks');
const add = document.getElementById('add');
const submit = document.getElementById('submit');
const connect = document.getElementById('connect');
const result = document.getElementById('result');
const returnApp = document.getElementById('return-app');
returnApp.href = config.returnUrl;
connect.checked = config.mode === 'hotspot';
connect.disabled = config.mode === 'hotspot';
let waiting = false, polling = false;
function addNetwork() {
  if (rows.children.length >= 10) return;
  const row = document.createElement('section');
  row.className = 'network-row';
  row.innerHTML = '<h2>Everyday Wi-Fi</h2><label>Network name / SSID<input class="ssid" required maxlength="32" autocomplete="off"></label><label>Network password (blank for open networks)<input class="password" type="password" autocomplete="new-password"></label><button type="button" class="remove">Remove network ×</button>';
  row.querySelector('.remove').onclick = () => { if (!waiting && rows.children.length > 1) { row.remove(); add.disabled = false; } };
  rows.appendChild(row);
  add.disabled = rows.children.length >= 10;
}
add.onclick = addNetwork;
addNetwork();
function controls(disabled) {
  form.querySelectorAll('button,input').forEach(item => { item.disabled = disabled; });
  if (!disabled) { connect.disabled = config.mode === 'hotspot'; add.disabled = rows.children.length >= 10; }
}
function retry(message) {
  waiting = false;
  controls(false);
  submit.textContent = 'Correct and resubmit →';
  returnApp.hidden = true;
  result.textContent = message;
}
async function request(url, options = {}) {
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 10000);
  try { return await fetch(url, { ...options, signal: controller.signal, cache: 'no-store' }); }
  finally { clearTimeout(timer); }
}
async function checkStatus() {
  if (!waiting || polling) return;
  polling = true;
  try {
    const response = await request('/api/status');
    if (!response.ok) return;
    const status = await response.json();
    if (status.paired && !status.setupRequired && !status.busy) {
      waiting = false;
      form.querySelectorAll('.password').forEach(input => { input.value = ''; });
      result.textContent = status.message || 'Networks saved and pairing confirmed. Out-of-range networks have not been tested.';
      if (!config.paired) returnApp.hidden = false;
    } else if (status.setupRevision !== config.revision || status.setupCodeChanged) {
      waiting = false;
      result.textContent = 'Setup code changed or expired. Scan the QR code on the device screen again.';
    } else if (!status.busy && ['ready', 'error'].includes(status.status)) {
      retry(status.message || 'Connection incomplete. Correct Wi-Fi details and resubmit.');
    } else { result.textContent = status.message || 'Device setup in progress…'; }
  } catch {
    result.textContent = 'The device may be switching networks. Check its screen. If the temporary hotspot returns, reconnect and retry here.';
    if (!config.paired) returnApp.hidden = false;
  } finally { polling = false; }
}
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (waiting) return;
  const networks = Array.from(rows.children, row => ({
    ssid: row.querySelector('.ssid').value, password: row.querySelector('.password').value,
  }));
  const connectNow = connect.checked;
  waiting = true;
  controls(true);
  result.textContent = 'Sending network details to device…';
  try {
    const response = await request('/api/provision', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ networks, connectNow, grant: params.get('grant') || '', setupCode: params.get('code') || '' }),
    });
    if (!response.ok) { const data = await response.json(); retry(data.error || 'Unable to start setup'); return; }
    result.textContent = connectNow ? 'Connecting. Check the device screen for the result.' : 'Networks sent. Confirming pairing while keeping the current Wi-Fi connection.';
    await checkStatus();
  } catch { result.textContent = 'No reply yet. Checking device status. Do not submit again.'; await checkStatus(); }
});
setInterval(checkStatus, 2500);
