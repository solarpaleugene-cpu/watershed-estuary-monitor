/* ==========================================================================
   27.5-Sense Watershed Estuary Monitor — Zero-Build Interactive Controller
   Supports:
     - Any city/watershed live resolution (honest open sockets for unmeasured channels)
     - Opt-in Personal Biotelemetry (Sense 18: Web Bluetooth HR/HRV, File, Bridge, Manual)
     - 27.5-Sense Yoga Nidra Rotation Ring & Channel Drawer
     - Orbital CRASH / Bio-Bloom Redline Simulator & Agency Quotient (AQ)
     - 0.5 Sakshi Witness Seat & Active-Inference Inspection Hatch
   ========================================================================== */

(() => {
  const STORAGE_KEY = "estuary_witness_quorum_v1";
  const CITY_STORAGE_KEY = "estuary_selected_city_v1";

  const HORMONE_META = {
    mobilization: {
      label: "Mobilization",
      analog: "Adrenaline / Cortisol · Vigilance",
      halfLife: "12h t½",
      color: "#cf6a4b",
      hue: "rgba(207, 106, 75, 0.14)",
    },
    co_regulation: {
      label: "Co-Regulation",
      analog: "Oxytocin · Polyphonic Steadiness",
      halfLife: "36h t½",
      color: "#d89d54",
      hue: "rgba(216, 157, 84, 0.13)",
    },
    growth: {
      label: "Growth",
      analog: "Auxin / GH · Generative Building",
      halfLife: "48h t½",
      color: "#74b383",
      hue: "rgba(116, 179, 131, 0.13)",
    },
    torpor: {
      label: "Torpor",
      analog: "Melatonin · Poikilohydric Stasis",
      halfLife: "18h t½",
      color: "#7a95c4",
      hue: "rgba(122, 149, 196, 0.13)",
    },
  };

  const CLUSTER_COLORS = {
    biophysical: "#6ea87c",
    civic_somatic: "#d49a52",
    meta_noetic: "#7f9cc9",
  };

  const QUORUM_DELTAS = {
    grounded: { co_regulation: 0.045, mobilization: -0.02 },
    building: { growth: 0.05, co_regulation: 0.015 },
    stretched: { mobilization: 0.035, torpor: 0.045, growth: -0.02 },
    resting: { torpor: 0.06, mobilization: -0.03 },
  };

  const ORBITAL_SLIDER_DEFS = [
    {
      key: "commercial_saturation",
      label: "Commercial Saturation",
      hint: "Megaconstellation shell density & autonomous avoidance load",
    },
    {
      key: "gray_zone_blinding",
      label: "Gray-Zone Blinding",
      hint: "Localized jamming, dazzling & reconnaissance degradation",
    },
    {
      key: "asymmetric_asat_denial",
      label: "Asymmetric ASAT Denial",
      hint: "Incentive to flip the orbital chessboard in 800 km shells",
    },
    {
      key: "solar_cme_multiplier",
      label: "Solar CME Multiplier",
      hint: "Geomagnetic drag & tracking blackout pressure (seeded from NOAA Kp)",
    },
  ];

  const AQ_SLIDER_DEFS = [
    {
      key: "future_horizon_ratio",
      label: "Future-Horizon Ratio",
      hint: "Constructive planning ('build/plant/permit') vs. doom-loop queries",
    },
    {
      key: "micro_formation_velocity",
      label: "Micro-Formation Velocity",
      hint: "Small workshops, permits, makerspace & local enterprise formation",
    },
    {
      key: "mutual_aid_index",
      label: "Mutual-Aid Index",
      hint: "Repair cafes, tool libraries, civic resilience & neighbor reciprocity",
    },
    {
      key: "somatic_recovery_proxy",
      label: "Somatic Recovery Proxy (Sense 18)",
      hint: "Personal HRV / sleep readiness — opt-in only, never simulated",
    },
  ];

  const state = {
    baseSnapshot: null,     // Original Eugene / Lane County pre-ingested snapshot
    citySnapshot: null,     // Working snapshot before applying personal biotelemetry
    snapshot: null,         // Final rendered snapshot (city + personal biotelemetry)
    pulseLog: [],
    activeLens: "somatic",
    selectedSenseNumber: 1,
    activeClusterFilter: "all",
    promptIndex: 0,
    rotating: false,
    rotateTimer: null,
    orbitalVectors: null,
    aqSandboxMode: false,
    aqOverrides: null,
    localQuorum: [],
    activeBioTab: "ble",
  };

  if (new URLSearchParams(window.location.search).get("embed") === "1") {
    document.body.classList.add("embed-mode");
  }

  function clamp(val, lo, hi) {
    return Math.max(lo, Math.min(hi, val));
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function loadLocalQuorum() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  }

  function saveLocalQuorum(entries) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(entries.slice(0, 12)));
    } catch {
      // Ignore storage errors
    }
  }

  function loadSavedCity() {
    try {
      const raw = localStorage.getItem(CITY_STORAGE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  function saveCity(place) {
    try {
      if (place) {
        localStorage.setItem(CITY_STORAGE_KEY, JSON.stringify(place));
      } else {
        localStorage.removeItem(CITY_STORAGE_KEY);
      }
    } catch {
      // Ignore storage errors
    }
  }

  async function loadData() {
    if (window.location.protocol !== "file:") {
      try {
        const ts = Date.now();
        const [snapRes, pulseRes] = await Promise.all([
          fetch(`./data/snapshot.json?t=${ts}`, { cache: "no-store" }),
          fetch(`./data/pulse-log.json?t=${ts}`, { cache: "no-store" }).catch(() => null),
        ]);
        if (snapRes.ok) {
          const snapshot = await snapRes.json();
          const pulseLog = pulseRes && pulseRes.ok ? await pulseRes.json() : [];
          return { snapshot, pulseLog };
        }
      } catch {
        // Fall through to bundled snapshot
      }
    }

    if (window.__ESTUARY_BUNDLE__ && window.__ESTUARY_BUNDLE__.snapshot) {
      return {
        snapshot: window.__ESTUARY_BUNDLE__.snapshot,
        pulseLog: window.__ESTUARY_BUNDLE__.pulseLog || [],
      };
    }
    throw new Error("Could not load snapshot.json or bundle.js. Run scripts/compute_scores.py first.");
  }

  function formatRelativeTime(isoStr) {
    if (!isoStr) return "unknown";
    const dt = new Date(isoStr);
    if (Number.isNaN(dt.getTime())) return isoStr;
    return dt.toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  }

  function applyPersonalBiotelemetryToSnapshot() {
    const snap = JSON.parse(JSON.stringify(state.citySnapshot));
    const bio = window.BiotelemetryNode?.reading || null;
    const s18 = snap.senses.find((s) => s.number === 18);

    if (s18) {
      if (bio && bio.readiness !== null && bio.readiness !== undefined) {
        s18.value = bio.readiness;
        s18.score = Math.round(clamp(((bio.readiness - 30) / (82 - 30)) * 100, 0, 100));
        s18.status = window.WatershedClient.statusFromScore(s18.score);
        s18.provenance = bio.mode === "ble_live" || bio.mode === "local_bridge" ? "biotelemetry" : "manual";
        s18.source_label = bio.source_label || "Personal Biotelemetry";
        s18.detail = bio.detail || `Readiness ${bio.readiness}/100`;
        s18.prior_predicted = null;
        s18.surprise_z = null;
      } else {
        s18.value = null;
        s18.score = null;
        s18.status = "unconnected";
        s18.provenance = "unconnected";
        s18.source_label = "Opt-In Personal Biotelemetry";
        s18.detail = "Not connected — pair a BLE HR/HRV strap, import a CSV/JSON file, or opt in locally in Sense 18 below.";
        s18.prior_predicted = null;
        s18.surprise_z = null;
      }
    }

    state.snapshot = window.WatershedClient.recomputeDerivedMetrics(snap);
    if (!state.aqSandboxMode) {
      state.aqOverrides = { ...state.snapshot.agency_quotient.sub_indices };
    }
  }

  function getEffectiveHormones() {
    const base = { ...state.snapshot.endocrine.hormones };
    const baseAq = state.snapshot.agency_quotient.sub_indices;
    let previewing = false;

    // Personal connected biotelemetry gently modulates Torpor (low readiness -> rest cue)
    const bio = window.BiotelemetryNode?.reading;
    if (bio && bio.readiness !== null && bio.readiness !== undefined) {
      const restProxy = clamp(bio.readiness / 100, 0, 1);
      if (restProxy < 0.55) {
        base.torpor += (0.55 - restProxy) * 0.35;
      } else if (restProxy > 0.72) {
        base.growth += (restProxy - 0.72) * 0.18;
      }
    }

    if (state.aqSandboxMode && state.aqOverrides) {
      previewing = true;
      const diff = (k, fallback) => {
        const cur = state.aqOverrides[k];
        const orig = baseAq[k] ?? fallback;
        return cur !== null && cur !== undefined ? cur - orig : 0;
      };
      base.co_regulation += diff("mutual_aid_index", 0.6) * 0.45;
      base.growth += diff("future_horizon_ratio", 0.6) * 0.35 + diff("micro_formation_velocity", 0.6) * 0.25;
      base.torpor -= diff("somatic_recovery_proxy", 0.65) * 0.4;
    }

    if (state.localQuorum.length > 0) {
      previewing = true;
      state.localQuorum.slice(0, 4).forEach((entry) => {
        const deltas = QUORUM_DELTAS[entry.posture];
        if (!deltas) return;
        Object.entries(deltas).forEach(([k, d]) => {
          base[k] = (base[k] || 0.2) + d;
        });
      });
    }

    const clamped = {};
    Object.keys(HORMONE_META).forEach((k) => {
      clamped[k] = Number(clamp(base[k] ?? 0.2, 0.05, 1.0).toFixed(3));
    });

    return { hormones: clamped, previewing };
  }

  function describePostureClient(hormones) {
    const { mobilization: mob, growth, torpor } = hormones;
    const dominant = Object.keys(HORMONE_META).reduce(
      (best, k) => (hormones[k] > hormones[best] ? k : best),
      "co_regulation"
    );

    if (mob >= 0.62) {
      return { dominant, phase: "Braced Estuary", lichen: "Cortex Tightened — Active Triage", breath: 6.5 };
    }
    if (torpor >= 0.58 && torpor >= growth) {
      return { dominant, phase: "Poikilohydric Stasis", lichen: "Curled & Conserving Moisture", breath: 11.5 };
    }
    if (growth >= 0.55 && mob < 0.45) {
      return { dominant, phase: "Swell & Fruit", lichen: "Hydrated & Photosynthesizing", breath: 8.5 };
    }
    return { dominant, phase: "Polyphonic Tide", lichen: "Steady Crustose Symbiosis", breath: 9.5 };
  }

  function renderAll() {
    renderHeaderAndAmbient();
    renderBriefingBar();
    renderEndocrineStrip();
    renderNidraRing();
    renderChannelDrawer();
    renderMatrix();
    renderOrbitalSimulator();
    renderAqPanel();
    renderBiotelemetryPanel();
    renderWitnessSeat();
    renderActiveInferencePanel();
  }

  function renderHeaderAndAmbient() {
    const snap = state.snapshot;
    const { hormones } = getEffectiveHormones();
    const posture = describePostureClient(hormones);
    const prop = snap.active_inference.proprioception;
    const unconn = prop.unconnected_nodes || 0;

    document.getElementById("region-label").textContent = snap.region.label;
    document.getElementById("updated-at").textContent = `Updated ${formatRelativeTime(snap.generated_at)}`;
    document.getElementById("composite-score").textContent =
      snap.composite_score !== null ? snap.composite_score : "—";
    document.getElementById("estuary-phase-pill").textContent = posture.phase;
    document.getElementById("lichen-state-label").textContent = posture.lichen;
    document.getElementById("feed-health-label").textContent =
      `${prop.live_feeds} live · ${prop.manual_nodes} personal · ${unconn} open sockets`;

    const rootStyle = document.documentElement.style;
    rootStyle.setProperty("--breath-duration", `${posture.breath}s`);
    rootStyle.setProperty("--ambient-hue", HORMONE_META[posture.dominant].hue);
  }

  function renderBriefingBar() {
    const b = state.snapshot.briefings[state.activeLens];
    document.getElementById("briefing-headline").textContent = b.headline;
    document.getElementById("briefing-body").textContent = b.body;

    document.querySelectorAll(".lens-btn").forEach((btn) => {
      const isAct = btn.dataset.lens === state.activeLens;
      btn.classList.toggle("active", isAct);
      btn.setAttribute("aria-selected", String(isAct));
    });
  }

  function renderEndocrineStrip() {
    const { hormones, previewing } = getEffectiveHormones();
    const posture = describePostureClient(hormones);
    const grid = document.getElementById("hormone-grid");

    document.getElementById("preview-badge").classList.toggle("hidden", !previewing);
    document.getElementById("reset-sim-btn").classList.toggle("hidden", !previewing);

    grid.innerHTML = Object.entries(HORMONE_META)
      .map(([key, meta]) => {
        const val = hormones[key];
        const pct = Math.round(val * 100);
        const isDom = key === posture.dominant;
        return `
          <div class="hormone-tile ${isDom ? "dominant" : ""}">
            <div class="hormone-top">
              <span class="hormone-name" style="color:${meta.color}">${meta.label}</span>
              <span class="hormone-val mono">${val.toFixed(2)}</span>
            </div>
            <div class="hormone-analog">${meta.analog}</div>
            <div class="meter-track">
              <div class="meter-fill" style="width:${pct}%; background:${meta.color}"></div>
            </div>
            <div class="hormone-foot mono">
              <span>${meta.halfLife}</span>
              <span>${isDom ? "DOMINANT TIDE" : `${pct}% conc.`}</span>
            </div>
          </div>
        `;
      })
      .join("");
  }

  function polarToCartesian(cx, cy, r, angleDeg) {
    const rad = ((angleDeg - 90) * Math.PI) / 180.0;
    return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
  }

  function describeArcWedge(cx, cy, rInner, rOuter, startDeg, endDeg) {
    const p1 = polarToCartesian(cx, cy, rOuter, endDeg);
    const p2 = polarToCartesian(cx, cy, rOuter, startDeg);
    const p3 = polarToCartesian(cx, cy, rInner, startDeg);
    const p4 = polarToCartesian(cx, cy, rInner, endDeg);
    const largeArc = endDeg - startDeg <= 180 ? "0" : "1";
    return [
      `M ${p1.x.toFixed(2)} ${p1.y.toFixed(2)}`,
      `A ${rOuter} ${rOuter} 0 ${largeArc} 0 ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`,
      `L ${p3.x.toFixed(2)} ${p3.y.toFixed(2)}`,
      `A ${rInner} ${rInner} 0 ${largeArc} 1 ${p4.x.toFixed(2)} ${p4.y.toFixed(2)}`,
      "Z",
    ].join(" ");
  }

  function renderNidraRing() {
    const svg = document.getElementById("nidra-ring");
    const senses = state.snapshot.senses;
    const cx = 260;
    const cy = 260;
    const innerR = 96;
    const minOuterR = 132;
    const maxOuterR = 216;
    const stepDeg = 360 / 27;
    const gapDeg = 1.6;

    const parts = [];

    [130, 173, 216].forEach((r) => {
      parts.push(
        `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="rgba(168,198,178,0.10)" stroke-dasharray="3 5" />`
      );
    });

    [0, 9, 18].forEach((idx) => {
      const ang = idx * stepDeg;
      const p1 = polarToCartesian(cx, cy, innerR - 6, ang);
      const p2 = polarToCartesian(cx, cy, maxOuterR + 18, ang);
      parts.push(
        `<line x1="${p1.x.toFixed(1)}" y1="${p1.y.toFixed(1)}" x2="${p2.x.toFixed(1)}" y2="${p2.y.toFixed(1)}" stroke="rgba(168,198,178,0.22)" stroke-width="1" />`
      );
    });

    senses.forEach((sense, i) => {
      const startDeg = i * stepDeg + gapDeg / 2;
      const endDeg = (i + 1) * stepDeg - gapDeg / 2;
      const midDeg = (startDeg + endDeg) / 2;
      const isUnconnected = sense.provenance === "unconnected" || sense.score === null;
      const rOuter = isUnconnected
        ? minOuterR + 18
        : minOuterR + (sense.score / 100) * (maxOuterR - minOuterR);
      const baseColor = CLUSTER_COLORS[sense.cluster] || "#74b383";
      const isSelected = state.selectedSenseNumber === sense.number;
      const isDimmed =
        state.activeClusterFilter !== "all" && sense.cluster !== state.activeClusterFilter;
      const isSurprising = !isUnconnected && Math.abs(sense.surprise_z || 0) > 1.5;

      const wedgePath = describeArcWedge(cx, cy, innerR, rOuter, startDeg, endDeg);
      const hitPath = describeArcWedge(cx, cy, innerR, maxOuterR + 24, startDeg, endDeg);
      const labelPos = polarToCartesian(cx, cy, maxOuterR + 16, midDeg);
      const surpriseDot = isSurprising
        ? (() => {
            const sp = polarToCartesian(cx, cy, rOuter + 7, midDeg);
            return `<circle cx="${sp.x.toFixed(1)}" cy="${sp.y.toFixed(1)}" r="4" fill="#cf6a4b" stroke="#0c100f" stroke-width="1.2" />`;
          })()
        : "";

      const arcMarkup = isUnconnected
        ? `<path class="wedge-arc" d="${wedgePath}" fill="rgba(168,198,178,0.03)" stroke="rgba(168,198,178,0.34)" stroke-dasharray="3 3" stroke-width="1" />`
        : `<path class="wedge-arc" d="${wedgePath}" fill="${baseColor}" fill-opacity="${sense.score < 45 ? 0.52 : 0.78}" stroke="rgba(12,16,15,0.85)" stroke-width="1" />`;

      parts.push(`
        <g class="ring-wedge ${isSelected ? "selected" : ""} ${isDimmed ? "dimmed" : ""}" data-sense="${sense.number}" tabindex="0" role="button" aria-label="Sense ${sense.number}: ${sense.nidra_sense}, ${isUnconnected ? "unconnected" : `score ${sense.score}`}">
          <path class="wedge-hit" d="${hitPath}" fill="transparent" />
          ${arcMarkup}
          ${surpriseDot}
          <text x="${labelPos.x.toFixed(1)}" y="${labelPos.y.toFixed(1)}" text-anchor="middle" dominant-baseline="central" fill="${isSelected ? "#ffffff" : isUnconnected ? "#5e6d65" : "#8fa096"}" font-family="JetBrains Mono, monospace" font-size="${isSelected ? "11.5" : "10"}" font-weight="${isSelected ? "600" : "400"}">${sense.number}</text>
        </g>
      `);
    });

    const witnessSelected = state.selectedSenseNumber === 27.5;
    parts.push(`
      <g class="witness-core" id="ring-witness-core" tabindex="0" role="button" aria-label="Sense 27.5: Sakshi Witness Seat">
        <circle class="core-aura" cx="${cx}" cy="${cy}" r="82" fill="rgba(216,157,84,0.09)" stroke="rgba(216,157,84,0.34)" stroke-width="${witnessSelected ? 2.2 : 1.2}" />
        <circle cx="${cx}" cy="${cy}" r="64" fill="#111716" stroke="rgba(168,198,178,0.22)" stroke-width="1" />
        <text x="${cx}" y="${cy - 14}" text-anchor="middle" fill="#d89d54" font-family="JetBrains Mono, monospace" font-size="11" letter-spacing="1.4">SENSE 0.5</text>
        <text x="${cx}" y="${cy + 7}" text-anchor="middle" fill="#f1f5f2" font-family="Cormorant Garamond, Georgia, serif" font-size="22" font-weight="600">Sakshi</text>
        <text x="${cx}" y="${cy + 25}" text-anchor="middle" fill="#8fa096" font-family="IBM Plex Sans, sans-serif" font-size="10.5">Witness Seat</text>
      </g>
    `);

    svg.innerHTML = parts.join("");

    svg.querySelectorAll(".ring-wedge").forEach((el) => {
      const pick = () => {
        state.selectedSenseNumber = Number(el.dataset.sense);
        renderNidraRing();
        renderChannelDrawer();
        highlightMatrixRow();
      };
      el.addEventListener("click", pick);
      el.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          pick();
        }
      });
    });

    const core = document.getElementById("ring-witness-core");
    if (core) {
      core.addEventListener("click", () => {
        state.selectedSenseNumber = 27.5;
        renderNidraRing();
        renderChannelDrawer();
        highlightMatrixRow();
      });
    }
  }

  function renderChannelDrawer() {
    const drawer = document.getElementById("channel-drawer");
    if (state.selectedSenseNumber === 27.5) {
      const ws = state.snapshot.witness_seat;
      const prompt = ws.prompts[state.promptIndex % ws.prompts.length];
      drawer.innerHTML = `
        <div>
          <div class="drawer-kicker">
            <span class="eyebrow-tag mono">SENSE 27.5 · SOVEREIGN OBSERVER</span>
            <span class="prov-badge prov-manual">UNSCORED SEAT</span>
          </div>
          <h3 class="drawer-title">${ws.name}</h3>
          <p class="drawer-indicator">You sitting behind the glass—outside the telemetry, holding the helm.</p>
        </div>
        <div class="nidra-note-box">“${prompt}”</div>
        <div class="drawer-detail">
          In a 27.5-sense Yoga Nidra rotation, attention moves through the outer watershed (1–9), the civic gut (10–18), and the magnetosphere &amp; orbital shells (19–27), returning here so the instrument never hijacks the observer.
        </div>
        <div class="drawer-footer">
          <span class="mono">Observer: ${ws.observer_label}</span>
          <a href="#witness-seat">Drop a Quorum Secretion ↓</a>
        </div>
      `;
      return;
    }

    const sense =
      state.snapshot.senses.find((s) => s.number === state.selectedSenseNumber) ||
      state.snapshot.senses[0];
    const cluster = state.snapshot.clusters[sense.cluster];
    const isUnconnected = sense.provenance === "unconnected" || sense.value === null;
    const provLabels = {
      live: "Live API Feed",
      biotelemetry: "Live Biotelemetry",
      manual: "Opt-In Local Node",
      computed: "Computed Index",
      baseline_seed: "Regional Pilot Seed",
      unconnected: "Open Socket · Unconnected",
    };

    const zStr =
      sense.surprise_z !== null && sense.surprise_z !== undefined
        ? `${sense.surprise_z >= 0 ? "+" : ""}${Number(sense.surprise_z).toFixed(2)}σ`
        : "—";
    const isExternal = sense.source_url && sense.source_url.startsWith("http");

    drawer.innerHTML = `
      <div>
        <div class="drawer-kicker">
          <span class="eyebrow-tag mono">SENSE ${sense.number} / 27 · CLUSTER ${cluster.roman}</span>
          <span class="prov-badge prov-${sense.provenance}">${provLabels[sense.provenance] || sense.provenance}</span>
        </div>
        <h3 class="drawer-title">${sense.nidra_sense}</h3>
        <p class="drawer-indicator">${sense.indicator}</p>
      </div>

      <div class="drawer-metrics">
        <div class="stat-box">
          <span class="label">Observed Reading</span>
          <span class="val">${isUnconnected ? "—" : sense.value} <small style="font-size:12px;color:var(--text-muted)">${isUnconnected ? "unmeasured" : sense.unit}</small></span>
        </div>
        <div class="stat-box">
          <span class="label">Normalized Vitality</span>
          <span class="val">${isUnconnected ? "—" : sense.score}${isUnconnected ? "" : '<small style="font-size:12px;color:var(--text-muted)">/100</small>'}</span>
          <span class="status-tag status-${sense.status}" style="margin-left:6px">${sense.status}</span>
        </div>
        <div class="stat-box">
          <span class="label">Active-Inference Prior</span>
          <span class="val" style="font-size:15px">${sense.prior_predicted !== null && sense.prior_predicted !== undefined ? `${sense.prior_predicted} ${sense.unit}` : "—"}</span>
        </div>
        <div class="stat-box">
          <span class="label">Prediction Surprise</span>
          <span class="val" style="font-size:15px;color:${!isUnconnected && Math.abs(sense.surprise_z || 0) > 1.5 ? "var(--sig-mob)" : "var(--text-primary)"}">${zStr}</span>
        </div>
      </div>

      <div class="nidra-note-box">“${sense.nidra_note}”</div>

      <div class="drawer-detail">
        <strong>Telemetry Note:</strong> ${escapeHtml(sense.detail)}
        ${sense.latency_ms ? `<span class="mono muted"> · ${sense.latency_ms} ms</span>` : ""}
      </div>

      <div class="drawer-footer">
        <span class="mono">${escapeHtml(sense.source_label)} · ${sense.cadence}</span>
        ${
          sense.number === 18
            ? `<a href="#biotelemetry-node">Connect Live Biotelemetry / HRV ↓</a>`
            : isExternal
            ? `<a href="${sense.source_url}" target="_blank" rel="noopener">Open Source Feed ↗</a>`
            : `<a href="${sense.source_url || "#witness-seat"}">Jump to Instrument ↓</a>`
        }
      </div>
    `;
  }

  function renderMatrix() {
    const cols = document.getElementById("cluster-columns");
    const snap = state.snapshot;
    const prop = snap.active_inference.proprioception;
    document.getElementById("matrix-summary").textContent =
      `${prop.connected_channels}/27 connected · ${prop.unconnected_nodes || 0} open sockets · Epistemic Integrity ${Math.round(
        prop.epistemic_integrity * 100
      )}%`;

    const provSym = (p) => {
      if (p === "live") return "● live";
      if (p === "biotelemetry") return "♥ live bio";
      if (p === "manual") return "◆ local";
      if (p === "computed") return "◈ calc";
      if (p === "unconnected") return "◌ open socket";
      return "○ pilot seed";
    };

    cols.innerHTML = Object.values(snap.clusters)
      .map((cluster) => {
        const items = snap.senses.filter((s) => s.cluster === cluster.id);
        return `
          <div class="cluster-col">
            <div class="cluster-col-head">
              <span class="cluster-col-title" style="color:${cluster.color}">${cluster.roman} · ${cluster.name}</span>
              <span class="mono" style="font-size:12px">${cluster.score !== null ? `${cluster.score}/100` : "open"}</span>
            </div>
            ${items
              .map((s) => {
                const isUnconn = s.provenance === "unconnected" || s.value === null;
                return `
                  <button type="button" class="sense-row ${isUnconn ? "unconnected" : ""} ${state.selectedSenseNumber === s.number ? "active" : ""}" data-sense="${s.number}">
                    <span class="sense-num">${String(s.number).padStart(2, "0")}</span>
                    <span>
                      <span class="sense-name">${s.nidra_sense}</span>
                      <span class="sense-raw">${isUnconn ? "— · " : `${s.value} ${s.unit} · `}${provSym(s.provenance)}</span>
                    </span>
                    <span class="sense-score-pill status-${s.status}">${isUnconn ? "open" : s.score}</span>
                  </button>
                `;
              })
              .join("")}
          </div>
        `;
      })
      .join("");

    cols.querySelectorAll(".sense-row").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.selectedSenseNumber = Number(btn.dataset.sense);
        renderNidraRing();
        renderChannelDrawer();
        highlightMatrixRow();
      });
    });
  }

  function highlightMatrixRow() {
    document.querySelectorAll(".sense-row").forEach((btn) => {
      btn.classList.toggle("active", Number(btn.dataset.sense) === state.selectedSenseNumber);
    });
  }

  function renderOrbitalSimulator() {
    const orb = state.snapshot.orbital;
    if (!state.orbitalVectors) {
      state.orbitalVectors = { ...orb.actor_incentives };
    }

    const container = document.getElementById("orbital-sliders");
    container.innerHTML = ORBITAL_SLIDER_DEFS.map((def) => {
      const val = state.orbitalVectors[def.key];
      return `
        <div class="slider-row">
          <div class="slider-label-line">
            <span>${def.label}</span>
            <strong class="mono" id="orb-val-${def.key}">${Math.round(val * 100)}%</strong>
          </div>
          <input type="range" min="0" max="100" value="${Math.round(val * 100)}" data-orb-key="${def.key}" />
          <span class="slider-hint">${def.hint}</span>
        </div>
      `;
    }).join("");

    container.querySelectorAll("input[data-orb-key]").forEach((input) => {
      input.addEventListener("input", () => {
        const key = input.dataset.orbKey;
        state.orbitalVectors[key] = Number(input.value) / 100;
        document.getElementById(`orb-val-${key}`).textContent = `${input.value}%`;
        updateOrbitalCalculation();
      });
    });

    document.getElementById("orbital-facts").innerHTML = `
      <span>Active Catalog: <strong>${orb.active_objects.toLocaleString()}</strong> sats</span>
      <span>Live NOAA Kp: <strong>${orb.kp_index}</strong></span>
      <span>Solar Wind: <strong>${orb.solar_wind_kms} km/s</strong></span>
    `;

    updateOrbitalCalculation();
  }

  function updateOrbitalCalculation() {
    const orb = state.snapshot.orbital;
    const v = state.orbitalVectors;
    const baseVec = orb.actor_incentives;
    const baseStress =
      baseVec.commercial_saturation * 0.40 +
      baseVec.gray_zone_blinding * 0.20 +
      baseVec.asymmetric_asat_denial * 0.22 +
      baseVec.solar_cme_multiplier * 0.18;

    const curStress =
      v.commercial_saturation * 0.40 +
      v.gray_zone_blinding * 0.20 +
      v.asymmetric_asat_denial * 0.22 +
      v.solar_cme_multiplier * 0.18;

    const stressDelta = curStress - baseStress;
    const simDays = clamp(orb.baseline_crash_days * Math.exp(-2.35 * stressDelta), 0.15, 18.0);
    const simHours = simDays * 24;
    const shellLoadPct = Math.round(clamp(curStress * 108, 6, 100));

    let tag = "Nominal";
    let cls = "status-nominal";
    if (simDays < 1.0) {
      tag = "Cascade Threshold";
      cls = "status-redline";
    } else if (simDays < 2.5) {
      tag = "Fragile Margin";
      cls = "status-elevated";
    } else if (simDays < 6.0) {
      tag = "Tightening Shell";
      cls = "status-watch";
    }

    document.getElementById("crash-days-val").textContent = `${simDays.toFixed(2)} d`;
    document.getElementById("crash-hours-val").textContent = `${simHours.toFixed(1)} hours without avoidance`;
    document.getElementById("shell-load-val").textContent = `${shellLoadPct}%`;
    const tagEl = document.getElementById("shell-status-tag");
    tagEl.textContent = tag;
    tagEl.className = `status-tag ${cls}`;
    document.getElementById("orbital-heatbar-fill").style.width = `${shellLoadPct}%`;
  }

  function renderAqPanel() {
    const aq = state.snapshot.agency_quotient;
    if (!state.aqOverrides) {
      state.aqOverrides = { ...aq.sub_indices };
    }

    const sandboxBtn = document.getElementById("aq-sandbox-toggle");
    sandboxBtn.textContent = state.aqSandboxMode ? "Exit Sandbox" : "What-If Sandbox";
    sandboxBtn.classList.toggle("primary-btn", state.aqSandboxMode);
    sandboxBtn.classList.toggle("ghost-btn", !state.aqSandboxMode);
    document.getElementById("aq-reset").classList.toggle("hidden", !state.aqSandboxMode);

    const container = document.getElementById("aq-sliders");
    container.innerHTML = AQ_SLIDER_DEFS.map((def) => {
      const measuredVal = aq.sub_indices[def.key];
      const val = state.aqSandboxMode ? state.aqOverrides[def.key] ?? 0.6 : measuredVal;
      const isUnconn = measuredVal === null || measuredVal === undefined;
      const disabled = !state.aqSandboxMode;
      const displayVal =
        !state.aqSandboxMode && isUnconn
          ? "Unconnected"
          : `${Math.round((val ?? 0.6) * 100)}${state.aqSandboxMode && isUnconn ? " (what-if)" : ""}`;

      return `
        <div class="slider-row ${!state.aqSandboxMode && isUnconn ? "unconnected-row" : ""}">
          <div class="slider-label-line">
            <span>${def.label}</span>
            <strong class="mono" id="aq-val-${def.key}">${displayVal}</strong>
          </div>
          <input type="range" min="10" max="98" value="${Math.round((val ?? 0.5) * 100)}" data-aq-key="${def.key}" ${disabled ? "disabled" : ""} />
          <span class="slider-hint">${def.hint}</span>
        </div>
      `;
    }).join("");

    if (state.aqSandboxMode) {
      container.querySelectorAll("input[data-aq-key]").forEach((input) => {
        input.addEventListener("input", () => {
          const key = input.dataset.aqKey;
          state.aqOverrides[key] = Number(input.value) / 100;
          const isOrigUnconn = aq.sub_indices[key] === null || aq.sub_indices[key] === undefined;
          document.getElementById(`aq-val-${key}`).textContent =
            `${input.value}${isOrigUnconn ? " (what-if)" : ""}`;
          updateAqReadout();
          renderEndocrineStrip();
          renderHeaderAndAmbient();
        });
      });
    }

    updateAqReadout();
  }

  function updateAqReadout() {
    const aq = state.snapshot.agency_quotient;
    const sourceObj = state.aqSandboxMode ? state.aqOverrides : aq.sub_indices;
    const vals = Object.values(sourceObj).filter((v) => v !== null && v !== undefined);

    if (!vals.length) {
      document.getElementById("aq-score-val").textContent = "—";
      document.getElementById("aq-headline").textContent = aq.headline;
      return;
    }

    const score = Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 100);
    document.getElementById("aq-score-val").textContent = `${score}/100`;
    document.getElementById("aq-headline").textContent = state.aqSandboxMode
      ? `What-If Sandbox active across ${vals.length}/4 signals (not modifying saved telemetry).`
      : `${vals.length}/4 connected AQ signals active · ${
          score >= 68
            ? "Constructive bets on tomorrow outpacing passive dread."
            : score >= 52
            ? "Balanced adaptive agency alongside real external friction."
            : "Agency margin compressed—favor recovery and low-stakes mutual aid."
        }`;
  }

  function renderBiotelemetryPanel() {
    const ctrl = window.BiotelemetryNode;
    const reading = ctrl.reading;
    const st = ctrl.getStatus();
    const panel = document.getElementById("bio-status-panel");
    const disBtn = document.getElementById("bio-disconnect-btn");
    const bleSupport = document.getElementById("bio-ble-support");
    const bleBtn = document.getElementById("bio-ble-btn");

    bleSupport.textContent = st.bluetoothConnected
      ? `Streaming from ${st.deviceName || "BLE Strap"} (${st.rrCount} RR samples)`
      : st.bluetoothSupported
      ? "Web Bluetooth ready (Chrome/Edge)"
      : "Requires Chrome/Edge over HTTPS or localhost";

    bleBtn.textContent = st.bluetoothConnected ? "Disconnect BLE Strap" : "Pair BLE HR / HRV Strap";
    disBtn.classList.toggle("hidden", !reading && !st.bluetoothConnected && !st.bridgeActive);

    if (!reading) {
      panel.className = "bio-status-panel";
      panel.innerHTML = `
        <div>
          <span class="status-tag status-unconnected">NOT CONNECTED</span>
          <div style="margin-top:5px;font-size:12.5px;color:var(--text-secondary)">
            Sense 18 (Somatic Rest / Recovery) is an open socket—nothing is simulated for you.
          </div>
        </div>
      `;
    } else {
      panel.className = "bio-status-panel connected";
      const spark = buildHrSparkline(st.bpmHistory);
      panel.innerHTML = `
        <div>
          <span class="prov-badge ${reading.mode === "ble_live" || reading.mode === "local_bridge" ? "prov-biotelemetry" : "prov-manual"}">
            ${escapeHtml(reading.source_label)}
          </span>
          <div class="bio-metrics-strip" style="margin-top:8px">
            <div class="bio-metric-pill">
              <span>Readiness</span>
              <strong>${reading.readiness}/100</strong>
            </div>
            <div class="bio-metric-pill">
              <span>HRV (RMSSD)</span>
              <strong>${reading.hrv_ms !== null && reading.hrv_ms !== undefined ? `${reading.hrv_ms} ms` : "—"}</strong>
            </div>
            <div class="bio-metric-pill">
              <span>Heart Rate</span>
              <strong>${reading.bpm !== null && reading.bpm !== undefined ? `${reading.bpm} bpm` : "—"}</strong>
            </div>
            <div class="bio-metric-pill">
              <span>Sleep</span>
              <strong>${reading.sleep_hours !== null && reading.sleep_hours !== undefined ? `${reading.sleep_hours} h` : "—"}</strong>
            </div>
          </div>
        </div>
        ${spark}
      `;
    }

    document.querySelectorAll(".bio-tab").forEach((t) => {
      t.classList.toggle("active", t.dataset.bioTab === state.activeBioTab);
    });
    document.querySelectorAll(".bio-pane").forEach((p) => {
      p.classList.toggle("hidden", p.dataset.bioPane !== state.activeBioTab);
    });
  }

  function buildHrSparkline(bpmHistory) {
    if (!bpmHistory || bpmHistory.length < 2) return "";
    const w = 110;
    const h = 38;
    const min = Math.min(...bpmHistory) - 3;
    const max = Math.max(...bpmHistory) + 3;
    const pts = bpmHistory
      .map((b, idx) => {
        const x = (idx / (bpmHistory.length - 1)) * w;
        const y = h - ((b - min) / Math.max(1, max - min)) * h;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");
    return `
      <svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" aria-label="Live heart rate waveform">
        <polyline fill="none" stroke="#d89d54" stroke-width="2" points="${pts}" />
      </svg>
    `;
  }

  function showBioFeedback(msg, isError = false) {
    const el = document.getElementById("bio-feedback");
    el.textContent = msg;
    el.classList.remove("hidden", "error");
    if (isError) el.classList.add("error");
  }

  function renderWitnessSeat() {
    const ws = state.snapshot.witness_seat;
    document.getElementById("witness-prompt").textContent =
      ws.prompts[state.promptIndex % ws.prompts.length];

    const combined = [
      ...state.localQuorum.map((q) => ({ ...q, local: true })),
      ...(ws.quorum_secretions || []).map((q) => ({ ...q, local: false })),
    ].slice(0, 6);

    document.getElementById("quorum-count-label").textContent =
      state.localQuorum.length > 0
        ? `${state.localQuorum.length} local secretion${state.localQuorum.length === 1 ? "" : "s"} active`
        : "Saved locally · exportable to repo";

    const logEl = document.getElementById("quorum-log");
    logEl.innerHTML = combined
      .map(
        (entry) => `
        <li>
          <span><strong style="text-transform:capitalize;color:var(--sig-coreg)">${escapeHtml(entry.posture)}</strong>${entry.note ? ` — ${escapeHtml(entry.note)}` : ""}</span>
          <span class="mono muted">${entry.local ? "local" : "logged"}</span>
        </li>
      `
      )
      .join("");
  }

  function renderActiveInferencePanel() {
    const ai = state.snapshot.active_inference;
    const prop = ai.proprioception;
    document.getElementById("ai-cycle-label").textContent = `Cycle #${ai.cycles}`;

    document.getElementById("ai-stats-grid").innerHTML = `
      <div class="ai-stat">
        <span>Connected / Live</span>
        <strong>${prop.connected_channels}/27 (${prop.live_feeds} live)</strong>
      </div>
      <div class="ai-stat">
        <span>Open Sockets</span>
        <strong>${prop.unconnected_nodes || 0}</strong>
      </div>
      <div class="ai-stat">
        <span>Calibration</span>
        <strong>${Math.round(ai.calibration_score * 100)}%</strong>
      </div>
      <div class="ai-stat">
        <span>Peak Surprise</span>
        <strong>${ai.max_surprise_z.toFixed(2)}σ</strong>
      </div>
    `;

    const sList = document.getElementById("surprise-list");
    if (ai.surprises && ai.surprises.length > 0 && !state.snapshot.region.isCustomCity) {
      sList.innerHTML = ai.surprises
        .map(
          (sp) => `
          <div class="surprise-item">
            <span><strong>#${sp.number} ${sp.nidra_sense}</strong> · obs ${sp.observed} vs prior ${sp.predicted} ${sp.unit}</span>
            <span class="mono" style="color:var(--sig-mob)">${sp.z_signed >= 0 ? "+" : ""}${sp.z_signed}σ</span>
          </div>
        `
        )
        .join("");
    } else if (state.snapshot.region.isCustomCity) {
      sList.innerHTML = `
        <div class="surprise-calm">
          Custom city mode (${escapeHtml(state.snapshot.region.label)}): live local telemetry is fetched fresh in your browser; multi-cycle active-inference priors are maintained on the server-scheduled Eugene pilot.
        </div>
      `;
    } else {
      sList.innerHTML = `
        <div class="surprise-calm">
          Quiet active-inference equilibrium: all connected channels are moving within expected priors (|z| ≤ 1.5).
        </div>
      `;
    }

    const couplings = ai.couplings;
    const cMeta = document.getElementById("couplings-meta");
    const cPanel = document.getElementById("couplings-panel");
    if (couplings) {
      cMeta.textContent = `${couplings.sample_count} longitudinal cycle${couplings.sample_count === 1 ? "" : "s"} in history.jsonl`;
      if (couplings.status === "accumulating_history") {
        const pct = Math.min(100, Math.round((couplings.sample_count / Math.max(1, couplings.min_samples)) * 100));
        cPanel.innerHTML = `
          <div class="history-progress-box">
            <div style="display:flex;justify-content:space-between;gap:8px">
              <span>Accumulating longitudinal memory (${couplings.sample_count}/${couplings.min_samples} cycles)</span>
              <span class="mono">${pct}%</span>
            </div>
            <div class="meter-track">
              <div class="meter-fill" style="width:${pct}%;background:var(--sig-torpor)"></div>
            </div>
            <div class="muted" style="font-size:11.5px">
              ${escapeHtml(couplings.note)}
            </div>
          </div>
        `;
      } else if (couplings.couplings && couplings.couplings.length > 0) {
        cPanel.innerHTML = couplings.couplings
          .map((c) => {
            const arrow = c.lag_cycles > 0 ? `→ (+${c.lag_hours}h) →` : "↔";
            const rStr = `${c.r >= 0 ? "+" : ""}${c.r.toFixed(2)}`;
            return `
              <div class="coupling-card ${c.cross_domain ? "cross-domain" : ""}">
                <span>
                  <strong>#${c.source_number} ${escapeHtml(c.source_name)}</strong>
                  <span class="mono muted"> ${arrow} </span>
                  <strong>#${c.target_number} ${escapeHtml(c.target_name)}</strong>
                </span>
                <span class="coupling-badges">
                  ${c.cross_domain ? '<span class="cross-domain-pill">CROSS-DOMAIN</span>' : ""}
                  <span class="corr-pill ${c.direction}">r = ${rStr}</span>
                  <span class="mono muted" style="font-size:11px">n=${c.n}</span>
                </span>
              </div>
            `;
          })
          .join("");
      } else {
        cPanel.innerHTML = `
          <div class="surprise-calm">
            ${escapeHtml(couplings.note || "No statistically significant cross-channel couplings yet (|r| >= 0.48, t >= 2.2).")}
          </div>
        `;
      }
    }

    const pulseList = document.getElementById("pulse-log-list");
    if (state.pulseLog && state.pulseLog.length > 0) {
      pulseList.innerHTML = state.pulseLog
        .slice(0, 6)
        .map(
          (entry) => `
          <div class="pulse-entry">
            <p>“${escapeHtml(entry.utterance)}”</p>
            <time>${formatRelativeTime(entry.timestamp)} · score ${entry.composite_score ?? "--"} · ${entry.source || "witness"}</time>
          </div>
        `
        )
        .join("");
    } else {
      pulseList.innerHTML = `<p class="muted" style="margin:6px 0 0;font-size:12.5px">No Amber Chamber pulses logged yet.</p>`;
    }
  }

  function stepRotation(delta) {
    const order = [...Array.from({ length: 27 }, (_, i) => i + 1), 27.5];
    const idx = order.indexOf(state.selectedSenseNumber);
    const nextIdx = (idx + delta + order.length) % order.length;
    state.selectedSenseNumber = order[nextIdx];
    renderNidraRing();
    renderChannelDrawer();
    highlightMatrixRow();
  }

  function toggleAutoRotation() {
    const btn = document.getElementById("rotate-toggle");
    if (state.rotating) {
      clearInterval(state.rotateTimer);
      state.rotating = false;
      btn.textContent = "Rotate Scan";
      btn.classList.remove("active");
    } else {
      state.rotating = true;
      btn.textContent = "Pause Scan";
      btn.classList.add("active");
      stepRotation(1);
      state.rotateTimer = setInterval(() => stepRotation(1), 3200);
    }
  }

  async function selectCity(place) {
    const statusEl = document.getElementById("city-status");
    const resultsEl = document.getElementById("city-results");
    resultsEl.classList.add("hidden");
    statusEl.textContent = `Fetching live watershed feeds for ${place.label} (Open-Meteo weather/AQI/soil, GBIF bio-chorus, nearby USGS river gauges)…`;

    try {
      const customSnap = await window.WatershedClient.fetchCitySnapshot(state.baseSnapshot, place);
      state.citySnapshot = customSnap;
      saveCity(place);
      state.aqSandboxMode = false;
      applyPersonalBiotelemetryToSnapshot();
      const prop = state.snapshot.active_inference.proprioception;
      statusEl.textContent =
        `Live watershed active: ${place.label} (${place.latitude.toFixed(2)}°, ${place.longitude.toFixed(2)}°) · ` +
        `${prop.live_feeds} live feeds connected, ${prop.unconnected_nodes} unmeasured local channels left open.`;
      // Focus first live local biophysical sense
      const firstLive = state.snapshot.senses.find((s) => s.cluster === "biophysical" && s.provenance === "live");
      if (firstLive) state.selectedSenseNumber = firstLive.number;
      renderAll();
    } catch (err) {
      statusEl.textContent = `Could not fetch city telemetry: ${err.message}`;
    }
  }

  function resetToEugenePilot() {
    saveCity(null);
    state.citySnapshot = JSON.parse(JSON.stringify(state.baseSnapshot));
    state.aqSandboxMode = false;
    applyPersonalBiotelemetryToSnapshot();
    document.getElementById("city-input").value = "";
    document.getElementById("city-results").classList.add("hidden");
    document.getElementById("city-status").textContent =
      "Viewing Eugene / Lane County Pilot · Type any city to pull live local weather, AQI, soil moisture, bio-chorus & nearby US river gauges.";
    renderAll();
  }

  async function handleCitySearch() {
    const input = document.getElementById("city-input");
    const resultsEl = document.getElementById("city-results");
    const statusEl = document.getElementById("city-status");
    const q = input.value.trim();
    if (q.length < 2) {
      statusEl.textContent = "Type at least 2 characters to search for a city.";
      return;
    }

    statusEl.textContent = `Searching "${q}"…`;
    try {
      const matches = await window.WatershedClient.searchCities(q);
      if (!matches.length) {
        resultsEl.classList.add("hidden");
        statusEl.textContent = `No matching cities found for "${q}". Try adding a state or country.`;
        return;
      }
      if (matches.length === 1) {
        await selectCity(matches[0]);
        return;
      }
      resultsEl.innerHTML = matches
        .map(
          (m, idx) => `
          <button type="button" class="city-option" data-idx="${idx}">
            <span><strong>${escapeHtml(m.name)}</strong>${m.admin1 ? `, ${escapeHtml(m.admin1)}` : ""}${m.country ? ` · ${escapeHtml(m.country)}` : ""}</span>
            <span class="mono muted">${m.latitude.toFixed(2)}°, ${m.longitude.toFixed(2)}°</span>
          </button>
        `
        )
        .join("");
      resultsEl.classList.remove("hidden");
      statusEl.textContent = `Select a watershed from the ${matches.length} matches below:`;
      resultsEl.querySelectorAll(".city-option").forEach((btn) => {
        btn.addEventListener("click", () => selectCity(matches[Number(btn.dataset.idx)]));
      });
    } catch (err) {
      statusEl.textContent = `City search failed: ${err.message}`;
    }
  }

  function handleGeolocate() {
    const statusEl = document.getElementById("city-status");
    if (!navigator.geolocation) {
      statusEl.textContent = "Browser geolocation is not available—type your city above instead.";
      return;
    }
    statusEl.textContent = "Requesting browser coordinates…";
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const { latitude, longitude } = pos.coords;
        await selectCity({
          id: `coords-${latitude.toFixed(2)}-${longitude.toFixed(2)}`,
          name: "Your Watershed",
          label: `Local Coordinates (${latitude.toFixed(2)}°, ${longitude.toFixed(2)}°)`,
          country_code: longitude < -65 && longitude > -170 && latitude > 18 && latitude < 72 ? "US" : "",
          latitude,
          longitude,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
        });
      },
      (err) => {
        statusEl.textContent = `Location permission declined (${err.message}). Type your city above instead.`;
      },
      { timeout: 8000 }
    );
  }

  function exportManualFieldLog() {
    const ws = state.snapshot.witness_seat;
    const bio = window.BiotelemetryNode.reading;
    const payload = {
      updated_at: new Date().toISOString(),
      observer: ws.observer_label || "Sovereign Observer",
      somatic_readiness: bio ? bio.readiness : null,
      hrv_ms: bio ? bio.hrv_ms : null,
      sleep_hours: bio ? bio.sleep_hours : null,
      mutual_aid_observation: state.snapshot.agency_quotient.sub_indices.mutual_aid_index,
      noetic_field_observation: state.snapshot.senses.find((s) => s.number === 27)?.value ?? null,
      quorum_secretions: [...state.localQuorum, ...(ws.quorum_secretions || [])].slice(0, 12),
      field_notes: ws.field_notes || [],
    };
    const blob = new Blob([JSON.stringify(payload, null, 2) + "\n"], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "manual-field-log.json";
    a.click();
    URL.revokeObjectURL(url);
  }

  function bindGlobalEvents() {
    // City locator events
    document.getElementById("city-search-btn").addEventListener("click", handleCitySearch);
    document.getElementById("city-input").addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        handleCitySearch();
      } else if (e.key === "Escape") {
        document.getElementById("city-results").classList.add("hidden");
      }
    });
    document.getElementById("geo-locate-btn").addEventListener("click", handleGeolocate);
    document.getElementById("reset-eugene-btn").addEventListener("click", resetToEugenePilot);

    document.addEventListener("click", (e) => {
      const wrap = document.querySelector(".city-search-wrap");
      if (wrap && !wrap.contains(e.target)) {
        document.getElementById("city-results").classList.add("hidden");
      }
    });

    // Dual-lens toggle
    document.querySelectorAll(".lens-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.activeLens = btn.dataset.lens;
        renderBriefingBar();
      });
    });

    // Cluster filter pills
    document.querySelectorAll("#cluster-pills .pill-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.activeClusterFilter = btn.dataset.cluster;
        document.querySelectorAll("#cluster-pills .pill-btn").forEach((b) =>
          b.classList.toggle("active", b === btn)
        );
        renderNidraRing();
      });
    });

    document.getElementById("rotate-prev").addEventListener("click", () => stepRotation(-1));
    document.getElementById("rotate-next").addEventListener("click", () => stepRotation(1));
    document.getElementById("rotate-toggle").addEventListener("click", toggleAutoRotation);

    document.getElementById("orbital-reset").addEventListener("click", () => {
      state.orbitalVectors = { ...state.snapshot.orbital.actor_incentives };
      renderOrbitalSimulator();
    });

    // AQ What-If Sandbox toggle
    document.getElementById("aq-sandbox-toggle").addEventListener("click", () => {
      state.aqSandboxMode = !state.aqSandboxMode;
      if (state.aqSandboxMode) {
        const base = state.snapshot.agency_quotient.sub_indices;
        state.aqOverrides = {
          future_horizon_ratio: base.future_horizon_ratio ?? 0.65,
          micro_formation_velocity: base.micro_formation_velocity ?? 0.65,
          mutual_aid_index: base.mutual_aid_index ?? 0.65,
          somatic_recovery_proxy: base.somatic_recovery_proxy ?? 0.65,
        };
      } else {
        state.aqOverrides = { ...state.snapshot.agency_quotient.sub_indices };
      }
      renderAqPanel();
      renderEndocrineStrip();
      renderHeaderAndAmbient();
    });

    document.getElementById("aq-reset").addEventListener("click", () => {
      state.aqSandboxMode = false;
      state.aqOverrides = { ...state.snapshot.agency_quotient.sub_indices };
      renderAqPanel();
      renderEndocrineStrip();
      renderHeaderAndAmbient();
    });

    document.getElementById("reset-sim-btn").addEventListener("click", () => {
      state.aqSandboxMode = false;
      state.aqOverrides = { ...state.snapshot.agency_quotient.sub_indices };
      state.localQuorum = [];
      saveLocalQuorum([]);
      renderAqPanel();
      renderWitnessSeat();
      renderEndocrineStrip();
      renderHeaderAndAmbient();
    });

    // Biotelemetry Node events
    document.querySelectorAll(".bio-tab").forEach((tab) => {
      tab.addEventListener("click", () => {
        state.activeBioTab = tab.dataset.bioTab;
        renderBiotelemetryPanel();
      });
    });

    document.getElementById("bio-ble-btn").addEventListener("click", async () => {
      const ctrl = window.BiotelemetryNode;
      if (ctrl.getStatus().bluetoothConnected) {
        ctrl.disconnectBluetooth();
        showBioFeedback("Disconnected Bluetooth heart-rate strap.");
        return;
      }
      try {
        const name = await ctrl.connectBluetooth();
        showBioFeedback(`Connected to ${name}. Listening for live BPM & RR-intervals…`);
      } catch (err) {
        showBioFeedback(err.message, true);
      }
    });

    document.getElementById("bio-file-input").addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const res = await window.BiotelemetryNode.importFile(file);
        showBioFeedback(`Loaded ${file.name} locally → Sense 18 Readiness ${res.readiness}/100.`);
      } catch (err) {
        showBioFeedback(err.message, true);
      }
      e.target.value = "";
    });

    document.getElementById("bio-manual-save").addEventListener("click", () => {
      try {
        window.BiotelemetryNode.setManualMetrics({
          hrvMs: document.getElementById("bio-input-hrv").value,
          sleepHours: document.getElementById("bio-input-sleep").value,
          bpm: document.getElementById("bio-input-bpm").value,
        });
        showBioFeedback("Applied your local biotelemetry to Sense 18 (saved only in this browser).");
      } catch (err) {
        showBioFeedback(err.message, true);
      }
    });

    document.getElementById("bio-bridge-connect").addEventListener("click", async () => {
      const url = document.getElementById("bio-bridge-url").value;
      try {
        await window.BiotelemetryNode.connectLocalBridge(url);
        showBioFeedback(`Connected live JSON bridge (${url}), polling every 15s.`);
      } catch (err) {
        showBioFeedback(`Bridge error: ${err.message}`, true);
      }
    });

    document.getElementById("bio-disconnect-btn").addEventListener("click", () => {
      window.BiotelemetryNode.clearBiotelemetry();
      showBioFeedback("Cleared personal biotelemetry — Sense 18 returned to open socket.");
    });

    // Re-render dashboard whenever live biotelemetry updates (including every BLE heartbeat!)
    window.BiotelemetryNode.onChange(() => {
      applyPersonalBiotelemetryToSnapshot();
      renderAll();
    });

    // Witness seat events
    document.getElementById("next-prompt-btn").addEventListener("click", () => {
      state.promptIndex += 1;
      renderWitnessSeat();
      if (state.selectedSenseNumber === 27.5) renderChannelDrawer();
    });

    document.querySelectorAll("#quorum-buttons .quorum-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const noteInput = document.getElementById("quorum-note-input");
        const entry = {
          timestamp: new Date().toISOString(),
          posture: btn.dataset.posture,
          note: noteInput.value.trim(),
        };
        noteInput.value = "";
        state.localQuorum.unshift(entry);
        state.localQuorum = state.localQuorum.slice(0, 10);
        saveLocalQuorum(state.localQuorum);
        renderWitnessSeat();
        renderEndocrineStrip();
        renderHeaderAndAmbient();
      });
    });

    document.getElementById("export-log-btn").addEventListener("click", exportManualFieldLog);
  }

  async function init() {
    try {
      const { snapshot, pulseLog } = await loadData();
      state.baseSnapshot = snapshot;
      state.citySnapshot = JSON.parse(JSON.stringify(snapshot));
      state.pulseLog = pulseLog;
      state.localQuorum = loadLocalQuorum();

      applyPersonalBiotelemetryToSnapshot();

      const topSurprise = (state.snapshot.active_inference.surprises || [])[0];
      if (topSurprise && topSurprise.number) {
        state.selectedSenseNumber = topSurprise.number;
      } else {
        const lowest = state.snapshot.senses
          .filter((s) => s.score !== null)
          .sort((a, b) => a.score - b.score)[0];
        state.selectedSenseNumber = lowest ? lowest.number : 1;
      }

      bindGlobalEvents();
      renderAll();

      // If the visitor previously picked a custom city, restore it live
      const savedCity = loadSavedCity();
      if (savedCity && savedCity.latitude && savedCity.longitude) {
        document.getElementById("city-input").value = savedCity.name || "";
        selectCity(savedCity);
      }
    } catch (err) {
      document.getElementById("briefing-body").textContent = `Startup error: ${err.message}`;
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();
