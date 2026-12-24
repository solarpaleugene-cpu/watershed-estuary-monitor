# 27.5-Sense Watershed Estuary Monitor

A zero-build, static-first holistic monitoring instrument modeled on a **27.5-sense Yoga Nidra rotation of consciousness**, **active inference**, and **Watershed Estuary / Lichen-Human** co-regulation (Willamette Valley / Lane County, OR pilot).

- **Senses 1–9 (Cluster I — Exteroceptive / Biophysical):** Willamette River flow & turbidity (USGS `14158100`), air temp & barometric pressure (NWS `KEUG`), AQI & root-zone soil moisture (Open-Meteo), Mauna Loa CO₂ (NOAA), watershed nutrients, and regional species richness (GBIF).
- **Senses 10–18 (Cluster II — Interoceptive / Civic-Somatic):** Wastewater viral activity (CDC NWSS), clinical headroom, PNW grid margin, Census rent burden, corridor flow, business entry/exit ratio, mutual-aid index, unemployment, and local node HRV/somatic recovery.
- **Senses 19–27 (Cluster III — Meta-Sensory, Kinetic & Noetic):** Planetary Kp index, L1 solar wind, OVATION aurora (NOAA SWPC), active tracked satellites (CelesTrak), CRASH Clock + Bio-Bloom actor incentive simulator, Agency Quotient (AQ) future-horizon & micro-formation velocity, Synesthetic Coherence (cross-domain variance), and regional noetic pulse.
- **Sense 27.5 (*Sakshi* — The 0.5 Witness Seat):** Never scored automatically. Holds a rotating somatic inquiry prompt and a one-tap quorum secretion check-in (`Grounded`, `Building`, `Stretched`, `Resting`).

---

## Project Layout

```text
watershed-estuary-monitor/
├── .github/workflows/
│   ├── ingest-telemetry.yml   # Runs every 6h: live fetch -> active inference -> endocrine state
│   └── deploy-pages.yml       # Publishes public/ to GitHub Pages
├── config/
│   └── thresholds.json        # Editable 27-sense definitions, weights & baselines
├── scripts/
│   ├── fetch_feeds.py         # Pure stdlib live public API fetchers + graceful fallbacks
│   ├── active_inference.py    # Predict -> Observe -> Measure Surprise (z) -> Update Priors
│   ├── discover_couplings.py  # Longitudinal history.jsonl + lagged cross-channel coupling discovery
│   ├── endocrine_engine.py    # 4 slow-decaying water-column signals (half-lives + torpor)
│   ├── compute_scores.py      # Pipeline orchestrator -> public/data/*.json + bundle.js
│   └── pulse_observer.py      # Optional Gemini witness stanza (only when GEMINI_API_KEY set)
├── public/                    # Static deploy root (GitHub Pages / Cloudflare Pages)
│   ├── index.html
│   ├── css/estuary.css
│   ├── js/app.js
│   └── data/
│       ├── snapshot.json
│       ├── endocrine_state.json
│       ├── priors.json
│       ├── history.jsonl      # Rolling 365-day longitudinal telemetry memory (6h ticks)
│       ├── couplings.json     # Self-discovered cross-channel & lagged empirical couplings
│       ├── manual-field-log.json
│       ├── pulse-log.json
│       ├── bundle.js          # Zero-CORS offline bundle for direct file:// viewing
│       └── channels/
└── tests/
    └── test_pipeline.py
```

---

## Quick Start Locally

No Node build step and no `pip install` packages are required (the Python pipeline uses pure standard library).

1. **Refresh live telemetry:**
   ```bash
   python scripts/compute_scores.py
   ```
   *(Pass `--offline` to run purely against documented baselines.)*
2. **Open the dashboard:**
   - Double-click `public/index.html` directly in your browser (works offline via `bundle.js`), **or**
   - Serve locally:
     ```bash
     python -m http.server 8080 --directory public
     ```
     Then visit `http://localhost:8080`.
3. **Run tests:**
   ```bash
   python -m unittest discover -s tests -v
   ```

---

## Hosting & Embedding on `aidansaxismundi.com` (Squarespace)

### Option A: GitHub Pages (Free + Automatic 6-Hour Telemetry)

1. Create a new public GitHub repository (e.g., `watershed-estuary-monitor`) and push this folder to `main`.
2. In GitHub → **Settings → Pages → Source**, select **GitHub Actions**.
3. In GitHub → **Settings → Actions → General → Workflow permissions**, ensure **Read and write permissions** are enabled so `ingest-telemetry.yml` can commit fresh `public/data/*.json` every 6 hours.
4. *(Optional)* Add a `GEMINI_API_KEY` repository secret if you want the optional Amber Chamber witness log to run when prediction errors cross `|z| > 1.5`.
5. Your live dashboard will deploy to `https://<your-github-username>.github.io/watershed-estuary-monitor/`.

### Option B: Cloudflare Pages

1. Connect the GitHub repository in Cloudflare Pages.
2. Leave **Build command** empty and set **Build output directory** to `public`.
3. Optional custom subdomain: point a CNAME record (`estuary.aidansaxismundi.com`) in your DNS settings to your Cloudflare Pages or GitHub Pages domain.

### Embedding Inside a Squarespace Page

Add a **Code Block** on any page of `aidansaxismundi.com` and paste (note `?embed=1` trims outer chrome for a clean frame):

```html
<iframe
  src="https://<your-hosted-url>/?embed=1"
  title="27.5-Sense Watershed Estuary Monitor"
  style="width: 100%; min-height: 1550px; border: 1px solid rgba(168, 198, 178, 0.2); border-radius: 14px; background: #0c100f;"
  loading="lazy"
></iframe>
```

Or link directly from your Squarespace navigation to a custom subdomain such as `https://estuary.aidansaxismundi.com`.

---

## Updating Your Personal Field Log & Live Biotelemetry

- **Bring Your Own Watershed:** Visitors can type **any city** in the top watershed bar (or click **Use My Location**) to fetch live local temperature, barometric pressure, air quality (AQI), root-zone soil moisture, 30-day GBIF species richness, and nearby US USGS river/turbidity gauges right in the browser. Unmeasured local civic/personal channels stay explicitly **open sockets** (dashed outline on the ring, excluded from averages) rather than simulating data or carrying over Eugene numbers.
- **Personal Biotelemetry (Sense 18 — Never Simulated):** Starts as an open socket for every visitor. Inside the **Personal Nervous System Node** panel you can:
  1. **Live Web Bluetooth (`0x180D` / `0x2A37`):** Pair a Polar H10, Garmin HRM-Pro, Wahoo TICKR, or standard BLE heart-rate strap in Chrome/Edge to stream live BPM + RR-intervals and compute real-time **RMSSD HRV (ms)** locally.
  2. **Import File:** Load a local `.csv` or `.json` export (Garmin, Apple Health, Oura, Polar) entirely on-device.
  3. **Manual Opt-In:** Enter HRV (ms), sleep hours, or resting HR locally in `localStorage`.
  4. **Local JSON Bridge:** Poll any local companion endpoint (e.g., `http://localhost:8766/biotelemetry.json` returning `{"hrv_ms": 58, "bpm": 60, "sleep_hours": 7.5}`) every 15 seconds.
- **Export Field Log:** Click **Export Log JSON** in the **0.5 Witness Seat** to download an updated `manual-field-log.json` for your repo.
