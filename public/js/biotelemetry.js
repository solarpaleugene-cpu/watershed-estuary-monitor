/* ==========================================================================
   Personal Biotelemetry Node (Sense 18: Somatic Rest / Recovery)
   100% local in the browser — never simulated, never uploaded.
   Supports:
     1. Live Web Bluetooth HR/HRV straps (Polar H10, Garmin HRM-Pro, Wahoo, etc.)
        via standard GATT Heart Rate Service (0x180D / 0x2A37) + live RMSSD (ms).
     2. Local file import (.json or .csv from Garmin, Apple Health, Oura, Polar).
     3. Optional local JSON bridge polling (e.g. http://localhost:8766/biotelemetry.json).
     4. Explicit manual opt-in entry + one-click Disconnect/Clear.
   ========================================================================== */

(() => {
  const STORAGE_KEY = "estuary_biotelemetry_v1";

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function computeReadiness({ hrvMs, bpm, sleepHours, explicitReadiness }) {
    if (explicitReadiness !== null && explicitReadiness !== undefined && !Number.isNaN(Number(explicitReadiness))) {
      return Math.round(clamp(Number(explicitReadiness), 5, 100));
    }
    const components = [];
    if (hrvMs !== null && hrvMs !== undefined && hrvMs > 0) {
      // Log-scaled RMSSD mapping: ~20 ms -> 35, ~50 ms -> 68, ~90 ms -> 92
      const hrvScore = clamp(((Math.log(hrvMs) - Math.log(14)) / (Math.log(105) - Math.log(14))) * 95, 15, 98);
      components.push({ val: hrvScore, w: 0.55 });
    }
    if (sleepHours !== null && sleepHours !== undefined && sleepHours > 0) {
      const sleepScore = clamp(((sleepHours - 4.0) / 4.2) * 90 + 10, 15, 98);
      components.push({ val: sleepScore, w: 0.30 });
    }
    if (bpm !== null && bpm !== undefined && bpm > 30) {
      // Lower resting/calm HR improves readiness proxy (50 bpm -> 90, 85 bpm -> 45)
      const hrScore = clamp(((98 - bpm) / 48) * 85 + 10, 15, 95);
      components.push({ val: hrScore, w: 0.25 });
    }
    if (!components.length) return null;
    const totalW = components.reduce((a, c) => a + c.w, 0);
    return Math.round(components.reduce((a, c) => a + c.val * c.w, 0) / totalW);
  }

  function computeRmssd(rrListMs) {
    if (!rrListMs || rrListMs.length < 3) return null;
    let sumSq = 0;
    let count = 0;
    for (let i = 1; i < rrListMs.length; i++) {
      const diff = rrListMs[i] - rrListMs[i - 1];
      // Reject obvious motion artifacts (> 350 ms beat-to-beat jump)
      if (Math.abs(diff) <= 350) {
        sumSq += diff * diff;
        count += 1;
      }
    }
    if (count < 2) return null;
    return Number(Math.sqrt(sumSq / count).toFixed(1));
  }

  class BiotelemetryController {
    constructor() {
      this.device = null;
      this.characteristic = null;
      this.rrBuffer = [];
      this.bpmHistory = [];
      this.bridgeTimer = null;
      this.listeners = new Set();
      this.reading = this._loadSaved();
    }

    _loadSaved() {
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (parsed && parsed.readiness !== null && parsed.readiness !== undefined) {
          return parsed;
        }
      } catch {
        // Ignore storage issues
      }
      return null;
    }

    _persist(reading) {
      this.reading = reading;
      try {
        if (reading) {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(reading));
        } else {
          localStorage.removeItem(STORAGE_KEY);
        }
      } catch {
        // Ignore storage issues
      }
      this._emit();
    }

    onChange(fn) {
      this.listeners.add(fn);
      return () => this.listeners.delete(fn);
    }

    _emit() {
      this.listeners.forEach((fn) => fn(this.reading, this.getStatus()));
    }

    getStatus() {
      return {
        bluetoothSupported: typeof navigator !== "undefined" && Boolean(navigator.bluetooth),
        bluetoothConnected: Boolean(this.device && this.device.gatt && this.device.gatt.connected),
        deviceName: this.device?.name || null,
        bridgeActive: Boolean(this.bridgeTimer),
        rrCount: this.rrBuffer.length,
        bpmHistory: this.bpmHistory.slice(-30),
      };
    }

    async connectBluetooth() {
      if (!navigator.bluetooth) {
        throw new Error(
          "Web Bluetooth is not available in this browser. Use Chrome or Edge (HTTPS or localhost) to pair a Polar H10, Garmin HRM-Pro, or standard BLE heart-rate strap."
        );
      }
      const device = await navigator.bluetooth.requestDevice({
        filters: [{ services: ["heart_rate"] }],
        optionalServices: ["battery_service"],
      });

      this.device = device;
      this.rrBuffer = [];
      this.bpmHistory = [];

      device.addEventListener("gattserverdisconnected", () => {
        this.characteristic = null;
        this._emit();
      });

      const server = await device.gatt.connect();
      const service = await server.getPrimaryService("heart_rate");
      const char = await service.getCharacteristic("heart_rate_measurement");
      this.characteristic = char;

      char.addEventListener("characteristicvaluechanged", (event) => {
        this._handleHrMeasurement(event.target.value, device.name || "BLE HR Strap");
      });
      await char.startNotifications();
      this._emit();
      return device.name || "BLE Heart-Rate Strap";
    }

    _handleHrMeasurement(dataView, deviceName) {
      const flags = dataView.getUint8(0);
      const is16BitHr = (flags & 0x01) !== 0;
      const hasEnergy = (flags & 0x08) !== 0;
      const hasRr = (flags & 0x10) !== 0;

      let offset = 1;
      let bpm;
      if (is16BitHr) {
        bpm = dataView.getUint16(offset, true);
        offset += 2;
      } else {
        bpm = dataView.getUint8(offset);
        offset += 1;
      }

      if (hasEnergy) offset += 2;

      if (hasRr) {
        while (offset + 1 < dataView.byteLength) {
          const rrRaw = dataView.getUint16(offset, true);
          offset += 2;
          const rrMs = (rrRaw * 1000) / 1024;
          if (rrMs >= 300 && rrMs <= 2000) {
            this.rrBuffer.push(rrMs);
          }
        }
        if (this.rrBuffer.length > 48) {
          this.rrBuffer = this.rrBuffer.slice(-48);
        }
      }

      if (bpm > 30 && bpm < 220) {
        this.bpmHistory.push(bpm);
        if (this.bpmHistory.length > 36) this.bpmHistory.shift();
      }

      const rmssd = computeRmssd(this.rrBuffer);
      const sleepHours = this.reading?.sleep_hours ?? null;
      const readiness = computeReadiness({ hrvMs: rmssd, bpm, sleepHours });

      this._persist({
        mode: "ble_live",
        source_label: `Live BLE (${deviceName})`,
        hrv_ms: rmssd,
        bpm,
        sleep_hours: sleepHours,
        readiness,
        updated_at: new Date().toISOString(),
        detail: rmssd
          ? `Live ${deviceName}: ${bpm} bpm · RMSSD ${rmssd} ms (${this.rrBuffer.length} RR intervals)`
          : `Live ${deviceName}: ${bpm} bpm · collecting RR intervals for HRV…`,
      });
    }

    disconnectBluetooth() {
      if (this.device && this.device.gatt && this.device.gatt.connected) {
        this.device.gatt.disconnect();
      }
      this.device = null;
      this.characteristic = null;
      this._emit();
    }

    setManualMetrics({ hrvMs, sleepHours, bpm, readiness }) {
      const hrv = hrvMs !== "" && hrvMs !== null && hrvMs !== undefined ? Number(hrvMs) : null;
      const sleep = sleepHours !== "" && sleepHours !== null && sleepHours !== undefined ? Number(sleepHours) : null;
      const hr = bpm !== "" && bpm !== null && bpm !== undefined ? Number(bpm) : null;
      const exp = readiness !== "" && readiness !== null && readiness !== undefined ? Number(readiness) : null;

      const score = computeReadiness({ hrvMs: hrv, bpm: hr, sleepHours: sleep, explicitReadiness: exp });
      if (score === null) {
        throw new Error("Enter at least one metric (HRV ms, Sleep hours, Resting HR, or Readiness).");
      }

      const bits = [];
      if (hrv !== null) bits.push(`HRV ${hrv} ms`);
      if (hr !== null) bits.push(`HR ${hr} bpm`);
      if (sleep !== null) bits.push(`Sleep ${sleep} h`);

      this._persist({
        mode: "manual_local",
        source_label: "Personal Local Check-In",
        hrv_ms: hrv,
        bpm: hr,
        sleep_hours: sleep,
        readiness: score,
        updated_at: new Date().toISOString(),
        detail: `Opt-in local log (${bits.join(" · ") || `Readiness ${score}/100`})`,
      });
    }

    async importFile(file) {
      const text = await file.text();
      const name = file.name || "export";
      if (name.toLowerCase().endsWith(".json") || text.trim().startsWith("{") || text.trim().startsWith("[")) {
        const parsed = JSON.parse(text);
        const obj = Array.isArray(parsed) ? parsed[parsed.length - 1] : parsed;
        const hrv = obj.hrv_ms ?? obj.rmssd ?? obj.hrv ?? obj.sdnn ?? null;
        const sleep = obj.sleep_hours ?? obj.sleep ?? null;
        const bpm = obj.resting_hr ?? obj.bpm ?? obj.heart_rate ?? null;
        const explicit = obj.somatic_readiness ?? obj.readiness ?? null;
        const score = computeReadiness({
          hrvMs: hrv !== null ? Number(hrv) : null,
          bpm: bpm !== null ? Number(bpm) : null,
          sleepHours: sleep !== null ? Number(sleep) : null,
          explicitReadiness: explicit !== null ? Number(explicit) : null,
        });
        if (score === null) {
          throw new Error("JSON must include at least one of: hrv_ms, rmssd, resting_hr, sleep_hours, or readiness.");
        }
        this._persist({
          mode: "file_import",
          source_label: `Imported (${name})`,
          hrv_ms: hrv !== null ? Number(hrv) : null,
          bpm: bpm !== null ? Number(bpm) : null,
          sleep_hours: sleep !== null ? Number(sleep) : null,
          readiness: score,
          updated_at: new Date().toISOString(),
          detail: `Imported locally from ${name} — HRV ${hrv ?? "—"} ms · HR ${bpm ?? "—"} bpm · Sleep ${sleep ?? "—"} h`,
        });
        return this.reading;
      }

      // CSV parser: reads header row and latest non-empty data row
      const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      if (lines.length < 2) throw new Error("CSV file needs a header row and at least one data row.");
      const headers = lines[0].split(",").map((h) => h.trim().toLowerCase().replace(/["']/g, ""));
      const lastVals = lines[lines.length - 1].split(",").map((v) => v.trim().replace(/["']/g, ""));

      const pickCol = (patterns) => {
        const idx = headers.findIndex((h) => patterns.some((p) => h.includes(p)));
        if (idx === -1 || !lastVals[idx]) return null;
        const n = Number(lastVals[idx]);
        return Number.isFinite(n) ? n : null;
      };

      const hrv = pickCol(["rmssd", "hrv", "sdnn"]);
      const bpm = pickCol(["resting_hr", "rhr", "heart_rate", "bpm"]);
      const sleep = pickCol(["sleep_hours", "sleep_hr", "sleep"]);
      const explicit = pickCol(["readiness", "recovery", "somatic"]);
      const score = computeReadiness({ hrvMs: hrv, bpm, sleepHours: sleep, explicitReadiness: explicit });
      if (score === null) {
        throw new Error("Could not find HRV, RMSSD, resting_hr, sleep, or readiness columns in CSV.");
      }

      this._persist({
        mode: "file_import",
        source_label: `CSV Import (${name})`,
        hrv_ms: hrv,
        bpm,
        sleep_hours: sleep,
        readiness: score,
        updated_at: new Date().toISOString(),
        detail: `Imported latest row from ${name} — HRV ${hrv ?? "—"} ms · HR ${bpm ?? "—"} bpm · Sleep ${sleep ?? "—"} h`,
      });
      return this.reading;
    }

    async connectLocalBridge(url) {
      this.stopLocalBridge();
      const target = String(url || "").trim();
      if (!/^https?:\/\//i.test(target)) {
        throw new Error("Enter a valid http:// or https:// JSON endpoint URL.");
      }

      const pollOnce = async () => {
        const res = await fetch(target, { cache: "no-store" });
        if (!res.ok) throw new Error(`Bridge HTTP ${res.status}`);
        const obj = await res.json();
        const hrv = obj.hrv_ms ?? obj.rmssd ?? obj.hrv ?? null;
        const bpm = obj.bpm ?? obj.resting_hr ?? obj.heart_rate ?? null;
        const sleep = obj.sleep_hours ?? null;
        const explicit = obj.readiness ?? obj.somatic_readiness ?? null;
        const score = computeReadiness({
          hrvMs: hrv !== null ? Number(hrv) : null,
          bpm: bpm !== null ? Number(bpm) : null,
          sleepHours: sleep !== null ? Number(sleep) : null,
          explicitReadiness: explicit !== null ? Number(explicit) : null,
        });
        if (score === null) throw new Error("Bridge JSON missing hrv_ms, bpm, sleep_hours, or readiness.");
        this._persist({
          mode: "local_bridge",
          source_label: "Local Biotelemetry Bridge",
          bridge_url: target,
          hrv_ms: hrv !== null ? Number(hrv) : null,
          bpm: bpm !== null ? Number(bpm) : null,
          sleep_hours: sleep !== null ? Number(sleep) : null,
          readiness: score,
          updated_at: new Date().toISOString(),
          detail: `Live bridge (${target}): HRV ${hrv ?? "—"} ms · HR ${bpm ?? "—"} bpm`,
        });
      };

      await pollOnce();
      this.bridgeTimer = setInterval(() => {
        pollOnce().catch(() => {});
      }, 15000);
      this._emit();
    }

    stopLocalBridge() {
      if (this.bridgeTimer) {
        clearInterval(this.bridgeTimer);
        this.bridgeTimer = null;
      }
      this._emit();
    }

    clearBiotelemetry() {
      this.disconnectBluetooth();
      this.stopLocalBridge();
      this.rrBuffer = [];
      this.bpmHistory = [];
      this._persist(null);
    }
  }

  window.BiotelemetryNode = new BiotelemetryController();
})();
