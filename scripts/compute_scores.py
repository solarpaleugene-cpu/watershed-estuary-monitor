"""
Score Normalization & Full Pipeline Orchestrator for the 27.5-Sense Estuary Monitor.

Runs:
  1. Fetch live public feeds + manual field log (`fetch_feeds.py`)
  2. Normalize all 27 endpoints onto a 0–100 vitality/stability scale
  3. Compute Sense 26 (Synesthetic Coherence) from cross-domain variance (1–25)
  4. Compute Cluster scores and Agency Quotient (AQ) sub-indices
  5. Run Active-Inference step (`active_inference.py`) -> update `priors.json`
  6. Run Endocrine / Estuary metabolism (`endocrine_engine.py`) -> `endocrine_state.json`
  7. Generate deterministic Seneschal (redlines) & Somatic (posture) briefings
  8. Emit `public/data/snapshot.json`, per-cluster channel JSONs, and `public/data/bundle.js`
"""

from __future__ import annotations

import argparse
import json
import math
import statistics
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Mapping, Tuple

# Allow running both as `python scripts/compute_scores.py` and as a module
SCRIPT_DIR = Path(__file__).resolve().parent
ROOT_DIR = SCRIPT_DIR.parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from active_inference import active_inference_step, load_priors, save_priors
from discover_couplings import append_history_entry, discover_couplings, load_history
from endocrine_engine import DEFAULT_STATE, describe_estuary_posture, metabolize_hormones
from fetch_feeds import fetch_all_feeds


def normalize_sense_score(value: float, cfg: Mapping[str, Any]) -> int:
    """Normalize a raw telemetry value to 0–100 (100 = optimal vitality/stability)."""
    direction = cfg.get("direction", "higher_is_better")

    if direction == "higher_is_better":
        ideal = float(cfg["ideal"])
        critical = float(cfg["critical"])
        if ideal == critical:
            return 50
        raw = (value - critical) / (ideal - critical) * 100.0
    elif direction == "lower_is_better":
        ideal = float(cfg["ideal"])
        critical = float(cfg["critical"])
        if critical == ideal:
            return 50
        raw = (critical - value) / (critical - ideal) * 100.0
    elif direction == "optimal_band":
        opt_min = float(cfg["optimal_min"])
        opt_max = float(cfg["optimal_max"])
        crit_low = float(cfg["critical_low"])
        crit_high = float(cfg["critical_high"])
        if opt_min <= value <= opt_max:
            # Gentle peak (86–100) inside the optimal band
            mid = 0.5 * (opt_min + opt_max)
            half = max(1e-6, 0.5 * (opt_max - opt_min))
            raw = 100.0 - 14.0 * (abs(value - mid) / half)
        elif value < opt_min:
            raw = (value - crit_low) / max(1e-6, opt_min - crit_low) * 84.0
        else:
            raw = (crit_high - value) / max(1e-6, crit_high - opt_max) * 84.0
    else:
        raw = 50.0

    return int(round(max(0.0, min(100.0, raw))))


def status_from_score(score: int) -> str:
    if score >= 70:
        return "nominal"
    if score >= 50:
        return "watch"
    if score >= 32:
        return "elevated"
    return "redline"


def _compute_hours_elapsed(prev_iso: str | None, now: datetime, override: float | None) -> float:
    if override is not None:
        return max(0.0, float(override))
    if not prev_iso:
        return 1.0
    try:
        prev_dt = datetime.fromisoformat(prev_iso.replace("Z", "+00:00"))
        delta_h = (now - prev_dt).total_seconds() / 3600.0
        return max(0.25, min(72.0, delta_h))
    except ValueError:
        return 1.0


