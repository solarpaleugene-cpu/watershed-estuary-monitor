"""
Live Open-Source Telemetry Fetcher for the 27.5-Sense Watershed Estuary Monitor.

Zero third-party dependencies (pure Python stdlib). Pulls real-time unauthenticated
public feeds for Eugene / Lane County, OR and Earth's magnetosphere/orbital shells,
with graceful timeouts, latency measurement, and documented baseline fallbacks.
"""

from __future__ import annotations

import json
import re
import time
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

USER_AGENT = "WatershedEstuaryMonitor/1.0 (https://aidansaxismundi.com; open-telemetry)"
DEFAULT_TIMEOUT = 10

CONSTRUCTIVE_LEXICON = (
    "build", "plant", "garden", "repair", "fix-it", "permit", "co-op", "coop",
    "mutual aid", "workshop", "makerspace", "volunteer", "library", "harvest",
    "solar", "restore", "community", "watershed", "craft", "art", "music",
    "seed", "bike", "trail", "park", "housing", "school", "tree", "guild",
)
DREAD_LEXICON = (
    "crisis", "collapse", "shortage", "emergency", "eviction", "layoff",
    "closure", "disaster", "wildfire", "outage", "threat", "warning",
    "flood", "fatal", "crash", "contaminated", "hazard", "violent",
)


def _http_get(url: str, timeout: int = DEFAULT_TIMEOUT) -> Tuple[Optional[str], Optional[float], Optional[str]]:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": USER_AGENT,
            "Accept": "application/json, text/plain, application/xml, text/xml, */*",
        },
    )
    t0 = time.perf_counter()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            ms = round((time.perf_counter() - t0) * 1000.0, 1)
            return raw, ms, None
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        ms = round((time.perf_counter() - t0) * 1000.0, 1)
        return None, ms, f"{type(exc).__name__}: {exc}"


def fetch_usgs_willamette(offline: bool = False) -> Dict[str, Dict[str, Any]]:
    """Senses 1 & 2: USGS OGC Water Data API for Willamette @ Owosso Bridge (14158100) & Harrisburg (14166000)."""
    out: Dict[str, Dict[str, Any]] = {}
    if offline:
        return out

    # Query modern USGS OGC API latest-continuous for Eugene/Willamette stations
    sites = ["USGS-14158100", "USGS-14166000", "USGS-14158000"]
    flow_found = None
    turb_found = None
    last_err = None

    for site_id in sites:
        if flow_found is not None and turb_found is not None:
            break
        url = (
            "https://api.waterdata.usgs.gov/ogcapi/v0/collections/latest-continuous/items"
            f"?f=json&monitoring_location_id={site_id}&limit=25"
        )
        raw, ms, err = _http_get(url)
        if err or not raw:
            last_err = err
            continue
        try:
            features = json.loads(raw).get("features", [])
            for feat in features:
                props = feat.get("properties", {})
                pcode = str(props.get("parameter_code", ""))
                val_raw = props.get("value")
                if val_raw in (None, "", "-999999"):
                    continue
                val = float(val_raw)
                ts = props.get("time", "")
                if pcode == "00060" and flow_found is None:
                    flow_found = (val, site_id, ts, ms)
                elif pcode == "63680" and turb_found is None:
                    turb_found = (val, site_id, ts, ms)
        except (json.JSONDecodeError, KeyError, ValueError, TypeError) as exc:
            last_err = str(exc)

    if flow_found is not None:
        out["biophysical_flow"] = {
            "value": round(flow_found[0], 1),
            "provenance": "live",
            "latency_ms": flow_found[3],
            "detail": f"Station {flow_found[1]} live discharge @ {flow_found[2]}",
        }
    elif last_err:
        out["biophysical_flow"] = {"fetch_error": last_err}

    if turb_found is not None:
        out["biophysical_turbidity"] = {
            "value": round(turb_found[0], 2),
            "provenance": "live",
            "latency_ms": turb_found[3],
            "detail": f"Station {turb_found[1]} live turbidity @ {turb_found[2]}",
        }
    elif last_err:
        out["biophysical_turbidity"] = {"fetch_error": last_err}

    return out


