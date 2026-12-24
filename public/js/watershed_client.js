/* ==========================================================================
   Client-Side City / Watershed Resolver & Live Open-Telemetry Fetcher
   Zero API keys, 100% CORS-friendly public APIs:
     - Open-Meteo Geocoding (global city search)
     - Open-Meteo Forecast (live temp, barometric pressure, soil moisture)
     - Open-Meteo Air Quality (live US AQI & PM2.5)
     - USGS OGC Water Data API (live nearby streamflow & turbidity in the US)
     - GBIF Occurrence API (live 30-day local species richness / bio-chorus)
   Honesty rule: Never copy Eugene/Lane County civic seeds to another city;
   unmeasured local channels become explicitly `unconnected`.
   ========================================================================== */

(() => {
  const SHARED_PLANETARY_NUMBERS = new Set([7, 19, 20, 21, 22, 23]);

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function statusFromScore(score) {
    if (score === null || score === undefined) return "unconnected";
    if (score >= 70) return "nominal";
    if (score >= 50) return "watch";
    if (score >= 32) return "elevated";
    return "redline";
  }

  function normalizeScore(senseNumber, val) {
    // Mirrors config/thresholds.json normalization rules
    switch (senseNumber) {
      case 1: // Streamflow cfs (broad adaptive band across rivers)
        if (val <= 0) return 15;
        if (val >= 200 && val <= 18000) return Math.round(clamp(94 - Math.abs(Math.log10(val) - 3.4) * 14, 72, 98));
        if (val < 200) return Math.round(clamp((val / 200) * 72, 12, 72));
        return Math.round(clamp(84 - ((val - 18000) / 45000) * 65, 18, 84));
      case 2: // Turbidity FNU (lower is better: ideal 2, critical 45)
        return Math.round(clamp(((45 - val) / 43) * 100, 0, 100));
      case 3: // Air Temp °F (optimal band 42–76, crit 18–100)
        if (val >= 42 && val <= 76) return Math.round(100 - 14 * (Math.abs(val - 59) / 17));
        if (val < 42) return Math.round(clamp(((val - 18) / 24) * 84, 0, 84));
        return Math.round(clamp(((100 - val) / 24) * 84, 0, 84));
      case 4: // Pressure hPa (optimal band 1008–1024, crit 982–1042)
        if (val >= 1008 && val <= 1024) return Math.round(100 - 14 * (Math.abs(val - 1016) / 8));
        if (val < 1008) return Math.round(clamp(((val - 982) / 26) * 84, 0, 84));
        return Math.round(clamp(((1042 - val) / 18) * 84, 0, 84));
      case 5: // US AQI (lower is better: ideal 18, critical 160)
        return Math.round(clamp(((160 - val) / 142) * 100, 0, 100));
      case 6: // Root-zone soil moisture % vol (optimal 24–42, crit 10–58)
        if (val >= 24 && val <= 42) return Math.round(100 - 14 * (Math.abs(val - 33) / 9));
        if (val < 24) return Math.round(clamp(((val - 10) / 14) * 84, 0, 84));
        return Math.round(clamp(((58 - val) / 16) * 84, 0, 84));
      case 9: // GBIF species richness (higher is better: ideal 135, critical 40)
        return Math.round(clamp(((val - 40) / 95) * 100, 0, 100));
      default:
        return 50;
    }
  }

  async function fetchJson(url, timeoutMs = 9000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const t0 = performance.now();
    try {
      const res = await fetch(url, { signal: controller.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      return { data, ms: Math.round(performance.now() - t0) };
    } finally {
      clearTimeout(timer);
    }
  }

  async function searchCities(query) {
    const q = String(query || "").trim();
    if (q.length < 2) return [];
    const url =
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}` +
      "&count=6&language=en&format=json";
    const { data } = await fetchJson(url, 8000);
    return (data.results || []).map((r) => ({
      id: `${r.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${(r.country_code || "").toLowerCase()}`,
      name: r.name,
      admin1: r.admin1 || "",
      country: r.country || "",
      country_code: r.country_code || "",
      label: [r.name, r.admin1, r.country_code].filter(Boolean).join(", "),
      latitude: r.latitude,
      longitude: r.longitude,
      timezone: r.timezone || "UTC",
    }));
  }

  function haversineKm(lat1, lon1, lat2, lon2) {
    const R = 6371;
    const dLat = ((lat2 - lat1) * Math.PI) / 180;
    const dLon = ((lon2 - lon1) * Math.PI) / 180;
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos((lat1 * Math.PI) / 180) *
        Math.cos((lat2 * Math.PI) / 180) *
        Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(a));
  }

  async function fetchUsgsNearby(lat, lon, paramCode) {
    const d = 0.42;
    const bbox = `${(lon - d).toFixed(3)},${(lat - d).toFixed(3)},${(lon + d).toFixed(3)},${(lat + d).toFixed(3)}`;
    const url =
      "https://api.waterdata.usgs.gov/ogcapi/v0/collections/latest-continuous/items" +
      `?f=json&bbox=${bbox}&parameter_code=${paramCode}&limit=20`;
    const { data, ms } = await fetchJson(url, 9000);
    const features = (data.features || []).filter(
      (f) => f.properties && f.properties.value !== null && f.properties.value !== "" && Number(f.properties.value) > -900000
    );
    if (!features.length) return null;

    // Pick closest gauge to city coordinates
    features.sort((a, b) => {
      const ca = a.geometry?.coordinates || [lon, lat];
      const cb = b.geometry?.coordinates || [lon, lat];
      return haversineKm(lat, lon, ca[1], ca[0]) - haversineKm(lat, lon, cb[1], cb[0]);
    });
    const best = features[0];
    const coords = best.geometry?.coordinates || [lon, lat];
    const distKm = Math.round(haversineKm(lat, lon, coords[1], coords[0]));
    return {
      value: Number(best.properties.value),
      siteId: best.properties.monitoring_location_id || "USGS",
      time: best.properties.time || "",
      distKm,
      ms,
    };
  }

  async function fetchCitySnapshot(baseSnapshot, place) {
    const snap = JSON.parse(JSON.stringify(baseSnapshot));
    const lat = Number(place.latitude);
    const lon = Number(place.longitude);
    const isUS = String(place.country_code || "").toUpperCase() === "US";

    snap.generated_at = new Date().toISOString();
    snap.region = {
      id: place.id,
      label: place.label,
      coordinates: [Number(lat.toFixed(4)), Number(lon.toFixed(4))],
      timezone: place.timezone || "UTC",
      isCustomCity: true,
      country_code: place.country_code || "",
    };

    // 1. Mark all non-planetary senses as `unconnected` first so we never carry over Eugene data
    snap.senses.forEach((s) => {
      if (SHARED_PLANETARY_NUMBERS.has(s.number)) {
        return; // Shared planetary sense stays live globally
      }
      if (s.number === 18) {
        s.value = null;
        s.score = null;
        s.status = "unconnected";
        s.provenance = "unconnected";
        s.prior_predicted = null;
        s.surprise_z = null;
        s.detail = "Not connected — pair a BLE HR/HRV strap, import a file, or opt in locally.";
        return;
      }
      if (s.number === 26) {
        return; // Recomputed below
      }
      s.value = null;
      s.score = null;
      s.status = "unconnected";
      s.provenance = "unconnected";
      s.prior_predicted = null;
      s.surprise_z = null;
      s.latency_ms = null;
      s.detail = `Not connected for ${place.name} — no live local feed configured for this channel yet.`;
    });

    const byNum = Object.fromEntries(snap.senses.map((s) => [s.number, s]));
    const sinceDate = new Date(Date.now() - 30 * 86400 * 1000).toISOString().slice(0, 10);

    // 2. Fire all CORS-friendly live local fetches in parallel
    const tasks = {
      weather: fetchJson(
        `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
          "&current=temperature_2m,surface_pressure&hourly=soil_moisture_3_to_9cm" +
          "&temperature_unit=fahrenheit&forecast_days=1"
      ).catch(() => null),
      aqi: fetchJson(
        `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lat}&longitude=${lon}` +
          "&current=us_aqi,pm2_5"
      ).catch(() => null),
      gbif: fetchJson(
        "https://api.gbif.org/v1/occurrence/search" +
          `?decimalLatitude=${(lat - 0.3).toFixed(3)},${(lat + 0.3).toFixed(3)}` +
          `&decimalLongitude=${(lon - 0.35).toFixed(3)},${(lon + 0.35).toFixed(3)}` +
          `&eventDate=${sinceDate},2030-01-01&limit=150`
      ).catch(() => null),
      usgsFlow: isUS ? fetchUsgsNearby(lat, lon, "00060").catch(() => null) : Promise.resolve(null),
      usgsTurb: isUS ? fetchUsgsNearby(lat, lon, "63680").catch(() => null) : Promise.resolve(null),
    };

    const [weatherRes, aqiRes, gbifRes, flowRes, turbRes] = await Promise.all([
      tasks.weather,
      tasks.aqi,
      tasks.gbif,
      tasks.usgsFlow,
      tasks.usgsTurb,
    ]);

    // Sense 1: Nearest USGS Streamflow
    if (flowRes) {
      const s1 = byNum[1];
      s1.value = Number(flowRes.value.toFixed(1));
      s1.score = normalizeScore(1, s1.value);
      s1.status = statusFromScore(s1.score);
      s1.provenance = "live";
      s1.latency_ms = flowRes.ms;
      s1.source_label = `USGS Water Data (${flowRes.siteId})`;
      s1.source_url = `https://waterdata.usgs.gov/monitoring-location/${flowRes.siteId.replace("USGS-", "")}/`;
      s1.detail = `Nearest live gauge ${flowRes.siteId} (~${flowRes.distKm} km from ${place.name})`;
    } else if (!isUS) {
      byNum[1].detail = `No USGS stream gauge outside the US (${place.label}) — local river gauge unconnected.`;
    }

    // Sense 2: Nearest USGS Turbidity
    if (turbRes) {
      const s2 = byNum[2];
      s2.value = Number(turbRes.value.toFixed(2));
      s2.score = normalizeScore(2, s2.value);
      s2.status = statusFromScore(s2.score);
      s2.provenance = "live";
      s2.latency_ms = turbRes.ms;
      s2.source_label = `USGS Water Data (${turbRes.siteId})`;
      s2.source_url = `https://waterdata.usgs.gov/monitoring-location/${turbRes.siteId.replace("USGS-", "")}/`;
      s2.detail = `Nearest turbidity sensor ${turbRes.siteId} (~${turbRes.distKm} km from ${place.name})`;
    } else {
      byNum[2].detail = `No live turbidity sensor found within ~45 km of ${place.name}.`;
    }

    // Senses 3, 4, 6: Open-Meteo Weather & Soil Moisture
    if (weatherRes && weatherRes.data) {
      const cur = weatherRes.data.current || {};
      if (cur.temperature_2m !== undefined && cur.temperature_2m !== null) {
        const s3 = byNum[3];
        s3.value = Number(Number(cur.temperature_2m).toFixed(1));
        s3.score = normalizeScore(3, s3.value);
        s3.status = statusFromScore(s3.score);
        s3.provenance = "live";
        s3.latency_ms = weatherRes.ms;
        s3.source_label = `Open-Meteo (${place.name})`;
        s3.source_url = "https://open-meteo.com/";
        s3.detail = `Live surface air temperature at ${place.label}`;
      }
      if (cur.surface_pressure !== undefined && cur.surface_pressure !== null) {
        const s4 = byNum[4];
        s4.value = Number(Number(cur.surface_pressure).toFixed(1));
        s4.score = normalizeScore(4, s4.value);
        s4.status = statusFromScore(s4.score);
        s4.provenance = "live";
        s4.latency_ms = weatherRes.ms;
        s4.source_label = `Open-Meteo (${place.name})`;
        s4.source_url = "https://open-meteo.com/";
        s4.detail = `Live barometric pressure at ${place.label}`;
      }
      const soilArr = (weatherRes.data.hourly?.soil_moisture_3_to_9cm || []).filter((v) => v !== null);
      if (soilArr.length) {
        const s6 = byNum[6];
        s6.value = Number((Number(soilArr[soilArr.length - 1]) * 100).toFixed(1));
        s6.score = normalizeScore(6, s6.value);
        s6.status = statusFromScore(s6.score);
        s6.provenance = "live";
        s6.latency_ms = weatherRes.ms;
        s6.source_label = `Open-Meteo Soil (${place.name})`;
        s6.detail = `Live root-zone (3–9 cm) volumetric moisture at ${place.label}`;
      }
    }

    // Sense 5: Open-Meteo US AQI
    if (aqiRes && aqiRes.data?.current?.us_aqi !== undefined && aqiRes.data.current.us_aqi !== null) {
      const s5 = byNum[5];
      const pm25 = aqiRes.data.current.pm2_5;
      s5.value = Number(Number(aqiRes.data.current.us_aqi).toFixed(1));
      s5.score = normalizeScore(5, s5.value);
      s5.status = statusFromScore(s5.score);
      s5.provenance = "live";
      s5.latency_ms = aqiRes.ms;
      s5.source_label = `Open-Meteo AQI (${place.name})`;
      s5.detail = `Live US AQI ${s5.value} (PM2.5: ${pm25 ?? "—"} µg/m³) at ${place.label}`;
    }

    // Sense 9: GBIF Bio-Chorus
    if (gbifRes && gbifRes.data?.results) {
      const taxa = new Set(gbifRes.data.results.map((r) => r.speciesKey).filter(Boolean));
      if (taxa.size > 0) {
        const s9 = byNum[9];
        s9.value = taxa.size;
        s9.score = normalizeScore(9, s9.value);
        s9.status = statusFromScore(s9.score);
        s9.provenance = "live";
        s9.latency_ms = gbifRes.ms;
        s9.source_label = `GBIF Local Radius (${place.name})`;
        s9.source_url = "https://www.gbif.org/";
        s9.detail = `GBIF 30-day sample around ${place.name}: ${taxa.size} distinct taxa across ${gbifRes.data.count || gbifRes.data.results.length} records`;
      }
    }

    // Recompute Sense 26, cluster aggregates, composite score, AQ & briefings honestly
    return recomputeDerivedMetrics(snap);
  }

  function recomputeDerivedMetrics(snap) {
    const byNum = Object.fromEntries(snap.senses.map((s) => [s.number, s]));

    // Sense 26: Synesthetic Coherence over connected Senses 1–25
    const scores1to25 = snap.senses
      .filter((s) => s.number <= 25 && s.score !== null && s.score !== undefined)
      .map((s) => s.score);

    const s26 = byNum[26];
    if (scores1to25.length >= 2) {
      const mean = scores1to25.reduce((a, b) => a + b, 0) / scores1to25.length;
      const variance = scores1to25.reduce((a, b) => a + (b - mean) ** 2, 0) / scores1to25.length;
      const std = Math.sqrt(variance);
      const coh = Number(clamp(100 - std * 1.45, 0, 100).toFixed(1));
      s26.value = coh;
      s26.score = Math.round(clamp(((coh - 35) / (88 - 35)) * 100, 0, 100));
      s26.status = statusFromScore(s26.score);
      s26.provenance = "computed";
      s26.detail = `Cross-domain std dev across ${scores1to25.length} connected senses: σ = ${std.toFixed(1)} pts`;
    } else {
      s26.value = null;
      s26.score = null;
      s26.status = "unconnected";
      s26.provenance = "unconnected";
    }

    // Cluster aggregates (only over connected senses)
    const clusterScores = [];
    Object.values(snap.clusters).forEach((c) => {
      const items = snap.senses.filter((s) => s.cluster === c.id);
      const scored = items.filter((s) => s.score !== null && s.score !== undefined);
      c.connected_count = scored.length;
      c.live_count = items.filter((s) => s.provenance === "live").length;
      if (scored.length > 0) {
        c.score = Math.round(scored.reduce((a, s) => a + s.score, 0) / scored.length);
        c.status = statusFromScore(c.score);
        clusterScores.push(c.score);
      } else {
        c.score = null;
        c.status = "unconnected";
      }
    });

    snap.composite_score = clusterScores.length
      ? Math.round(clusterScores.reduce((a, b) => a + b, 0) / clusterScores.length)
      : null;
    snap.composite_status = statusFromScore(snap.composite_score);

    // Agency Quotient sub-indices (never fabricate missing values)
    const sub = {
      future_horizon_ratio: byNum[24].value !== null ? clamp(byNum[24].value, 0, 1) : null,
      micro_formation_velocity: byNum[25].value !== null ? clamp(byNum[25].value, 0, 1) : null,
      mutual_aid_index: byNum[16].value !== null ? clamp(byNum[16].value, 0, 1) : null,
      somatic_recovery_proxy: byNum[18].value !== null ? clamp(byNum[18].value / 100, 0, 1) : null,
    };
    const activeAq = Object.values(sub).filter((v) => v !== null);
    snap.agency_quotient = {
      score: activeAq.length ? Math.round((activeAq.reduce((a, b) => a + b, 0) / activeAq.length) * 100) : null,
      active_count: activeAq.length,
      sub_indices: sub,
      headline: activeAq.length
        ? `Computed from ${activeAq.length}/4 connected AQ signals (unconnected channels are excluded, never simulated).`
        : "No local AQ signals connected for this city yet — connect personal HRV or explore What-If scenarios below.",
    };

    // Proprioception counts
    const liveCount = snap.senses.filter((s) => s.provenance === "live").length;
    const manualCount = snap.senses.filter((s) => s.provenance === "manual" || s.provenance === "biotelemetry").length;
    const computedCount = snap.senses.filter((s) => s.provenance === "computed").length;
    const seedCount = snap.senses.filter((s) => s.provenance === "baseline_seed").length;
    const unconnCount = snap.senses.filter((s) => s.provenance === "unconnected").length;
    snap.active_inference.proprioception = {
      ...snap.active_inference.proprioception,
      live_feeds: liveCount,
      manual_nodes: manualCount,
      computed_nodes: computedCount,
      baseline_or_fallback: seedCount,
      unconnected_nodes: unconnCount,
      connected_channels: 27 - unconnCount,
    };

    // Update briefings honestly for custom city
    if (snap.region.isCustomCity) {
      const redlines = snap.senses.filter((s) => s.score !== null && s.score < 48);
      snap.briefings.seneschal = {
        ...snap.briefings.seneschal,
        headline: `${liveCount} live local/planetary feeds · ${unconnCount} unconnected (honest mode)`,
        body:
          `Live watershed read for ${snap.region.label}: ${liveCount} live feeds active ` +
          `(${manualCount} personal node, ${unconnCount} local civic/personal channels explicitly unconnected rather than simulated). ` +
          (redlines.length
            ? `Lowest connected margins: ${redlines
                .slice(0, 3)
                .map((s) => `#${s.number} ${s.nidra_sense} (${s.value} ${s.unit})`)
                .join("; ")}.`
            : "All connected channels currently inside nominal/watch bands."),
      };
      snap.briefings.somatic = {
        ...snap.briefings.somatic,
        headline: `${snap.region.label} · ${27 - unconnCount}/27 senses attached`,
        body:
          `Reading your local weather, air, soil, and bio-chorus alongside shared planetary and orbital skies. ` +
          `Unconnected civic or personal channels remain open sockets rather than guesses—pair a BLE heart-rate strap or log locally in Sense 18 whenever you want to bring your own nervous system into the ring.`,
      };
    }

    return snap;
  }

  window.WatershedClient = {
    searchCities,
    fetchCitySnapshot,
    recomputeDerivedMetrics,
    statusFromScore,
  };
})();