def build_briefings(
    senses: List[Dict[str, Any]],
    surprises: Mapping[str, Mapping[str, Any]],
    estuary_posture: Mapping[str, Any],
    aq_composite: int,
    crash_days: float,
    proprioception: Mapping[str, Any],
) -> Dict[str, Any]:
    """Generate both Seneschal (hard redline audit) and Somatic (poikilohydric posture) briefings."""
    redlines = [s for s in senses if s["score"] is not None and s["score"] < 48]
    redlines.sort(key=lambda s: s["score"])
    top_redlines = redlines[:3]

    top_surprises = sorted(
        surprises.values(),
        key=lambda item: abs(float(item.get("z", 0.0))),
        reverse=True,
    )[:3]

    if top_redlines:
        redline_str = "; ".join(
            f"#{s['number']} {s['nidra_sense']} ({s['value']} {s['unit']}, score {s['score']})"
            for s in top_redlines
        )
    else:
        redline_str = "No critical channel thresholds breached across connected senses."

    if top_surprises:
        surprise_str = "; ".join(
            f"#{sp['number']} {sp['nidra_sense']} (z={sp['z']:+.2f})"
            for sp in top_surprises
        )
    else:
        surprise_str = "All connected channels tracking inside active-inference priors (|z| <= 1.5)."

    unconn = proprioception.get("unconnected_nodes", 0)
    unconn_note = f", {unconn} opt-in/unconnected" if unconn else ""
    seneschal_summary = (
        f"Audit: {proprioception['live_feeds']} live feeds, "
        f"{proprioception['manual_nodes']} manual nodes, "
        f"{proprioception['baseline_or_fallback']} regional seeds{unconn_note}. "
        f"Lowest margin channels: {redline_str}. "
        f"Active-inference deltas: {surprise_str} "
        f"LEO CRASH baseline at {crash_days:.1f} days; AQ composite {aq_composite}/100."
    )

    somatic_summary = (
        f"Estuary Phase: {estuary_posture['estuary_phase']} ({estuary_posture['lichen_state']}). "
        f"{estuary_posture['water_column']} "
        f"Posture: {estuary_posture['posture_cue']}"
    )

    return {
        "seneschal": {
            "label": "Seneschal Mode — Quantitative Redline Audit",
            "headline": f"{len(redlines)} watch/redline channels · {len(surprises)} prediction surprises",
            "body": seneschal_summary,
            "flagged_channels": [s["id"] for s in top_redlines],
        },
        "somatic": {
            "label": "Somatic Mode — Poikilohydric Posture",
            "headline": f"{estuary_posture['estuary_phase']} · {estuary_posture['lichen_state']}",
            "body": somatic_summary,
            "breath_cycle_seconds": estuary_posture["breath_cycle_seconds"],
        },
    }