def fetch_nws_keug(offline: bool = False) -> Dict[str, Dict[str, Any]]:
    """Senses 3 & 4: NWS Observations at KEUG (Eugene Airport)."""
    out: Dict[str, Dict[str, Any]] = {}
    if offline:
        return out
    raw, ms, err = _http_get("https://api.weather.gov/stations/KEUG/observations/latest")
    if err or not raw:
        out["biophysical_thermoreception"] = {"fetch_error": err}
        out["biophysical_baroception"] = {"fetch_error": err}
        return out
    try:
        props = json.loads(raw).get("properties", {})
        temp_c = props.get("temperature", {}).get("value")
        baro_pa = props.get("barometricPressure", {}).get("value") or props.get("seaLevelPressure", {}).get("value")
        desc = props.get("textDescription") or "KEUG observation"
        if temp_c is not None:
            temp_f = round((float(temp_c) * 9.0 / 5.0) + 32.0, 1)
            out["biophysical_thermoreception"] = {
                "value": temp_f,
                "provenance": "live",
                "latency_ms": ms,
                "detail": f"KEUG: {desc} ({round(float(temp_c), 1)}°C)",
            }
        if baro_pa is not None:
            hpa = round(float(baro_pa) / 100.0, 1)
            out["biophysical_baroception"] = {
                "value": hpa,
                "provenance": "live",
                "latency_ms": ms,
                "detail": f"KEUG sea-level/station pressure: {hpa} hPa",
            }
    except (json.JSONDecodeError, ValueError, TypeError) as exc:
        out["biophysical_thermoreception"] = {"fetch_error": str(exc)}
        out["biophysical_baroception"] = {"fetch_error": str(exc)}
    return out


def fetch_open_meteo_aqi_and_soil(offline: bool = False) -> Dict[str, Dict[str, Any]]:
    """Senses 5 & 6: Live US AQI and root-zone soil moisture for Eugene, OR (no key)."""
    out: Dict[str, Dict[str, Any]] = {}
    if offline:
        return out

    # Sense 5: US AQI
    raw_aqi, ms_aqi, err_aqi = _http_get(
        "https://air-quality-api.open-meteo.com/v1/air-quality"
        "?latitude=44.0521&longitude=-123.0868&current=us_aqi,pm2_5"
    )
    if not err_aqi and raw_aqi:
        try:
            cur = json.loads(raw_aqi).get("current", {})
            aqi = cur.get("us_aqi")
            pm25 = cur.get("pm2_5")
            if aqi is not None:
                out["biophysical_olfaction"] = {
                    "value": round(float(aqi), 1),
                    "provenance": "live",
                    "latency_ms": ms_aqi,
                    "detail": f"Open-Meteo Eugene US AQI {aqi} (PM2.5: {pm25} µg/m³)",
                }
        except (json.JSONDecodeError, ValueError, TypeError) as exc:
            out["biophysical_olfaction"] = {"fetch_error": str(exc)}
    elif err_aqi:
        out["biophysical_olfaction"] = {"fetch_error": err_aqi}

    # Sense 6: Soil moisture (% volumetric)
    raw_soil, ms_soil, err_soil = _http_get(
        "https://api.open-meteo.com/v1/forecast"
        "?latitude=44.0521&longitude=-123.0868&hourly=soil_moisture_3_to_9cm&forecast_days=1"
    )
    if not err_soil and raw_soil:
        try:
            vals = json.loads(raw_soil).get("hourly", {}).get("soil_moisture_3_to_9cm", [])
            valid = [float(v) for v in vals if v is not None]
            if valid:
                pct = round(valid[-1] * 100.0, 1)
                out["biophysical_hydration"] = {
                    "value": pct,
                    "provenance": "live",
                    "latency_ms": ms_soil,
                    "detail": f"Root-zone (3–9 cm) volumetric moisture: {pct}%",
                }
        except (json.JSONDecodeError, ValueError, TypeError) as exc:
            out["biophysical_hydration"] = {"fetch_error": str(exc)}
    elif err_soil:
        out["biophysical_hydration"] = {"fetch_error": err_soil}

    return out


