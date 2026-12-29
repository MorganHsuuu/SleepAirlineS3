'use strict';

// Shared by the full-screen and classic pages. A Pi bridge is discovered on the
// same browser; ordinary visitors continue to use the page without device UI.
(function (root) {
  const enabled = true;
  const kioskStatusUrl = 'http://127.0.0.1:8766/api/status';

  // Chrome always logs failed loopback fetches. Ordinary laptops/phones have no
  // Pi kiosk, so skip 8766/8765 unless this looks like the hardware browser.
  function shouldProbeLocalBridge(nav = root.navigator, loc = root.location) {
    try {
      const params = new URLSearchParams(loc?.search || '');
      if (params.get('device') === '1' || params.get('kiosk') === '1') return true;
    } catch { /* ignore */ }
    const ua = String(nav?.userAgent || '');
    const platform = String(nav?.platform || '');
    if (/Android|iPhone|iPad|iPod/i.test(ua)) return false;
    const hints = `${ua} ${platform} ${nav?.userAgentData?.platform || ''}`;
    return /(aarch64|armv[6-8]|arm64|Raspberry)/i.test(hints) && /Linux|X11|Wayland/i.test(hints);
  }

  function showError(message) {
    if (!root.document) return;
    let panel = root.document.getElementById('device-error');
    if (!panel) {
      panel = root.document.createElement('div');
      panel.id = 'device-error';
      panel.className = 'device-error';
      panel.setAttribute('role', 'alert');
      root.document.body.appendChild(panel);
    }
    panel.textContent = message || '';
    panel.hidden = !message;
  }

  function validSample(data) {
    return data?.version === 2 && typeof data.session === 'string' && data.session.length > 0
      && ['takeoffCount', 'landCount'].every((key) => Number.isSafeInteger(data[key]) && data[key] >= 0)
      && (data.confirmCount === undefined || (Number.isSafeInteger(data.confirmCount) && data.confirmCount >= 0))
      && typeof data.takeoffClosed === 'boolean' && typeof data.landClosed === 'boolean'
      && (data.direction === null || (Number.isInteger(data.direction) && data.direction >= 0 && data.direction < 8))
      && (data.position === undefined || data.position === null
        || (typeof data.position === 'number' && Number.isFinite(data.position) && data.position >= 0 && data.position <= 1));
  }

  function createController({ getState, setDirection, setSleep, confirm, takeoff, land, notify, setError }) {
    let previous = null;
    let lastEndpoint = null;
    let adcFailed = false;
    let headingPrimed = false;
    return {
      reset() { previous = null; headingPrimed = false; },
      consume(endpoint) {
        if (endpoint === 'takeoff' || endpoint === 'land') lastEndpoint = endpoint;
      },
      accept(data) {
        if (!validSample(data)) throw new Error('Expected device_bridge.py protocol v2');
        const state = getState();
        if (state.sleepDial && typeof data.position === 'number') {
          setSleep?.(data.position * 100);
        }
        const canDepart = !state.busy && !state.sleepDial && ['ready', 'landed'].includes(state.stage);
        if (data.direction === null && !adcFailed) notify('Dial unavailable. Check ADS1115 wiring.');
        setError?.('adc', data.direction === null
          ? `ADS1115 read failed: ${data.adcError || 'Unable to read dial'}. Check I2C, power and wiring.`
          : '');
        adcFailed = data.direction === null;

        // First contact, a reconnect or a restarted Python process establishes a baseline.
        // A magnet left in place must never launch a flight on page load.
        const baseline = !previous || previous.session !== data.session
          || data.takeoffCount < previous.takeoffCount || data.landCount < previous.landCount;
        if (baseline || !canDepart) headingPrimed = false;
        if (canDepart && data.direction !== null) {
          const fromUser = headingPrimed && previous?.direction !== data.direction;
          if (data.direction !== state.direction) {
            setDirection?.(data.direction, { fromUser });
          }
          headingPrimed = true;
        }
        const takeoffEdge = !baseline && (data.takeoffCount > previous.takeoffCount
          || (data.takeoffClosed && !previous.takeoffClosed));
        const landEdge = !baseline && (data.landCount > previous.landCount
          || (data.landClosed && !previous.landClosed));
        const confirmEdge = !baseline && Number(data.confirmCount || 0) > Number(previous.confirmCount || 0);
        previous = { ...data };
        if (baseline) {
          if (['takeoff', 'cruise'].includes(state.stage)) lastEndpoint = 'takeoff';
          else if (['landing', 'landed'].includes(state.stage)) lastEndpoint = 'land';
          else if (!lastEndpoint && data.takeoffClosed !== data.landClosed) {
            lastEndpoint = data.takeoffClosed ? 'takeoff' : 'land';
          }
          return;
        }

        if ((takeoffEdge && landEdge) || (data.takeoffClosed && data.landClosed)) {
          if (takeoffEdge || landEdge) notify('Both magnetic sensors triggered. Move the magnet away and approach one sensor.');
          return;
        }
        const freshTakeoff = takeoffEdge && data.takeoffClosed && !data.landClosed && lastEndpoint !== 'takeoff';
        const freshLand = landEdge && data.landClosed && !data.takeoffClosed && lastEndpoint !== 'land';
        // Visiting the opposite end re-arms the mechanism; neutral never does.
        if (freshTakeoff) lastEndpoint = 'takeoff';
        if (freshLand) lastEndpoint = 'land';
        if (freshTakeoff && canDepart) {
          takeoff();
          return;
        }
        if (confirmEdge) {
          confirm?.();
        }
        // Do not interrupt takeoff or replay an early landing pulse later.
        if (freshLand && state.stage === 'takeoff') {
          notify('Wait until takeoff completes, then trigger the landing sensor again.');
          return;
        }
        if (freshLand && state.stage === 'cruise' && !state.busy) {
          land();
        }
      },
    };
  }

  let activeController = null;
  function consumeEndpoint(endpoint) {
    activeController?.consume?.(endpoint);
  }

  function start(adapter) {
    if (root.document) {
      root.document.addEventListener('pointerdown', () => {
        root.BroadcastAudio?.primeFromUserGesture?.();
        root.BroadcastAudio?.armWakeupCarrier?.();
      }, { once: true, capture: true });
    }
    if (!shouldProbeLocalBridge()) return;
    const errors = { bridge: '', adc: '' };
    const setError = (kind, message) => {
      errors[kind] = message;
      showError(errors.bridge || errors.adc);
    };
    const controller = createController({ ...adapter, setError });
    activeController = controller;
    let connected = false;
    let kioskDetected = false;
    let bridgeExitCode = null;
    let kioskMisses = 0;
    async function probeKiosk() {
      const abort = new AbortController();
      const timeout = setTimeout(() => abort.abort(), 2500);
      try {
        const response = await fetch(kioskStatusUrl, {
          cache: 'no-store', signal: abort.signal, targetAddressSpace: 'loopback',
        });
        if (!response.ok) throw new Error('kiosk missing');
        const status = await response.json();
        kioskDetected = true;
        kioskMisses = 0;
        bridgeExitCode = status.bridgeExitCode;
        if (status.setupRequired) {
          root.location.replace('http://127.0.0.1:8766/device');
        }
      } catch {
        kioskDetected = false;
        kioskMisses += 1;
        bridgeExitCode = null;
        /* Ordinary web visitors have no local kiosk. */
      } finally {
        clearTimeout(timeout);
        const wait = kioskDetected
          ? 3000
          : Math.min(60000, 5000 * (2 ** Math.min(Math.max(kioskMisses - 1, 0), 3)));
        setTimeout(probeKiosk, wait);
      }
    }
    void probeKiosk();
    async function poll() {
      const abort = new AbortController();
      const timeout = setTimeout(() => abort.abort(), 2500);
      try {
        const response = await fetch('http://127.0.0.1:8765/state', {
          cache: 'no-store', signal: abort.signal, targetAddressSpace: 'loopback',
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        if (!validSample(data)) throw new Error('Start the updated device_bridge.py.');
        if (typeof data.passengerId === 'string' && /^PAX-[A-Z0-9]{8,32}$/.test(data.passengerId)) {
          adapter.setPassenger?.(data.passengerId, data.passengerName);
        } else if (kioskDetected && data.passengerId === null) {
          root.location.replace('http://127.0.0.1:8766/device');
          return;
        }
        if (!connected) adapter.notify('Device controls connected. Move the magnet away before triggering a sensor.');
        controller.accept(data);
        connected = true;
        setError('bridge', '');
      } catch (error) {
        controller.reset();
        const detail = bridgeExitCode === null || bridgeExitCode === undefined
          ? error.message || 'Browser cannot reach the local bridge.'
          : `Bridge exited with code ${bridgeExitCode}`;
        setError('bridge', `Sensors disconnected: ${detail}. Launch fullscreen using kiosk.sh.`);
        setError('adc', '');
        connected = false;
      } finally {
        clearTimeout(timeout);
        setTimeout(poll, connected ? 150 : 2000);
      }
    }
    void poll();
  }

  const api = { enabled, start, createController, shouldProbeLocalBridge, consumeEndpoint };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.FlightDeviceControls = api;
})(globalThis);