def run_pipeline(
    root_dir: Path = ROOT_DIR,
    *,
    offline: bool = False,
    hours_override: float | None = None,
) -> Dict[str, Any]:
    config_path = root_dir / "config" / "thresholds.json"
    data_dir = root_dir / "public" / "data"
    channels_dir = data_dir / "channels"
    channels_dir.mkdir(parents=True, exist_ok=True)

    manual_log_path = data_dir / "manual-field-log.json"
    priors_path = data_dir / "priors.json"
    endocrine_path = data_dir / "endocrine_state.json"
    pulse_log_path = data_dir / "pulse-log.json"
    history_path = data_dir / "history.jsonl"
    couplings_path = data_dir / "couplings.json"

    cfg = json.loads(config_path.read_text(encoding="utf-8"))
    now = datetime.now(timezone.utc)

    # 1. Fetch live feeds + manual field log
    fetched, manual_log = fetch_all_feeds(manual_log_path, offline=offline)

    # 2. Populate Senses 1–27 (with Sense 26 computed after 1–25)
    senses: List[Dict[str, Any]] = []
    sense_26_cfg = None

    for scfg in cfg["senses"]:
        sid = scfg["id"]
        if sid == "meta_synesthetic_coherence":
            sense_26_cfg = scfg
            continue

        obs = fetched.get(sid, {})
        if "value" in obs and obs["value"] is not None:
            val = float(obs["value"])
            provenance = str(obs.get("provenance", "live"))
            detail = obs.get("detail") or f"Observed from {scfg['source_label']}"
            latency_ms = obs.get("latency_ms")
            fetch_error = None
            score = normalize_sense_score(val, scfg)
            status = status_from_score(score)
        elif sid == "civic_somatic_rest":
            # Never simulate a visitor's personal HRV / somatic recovery
            val = None
            provenance = "unconnected"
            detail = "Not connected — pair a BLE HR/HRV strap, import a file, or opt in locally."
            latency_ms = None
            fetch_error = None
            score = None
            status = "unconnected"
        else:
            val = float(scfg["fallback_value"])
            provenance = "baseline_seed"
            fetch_error = obs.get("fetch_error")
            detail = (
                f"Fallback baseline active ({fetch_error})"
                if fetch_error
                else f"Documented regional baseline seed ({scfg['cadence']})"
            )
            latency_ms = obs.get("latency_ms")
            score = normalize_sense_score(val, scfg)
            status = status_from_score(score)

        senses.append(
            {
                "number": scfg["number"],
                "id": sid,
                "cluster": scfg["cluster"],
                "nidra_sense": scfg["nidra_sense"],
                "indicator": scfg["indicator"],
                "value": round(val, 3) if val is not None else None,
                "unit": scfg["unit"],
                "score": score,
                "status": status,
                "provenance": provenance,
                "source_label": scfg["source_label"],
                "source_url": scfg["source_url"],
                "cadence": scfg["cadence"],
                "nidra_note": scfg["nidra_note"],
                "detail": detail,
                "expected_std": scfg["expected_std"],
                "fallback_value": scfg["fallback_value"],
                "latency_ms": latency_ms,
                "fetch_error": fetch_error,
            }
        )

    # 3. Compute Sense 26: Synesthetic Coherence from cross-domain variance (connected Senses 1–25)
    scores_1_25 = [s["score"] for s in senses if s["number"] <= 25 and s["score"] is not None]
    cross_std = statistics.pstdev(scores_1_25) if len(scores_1_25) >= 2 else 0.0
    coherence_val = round(max(0.0, min(100.0, 100.0 - cross_std * 1.45)), 1)
    if sense_26_cfg is not None:
        coherence_score = normalize_sense_score(coherence_val, sense_26_cfg)
        senses.append(
            {
                "number": sense_26_cfg["number"],
                "id": sense_26_cfg["id"],
                "cluster": sense_26_cfg["cluster"],
                "nidra_sense": sense_26_cfg["nidra_sense"],
                "indicator": sense_26_cfg["indicator"],
                "value": coherence_val,
                "unit": sense_26_cfg["unit"],
                "score": coherence_score,
                "status": status_from_score(coherence_score),
                "provenance": "computed",
                "source_label": sense_26_cfg["source_label"],
                "source_url": sense_26_cfg["source_url"],
                "cadence": sense_26_cfg["cadence"],
                "nidra_note": sense_26_cfg["nidra_note"],
                "detail": f"Cross-domain std dev across Senses 1–25: σ = {cross_std:.1f} pts",
                "expected_std": sense_26_cfg["expected_std"],
                "fallback_value": sense_26_cfg["fallback_value"],
                "latency_ms": None,
                "fetch_error": None,
            }
        )

    senses.sort(key=lambda s: s["number"])
    by_id = {s["id"]: s for s in senses}

    # 4. Run Active-Inference Predict -> Observe -> Surprise -> Update Priors
    priors_prev = load_priors(priors_path)
    updated_priors, surprises, ai_diag = active_inference_step(
        senses,
        priors_prev,
        surprise_threshold=float(cfg["endocrine"]["surprise_trigger_z"]),
    )
    save_priors(priors_path, updated_priors)

    # Attach per-channel prior & surprise metadata onto each sense record
    for s in senses:
        if s["value"] is None or s["provenance"] == "unconnected":
            s["prior_predicted"] = None
            s["surprise_z"] = None
            s["precision"] = 0.0
            continue
        ch_prior = updated_priors["channels"].get(s["id"], {})
        s["prior_predicted"] = round(float(ch_prior.get("predicted_next", s["value"])), 3)
        s["surprise_z"] = ai_diag["z_by_channel"].get(s["id"], 0.0)
        s["precision"] = ch_prior.get("precision", 0.5)

    # 5. Compute Cluster summaries & Agency Quotient (AQ) over connected senses only
    clusters_out: Dict[str, Any] = {}
    for cid, cmeta in cfg["clusters"].items():
        csenses = [s for s in senses if s["cluster"] == cid]
        scored = [s for s in csenses if s["score"] is not None]
        avg_score = int(round(sum(s["score"] for s in scored) / max(1, len(scored)))) if scored else None
        lowest = min(scored, key=lambda s: s["score"]) if scored else None
        highest = max(scored, key=lambda s: s["score"]) if scored else None
        clusters_out[cid] = {
            **cmeta,
            "score": avg_score,
            "status": status_from_score(avg_score) if avg_score is not None else "unconnected",
            "sense_count": len(csenses),
            "connected_count": len(scored),
            "live_count": sum(1 for s in csenses if s["provenance"] == "live"),
            "lowest_sense": lowest["nidra_sense"] if lowest else None,
            "highest_sense": highest["nidra_sense"] if highest else None,
            "senses": csenses,
        }

    # Agency Quotient (soft sub-indices in 0–1; omit unconnected HRV instead of faking it)
    somatic_val = by_id["civic_somatic_rest"]["value"]
    aq_sub = {
        "future_horizon_ratio": round(max(0.0, min(1.0, float(by_id["meta_chronoception"]["value"]))), 3),
        "micro_formation_velocity": round(max(0.0, min(1.0, float(by_id["meta_volition"]["value"]))), 3),
        "mutual_aid_index": round(max(0.0, min(1.0, float(by_id["civic_immune"]["value"]))), 3),
        "somatic_recovery_proxy": (
            round(max(0.0, min(1.0, float(somatic_val) / 100.0)), 3)
            if somatic_val is not None
            else None
        ),
    }
    active_aq_vals = [v for v in aq_sub.values() if v is not None]
    aq_score = int(round(sum(active_aq_vals) / max(1, len(active_aq_vals)) * 100.0))

    # 6. Run Endocrine / Estuary Water-Column Metabolism
    prev_endo = {}
    if endocrine_path.exists():
        try:
            prev_endo = json.loads(endocrine_path.read_text(encoding="utf-8"))
        except (json.JSONDecodeError, OSError):
            prev_endo = {}

    hours_elapsed = _compute_hours_elapsed(prev_endo.get("updated_at"), now, hours_override)
    # Approximate Pacific local hour for circadian melatonin/torpor curve (UTC-8)
    pacific_hour = (now.hour - 8) % 24
    quorum_postures = [
        str(q.get("posture", ""))
        for q in manual_log.get("quorum_secretions", [])[-5:]
        if q.get("posture")
    ]

    circulating = metabolize_hormones(
        prev_endo.get("hormones", DEFAULT_STATE),
        surprises,
        aq_sub,
        hours_elapsed=hours_elapsed,
        cross_domain_std=cross_std,
        local_hour=pacific_hour,
        quorum_postures=quorum_postures,
    )
    estuary_posture = describe_estuary_posture(circulating)

    endo_history: List[Dict[str, Any]] = list(prev_endo.get("history", []))
    endo_history.append({"timestamp": now.isoformat(), **circulating})
    endo_history = endo_history[-48:]  # Keep last 48 cycles

    endocrine_payload = {
        "updated_at": now.isoformat(),
        "hours_elapsed": round(hours_elapsed, 2),
        "hormones": circulating,
        "posture": estuary_posture,
        "quorum_count": len(quorum_postures),
        "history": endo_history,
    }
    endocrine_path.write_text(json.dumps(endocrine_payload, indent=2) + "\n", encoding="utf-8")

    # 7. Orbital CRASH / Bio-Bloom payload
    orbital_cfg = cfg["orbital_baseline"]
    kp_val = float(by_id["meta_magnetoreception"]["value"])
    # Map real-time Kp into a dynamic solar CME multiplier (0.25–1.0)
    live_cme_mult = round(max(0.25, min(1.0, 0.25 + (kp_val / 9.0) * 0.75)), 2)
    orbital_payload = {
        "baseline_crash_days": float(by_id["meta_crash_margin"]["value"]),
        "active_objects": int(round(float(by_id["meta_orbital_vestibular"]["value"]))),
        "kp_index": kp_val,
        "solar_wind_kms": float(by_id["meta_solar_wind"]["value"]),
        "actor_incentives": {
            **orbital_cfg["actor_incentives"],
            "solar_cme_multiplier": live_cme_mult,
        },
    }

    # 8. Composite score & dual-lens briefings
    composite_score = int(
        round(
            (
                clusters_out["biophysical"]["score"] * 0.36
                + clusters_out["civic_somatic"]["score"] * 0.34
                + clusters_out["meta_noetic"]["score"] * 0.30
            )
        )
    )
    briefings = build_briefings(
        senses,
        surprises,
        estuary_posture,
        aq_score,
        orbital_payload["baseline_crash_days"],
        ai_diag["proprioception"],
    )

    # Load pulse log if available
    pulse_log: List[Dict[str, Any]] = []
    if pulse_log_path.exists():
        try:
            pulse_log = json.loads(pulse_log_path.read_text(encoding="utf-8"))
        except (json.JSONDecodeError, OSError):
            pulse_log = []

    snapshot = {
        "schema_version": "1.0.0",
        "generated_at": now.isoformat(),
        "region": cfg["region"],
        "composite_score": composite_score,
        "composite_status": status_from_score(composite_score),
        "clusters": {
            cid: {k: v for k, v in cdata.items() if k != "senses"}
            for cid, cdata in clusters_out.items()
        },
        "senses": senses,
        "agency_quotient": {
            "score": aq_score,
            "status": status_from_score(aq_score),
            "sub_indices": aq_sub,
            "headline": (
                "Constructive local making & mutual-aid signals outpacing passive dread"
                if aq_score >= 62
                else "Agency margin tightening; prioritize low-stakes local tending & rest"
            ),
        },
        "orbital": orbital_payload,
        "endocrine": {
            "hormones": circulating,
            "posture": estuary_posture,
            "hours_elapsed": round(hours_elapsed, 2),
        },
        "active_inference": {
            "cycles": ai_diag["cycles"],
            "calibration_score": ai_diag["calibration_score"],
            "max_surprise_z": ai_diag["max_surprise_z"],
            "mean_abs_z": ai_diag["mean_abs_z"],
            "surprise_count": ai_diag["surprise_count"],
            "surprises": list(surprises.values()),
            "proprioception": ai_diag["proprioception"],
        },
        "briefings": briefings,
        "witness_seat": {
            "sense_number": 27.5,
            "name": "Sakshi — The 0.5 Observer",
            "observer_label": manual_log.get("observer", "Sovereign Observer"),
            "field_notes": manual_log.get("field_notes", []),
            "quorum_secretions": manual_log.get("quorum_secretions", [])[-8:],
            "prompts": [
                "Notice the weight of the body in the chair; notice what the screen is asking you to brace against; notice what you actually have hands to touch today.",
                "Feel the breath enter cool and leave warm. Before interpreting the tide gauge, ask: is your vessel dry, hydrated, or overdue for stillness?",
                "Let the 27 channels exist at the edge of awareness like rain on a tin roof. Which single task on your actual workbench belongs to this hour?",
                "Observe the urge to control distant gears. Return attention to your feet on the floor and one neighbor, tool, or plant within walking distance.",
            ],
        },
    }

    # Append longitudinal observation (skip when hours_override == 0 rebuild) and discover couplings
    if hours_override == 0:
        history_entries = load_history(history_path)
    else:
        history_entries = append_history_entry(history_path, snapshot)

    sense_meta = {s["id"]: s for s in senses}
    couplings_payload = discover_couplings(history_entries, sense_meta)
    couplings_path.write_text(json.dumps(couplings_payload, indent=2) + "\n", encoding="utf-8")
    snapshot["active_inference"]["couplings"] = couplings_payload

    # Write canonical JSON files
    (data_dir / "snapshot.json").write_text(json.dumps(snapshot, indent=2) + "\n", encoding="utf-8")
    for cid, cdata in clusters_out.items():
        (channels_dir / f"{cid}.json").write_text(json.dumps(cdata, indent=2) + "\n", encoding="utf-8")

    # Also emit a zero-CORS JS bundle so opening public/index.html directly via file:// works immediately
    bundle_payload = {
        "snapshot": snapshot,
        "endocrine": endocrine_payload,
        "couplings": couplings_payload,
        "pulseLog": pulse_log[:24],
    }
    bundle_js = (
        "// Auto-generated by scripts/compute_scores.py for offline/file:// compatibility\n"
        f"window.__ESTUARY_BUNDLE__ = {json.dumps(bundle_payload, ensure_ascii=False)};\n"
    )
    (data_dir / "bundle.js").write_text(bundle_js, encoding="utf-8")

    return snapshot


def main() -> None:
    parser = argparse.ArgumentParser(description="Run the 27.5-Sense Watershed Estuary pipeline.")
    parser.add_argument("--offline", action="store_true", help="Use documented baselines without external HTTP calls.")
    parser.add_argument("--hours", type=float, default=None, help="Override hours_elapsed for endocrine decay.")
    args = parser.parse_args()

    snap = run_pipeline(offline=args.offline, hours_override=args.hours)
    ai = snap["active_inference"]
    endo = snap["endocrine"]
    print(
        f"[estuary] generated_at={snap['generated_at']} "
        f"composite={snap['composite_score']} ({snap['composite_status']}) "
        f"live={ai['proprioception']['live_feeds']}/27 "
        f"surprises={ai['surprise_count']} "
        f"phase='{endo['posture']['estuary_phase']}' "
        f"hormones={endo['hormones']}"
    )


if __name__ == "__main__":
    main()