def fetch_noaa_mauna_loa_co2(offline: bool = False) -> Dict[str, Dict[str, Any]]:
    """Sense 7: NOAA GML Mauna Loa weekly CO2 (ppm)."""
    if offline:
        return {}
    raw, ms, err = _http_get("https://gml.noaa.gov/webdata/ccgg/trends/co2/co2_weekly_mlo.csv")
    if err or not raw:
        return {"biophysical_carbon_sink": {"fetch_error": err}}
    try:
        lines = [ln.strip() for ln in raw.splitlines() if ln.strip() and not ln.startswith("#")]
        for ln in reversed(lines):
            parts = ln.split(",")
            if len(parts) >= 5:
                avg = float(parts[4])
                if avg > 300.0:
                    return {
                        "biophysical_carbon_sink": {
                            "value": round(avg, 2),
                            "provenance": "live",
                            "latency_ms": ms,
                            "detail": f"Mauna Loa weekly mean ({parts[0]}-{parts[1].zfill(2)}-{parts[2].zfill(2)})",
                        }
                    }
    except (ValueError, IndexError) as exc:
        return {"biophysical_carbon_sink": {"fetch_error": str(exc)}}
    return {}


def fetch_gbif_biochorus(offline: bool = False) -> Dict[str, Dict[str, Any]]:
    """Sense 9: Recent biological observations around Lane County via GBIF API."""
    if offline:
        return {}
    since = (datetime.now(timezone.utc) - timedelta(days=30)).strftime("%Y-%m-%d")
    url = (
        "https://api.gbif.org/v1/occurrence/search"
        f"?decimalLatitude=43.7,44.3&decimalLongitude=-123.6,-122.4"
        f"&eventDate={since},2030-01-01&limit=200"
    )
    raw, ms, err = _http_get(url)
    if err or not raw:
        return {"biophysical_biochorus": {"fetch_error": err}}
    try:
        data = json.loads(raw)
        results = data.get("results", [])
        species = {r.get("speciesKey") for r in results if r.get("speciesKey")}
        if species:
            return {
                "biophysical_biochorus": {
                    "value": len(species),
                    "provenance": "live",
                    "latency_ms": ms,
                    "detail": f"GBIF 30-day sample: {len(species)} distinct taxa across {data.get('count', len(results))} records",
                }
            }
    except (json.JSONDecodeError, ValueError, TypeError) as exc:
        return {"biophysical_biochorus": {"fetch_error": str(exc)}}
    return {}


def fetch_cdc_nwss_wastewater(offline: bool = False) -> Dict[str, Dict[str, Any]]:
    """Sense 10: CDC NWSS Wastewater Viral Activity Percentile (Oregon sewersheds)."""
    if offline:
        return {}
    endpoints = [
        "https://data.cdc.gov/resource/2ew6-ywp6.json?wwtp_jurisdiction=Oregon&%24limit=40",
        "https://data.cdc.gov/resource/g653-rqe2.json?%24limit=40",
        "https://data.cdc.gov/resource/ymmh-divb.json?%24limit=40",
    ]
    last_err = None
    for url in endpoints:
        raw, ms, err = _http_get(url)
        if err or not raw:
            last_err = err
            continue
        try:
            rows = json.loads(raw)
            if not isinstance(rows, list) or not rows:
                continue
            lane_vals = []
            or_vals = []
            latest_date = None
            for row in rows:
                pct = row.get("percentile") or row.get("ptc_15d")
                if pct in (None, "", "null"):
                    continue
                val = float(pct)
                if 0 <= val <= 100:
                    or_vals.append(val)
                    county = str(row.get("county_names", "")).lower()
                    if "lane" in county:
                        lane_vals.append(val)
                    if latest_date is None:
                        latest_date = row.get("date_end") or row.get("date_start")
            chosen = lane_vals or or_vals
            if chosen:
                chosen.sort()
                med = chosen[len(chosen) // 2]
                scope = "Lane County" if lane_vals else "Oregon sewersheds"
                return {
                    "civic_enteric": {
                        "value": round(med, 1),
                        "provenance": "live",
                        "latency_ms": ms,
                        "detail": f"CDC NWSS {scope} median percentile (period end {latest_date})",
                    }
                }
        except (json.JSONDecodeError, ValueError, TypeError) as exc:
            last_err = str(exc)
    return {"civic_enteric": {"fetch_error": last_err}} if last_err else {}


def fetch_noaa_swpc_space_weather(offline: bool = False) -> Dict[str, Dict[str, Any]]:
    """Senses 19, 20, 21: NOAA SWPC Planetary Kp, RTSW Solar Wind, and OVATION Aurora."""
    out: Dict[str, Dict[str, Any]] = {}
    if offline:
        return out

    # Sense 19: Planetary K-index (supports both dict-list and legacy header-array JSON)
    raw_kp, ms_kp, err_kp = _http_get("https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json")
    if not err_kp and raw_kp:
        try:
            rows = json.loads(raw_kp)
            if isinstance(rows, list) and rows:
                latest = rows[-1]
                if isinstance(latest, dict):
                    kp_val = float(latest.get("Kp") or latest.get("kp") or latest.get("kp_index"))
                    t_tag = latest.get("time_tag", "latest")
                elif isinstance(latest, list) and len(rows) > 1 and isinstance(rows[0], list):
                    header = rows[0]
                    kp_idx = header.index("Kp") if "Kp" in header else 1
                    kp_val = float(latest[kp_idx])
                    t_tag = latest[0]
                else:
                    kp_val = None
                    t_tag = "latest"
                if kp_val is not None:
                    out["meta_magnetoreception"] = {
                        "value": round(kp_val, 2),
                        "provenance": "live",
                        "latency_ms": ms_kp,
                        "detail": f"NOAA SWPC 3-hr Kp ({t_tag} UTC)",
                    }
        except (json.JSONDecodeError, ValueError, IndexError, TypeError, AttributeError) as exc:
            out["meta_magnetoreception"] = {"fetch_error": str(exc)}
    elif err_kp:
        out["meta_magnetoreception"] = {"fetch_error": err_kp}

    # Sense 20: Real-time Solar Wind (km/s) — rows are newest-first
    raw_sw, ms_sw, err_sw = _http_get("https://services.swpc.noaa.gov/json/rtsw/rtsw_wind_1m.json")
    if not err_sw and raw_sw:
        try:
            rows = json.loads(raw_sw)
            if isinstance(rows, list):
                # Prefer active instrument newest-first, else any valid speed
                picked = None
                for row in rows[:120]:
                    if not isinstance(row, dict):
                        continue
                    spd = row.get("proton_speed")
                    if spd is not None and float(spd) > 100:
                        if row.get("active") or picked is None:
                            picked = row
                            if row.get("active"):
                                break
                if picked is not None:
                    spd_f = round(float(picked["proton_speed"]), 1)
                    out["meta_solar_wind"] = {
                        "value": spd_f,
                        "provenance": "live",
                        "latency_ms": ms_sw,
                        "detail": f"L1 Solar Wind ({picked.get('source', 'DSCOVR/ACE')} @ {picked.get('time_tag', 'latest')}): {spd_f} km/s",
                    }
        except (json.JSONDecodeError, ValueError, TypeError, AttributeError) as exc:
            out["meta_solar_wind"] = {"fetch_error": str(exc)}
    elif err_sw:
        out["meta_solar_wind"] = {"fetch_error": err_sw}

    # Sense 21: OVATION Aurora peak probability
    raw_au, ms_au, err_au = _http_get("https://services.swpc.noaa.gov/json/ovation_aurora_latest.json")
    if not err_au and raw_au:
        try:
            data = json.loads(raw_au)
            coords = data.get("coordinates", [])
            if coords:
                peak = max(
                    (int(pt[2]) for pt in coords if len(pt) >= 3 and pt[1] >= 40),
                    default=0,
                )
                out["meta_aurora"] = {
                    "value": peak,
                    "provenance": "live",
                    "latency_ms": ms_au,
                    "detail": f"OVATION N-hemisphere peak aurora probability ({data.get('Forecast Time', 'latest')})",
                }
        except (json.JSONDecodeError, ValueError, TypeError, AttributeError) as exc:
            out["meta_aurora"] = {"fetch_error": str(exc)}
    elif err_au:
        out["meta_aurora"] = {"fetch_error": err_au}

    return out


def fetch_celestrak_active_count(offline: bool = False) -> Dict[str, Dict[str, Any]]:
    """Sense 22: Active satellites tracked in CelesTrak GP catalog."""
    if offline:
        return {}
    raw, ms, err = _http_get(
        "https://celestrak.org/NORAD/elements/gp.php?GROUP=active&FORMAT=csv",
        timeout=12,
    )
    if err or not raw:
        return {"meta_orbital_vestibular": {"fetch_error": err}}
    lines = [ln for ln in raw.splitlines() if ln.strip()]
    # Subtract 1 for CSV header
    count = max(0, len(lines) - 1)
    if count > 1000:
        return {
            "meta_orbital_vestibular": {
                "value": count,
                "provenance": "live",
                "latency_ms": ms,
                "detail": f"CelesTrak active GP catalog: {count:,} tracked active satellites",
            }
        }
    return {"meta_orbital_vestibular": {"fetch_error": f"Unexpected CelesTrak line count: {count}"}}


def fetch_regional_rss_lexicon(offline: bool = False) -> Dict[str, Dict[str, Any]]:
    """Sense 24 (Chronoception) & Sense 27 (Noetic Field) via regional public RSS feeds."""
    if offline:
        return {}
    rss_urls = [
        "https://eugeneweekly.com/feed/",
        "https://www.opb.org/arc/outboundfeeds/rss/?outputType=xml",
    ]
    titles: List[str] = []
    latencies: List[float] = []
    for url in rss_urls:
        raw, ms, err = _http_get(url, timeout=8)
        if err or not raw:
            continue
        if ms is not None:
            latencies.append(ms)
        try:
            root = ET.fromstring(raw)
            for item in root.findall(".//item/title")[:30]:
                if item.text:
                    titles.append(item.text.strip())
        except ET.ParseError:
            # Regex fallback for slightly malformed XML feeds
            titles.extend(re.findall(r"<title><!\[CDATA\[(.*?)\]\]></title>", raw)[:25])

    if not titles:
        return {}

    blob = " ".join(titles).lower()
    constructive_hits = sum(blob.count(w) for w in CONSTRUCTIVE_LEXICON)
    dread_hits = sum(blob.count(w) for w in DREAD_LEXICON)
    # Laplace-smoothed ratio so sparse feeds stay grounded around neutral-positive
    ratio = (constructive_hits + 6.0) / (constructive_hits + dread_hits + 10.0)
    ratio = round(max(0.15, min(0.95, ratio)), 3)
    avg_ms = round(sum(latencies) / len(latencies), 1) if latencies else None

    return {
        "meta_chronoception": {
            "value": ratio,
            "provenance": "live",
            "latency_ms": avg_ms,
            "detail": (
                f"Regional RSS lexicon ({len(titles)} headlines): "
                f"{constructive_hits} constructive vs. {dread_hits} acute-dread markers"
            ),
        }
    }


def load_manual_field_log(path: Path) -> Dict[str, Any]:
    if not path.exists():
        return {}
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, OSError):
        return {}


def fetch_all_feeds(manual_log_path: Path, offline: bool = False) -> Tuple[Dict[str, Dict[str, Any]], Dict[str, Any]]:
    """Collect live public feeds + manual field log overrides."""
    readings: Dict[str, Dict[str, Any]] = {}
    for fetcher in (
        fetch_usgs_willamette,
        fetch_nws_keug,
        fetch_open_meteo_aqi_and_soil,
        fetch_noaa_mauna_loa_co2,
        fetch_gbif_biochorus,
        fetch_cdc_nwss_wastewater,
        fetch_noaa_swpc_space_weather,
        fetch_celestrak_active_count,
        fetch_regional_rss_lexicon,
    ):
        try:
            readings.update(fetcher(offline=offline))
        except Exception as exc:  # Defensive isolation per fetcher
            readings[f"_err_{fetcher.__name__}"] = {"fetch_error": str(exc)}

    manual = load_manual_field_log(manual_log_path)
    if manual:
        if manual.get("somatic_readiness") is not None:
            hrv = manual.get("hrv_ms")
            sleep_h = manual.get("sleep_hours")
            readings["civic_somatic_rest"] = {
                "value": float(manual["somatic_readiness"]),
                "provenance": "manual",
                "detail": f"Observer log ({manual.get('observer', 'local')}): HRV {hrv} ms, sleep {sleep_h} h",
            }
        if manual.get("mutual_aid_observation") is not None:
            readings["civic_immune"] = {
                "value": float(manual["mutual_aid_observation"]),
                "provenance": "manual",
                "detail": "Manual local mutual-aid & civic repair observation",
            }
        if manual.get("noetic_field_observation") is not None:
            readings["meta_noetic_field"] = {
                "value": float(manual["noetic_field_observation"]),
                "provenance": "manual",
                "detail": "Manual regional creative & noetic field observation",
            }

    return readings, manual
