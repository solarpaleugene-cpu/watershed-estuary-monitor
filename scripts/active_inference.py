"""
Active-Inference & Proprioceptive Loop for the 27.5-Sense Estuary Monitor.

Implements the silent self-recursive epistemic loop:
  1. Predict  -> Load prior beliefs (`priors.json`) for each of the 27 channels.
  2. Observe  -> Compare incoming telemetry against prior expectations.
  3. Surprise -> Compute precision-weighted prediction error z = |obs - pred| / sigma.
  4. Update   -> Update exponential moving prior & adaptive variance, plus track
                 proprioceptive sensor health and metacognitive calibration.
"""

from __future__ import annotations

import json
import math
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, Iterable, Mapping, Tuple


def load_priors(path: Path) -> Dict[str, Any]:
    if not path.exists():
        return {"updated_at": None, "cycles": 0, "calibration_ema": 0.85, "channels": {}}
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, OSError):
        return {"updated_at": None, "cycles": 0, "calibration_ema": 0.85, "channels": {}}


def save_priors(path: Path, priors: Mapping[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(priors, indent=2) + "\n", encoding="utf-8")


def active_inference_step(
    observed_senses: Iterable[Mapping[str, Any]],
    priors_state: Mapping[str, Any],
    *,
    surprise_threshold: float = 1.5,
    alpha_mean: float = 0.25,
    alpha_var: float = 0.15,
) -> Tuple[Dict[str, Any], Dict[str, Dict[str, Any]], Dict[str, Any]]:
    """
    Run one Predict -> Observe -> Measure Surprise -> Update Priors step.

    Returns:
      - updated_priors_state: new dict ready to persist to `priors.json`
      - surprises: dict of channels with |z| > surprise_threshold
      - diagnostics: proprioception, calibration score, and per-channel z-scores
    """
    prev_channels: Dict[str, Any] = dict(priors_state.get("channels", {}))
    updated_channels: Dict[str, Any] = {}
    surprises: Dict[str, Dict[str, Any]] = {}
    z_by_channel: Dict[str, float] = {}

    live_count = 0
    manual_count = 0
    computed_count = 0
    fallback_count = 0
    unconnected_count = 0
    faults = []
    latencies_ms = []
    abs_z_values = []

    for sense in observed_senses:
        ch_id = str(sense["id"])
        provenance = str(sense.get("provenance", "baseline_seed"))
        latency_ms = sense.get("latency_ms")

        if provenance == "unconnected" or sense.get("value") is None:
            unconnected_count += 1
            z_by_channel[ch_id] = None
            continue

        obs_val = float(sense["value"])
        default_std = max(1e-4, float(sense.get("expected_std", 1.0)))

        if provenance == "live":
            live_count += 1
        elif provenance == "manual":
            manual_count += 1
        elif provenance == "computed":
            computed_count += 1
        else:
            fallback_count += 1
            if sense.get("fetch_error"):
                faults.append(
                    {
                        "id": ch_id,
                        "number": sense.get("number"),
                        "nidra_sense": sense.get("nidra_sense"),
                        "error": str(sense.get("fetch_error")),
                    }
                )

        if isinstance(latency_ms, (int, float)) and latency_ms >= 0:
            latencies_ms.append(float(latency_ms))

        prev = prev_channels.get(ch_id)
        if prev is None:
            # First observation establishes the prior anchored to baseline
            pred_val = float(sense.get("fallback_value", obs_val))
            sigma = default_std
            prev_n = 0
        else:
            pred_val = float(prev.get("predicted_next", obs_val))
            sigma = max(default_std * 0.25, float(prev.get("expected_std", default_std)))
            prev_n = int(prev.get("observations", 1))

        residual = obs_val - pred_val
        z_signed = residual / sigma if sigma > 0 else 0.0
        z_abs = abs(z_signed)
        z_by_channel[ch_id] = round(z_signed, 2)
        abs_z_values.append(z_abs)

        if z_abs > surprise_threshold:
            surprises[ch_id] = {
                "number": sense.get("number"),
                "nidra_sense": sense.get("nidra_sense"),
                "cluster": sense.get("cluster"),
                "observed": round(obs_val, 3),
                "predicted": round(pred_val, 3),
                "unit": sense.get("unit", ""),
                "z": round(z_abs, 2),
                "z_signed": round(z_signed, 2),
                "direction": "above_prior" if residual > 0 else "below_prior",
            }

        # Precision-weighted exponential smoothing update
        # Dampen prior adaptation slightly on fallback reads so offline outages
        # do not corrupt learned dynamics.
        eff_alpha = alpha_mean if provenance in ("live", "manual", "computed") else alpha_mean * 0.25
        next_pred = (1.0 - eff_alpha) * pred_val + eff_alpha * obs_val

        # Update expected standard deviation with floor/ceiling bounds
        new_var = (1.0 - alpha_var) * (sigma ** 2) + alpha_var * (residual ** 2)
        next_std = max(default_std * 0.35, min(default_std * 3.0, math.sqrt(max(1e-8, new_var))))

        # Precision weight (0.1 to 1.0): drops if feed is erroring/stale
        precision = 1.0 if provenance in ("live", "manual", "computed") else 0.45
        if sense.get("fetch_error"):
            precision = 0.25

        updated_channels[ch_id] = {
            "predicted_next": round(next_pred, 4),
            "expected_std": round(next_std, 4),
            "last_observed": round(obs_val, 4),
            "last_z": round(z_signed, 2),
            "precision": round(precision, 2),
            "provenance": provenance,
            "observations": prev_n + 1,
        }

    # Metacognitive calibration score (0.0 to 1.0; ~1.0 when |z| averages <= 0.7)
    mean_abs_z = sum(abs_z_values) / len(abs_z_values) if abs_z_values else 0.0
    instant_calibration = max(0.0, min(1.0, math.exp(-0.35 * max(0.0, mean_abs_z - 0.35))))
    prev_cal = float(priors_state.get("calibration_ema", 0.85))
    calibration_ema = round(0.8 * prev_cal + 0.2 * instant_calibration, 3)

    now_iso = datetime.now(timezone.utc).isoformat()
    cycles = int(priors_state.get("cycles", 0)) + 1

    updated_priors_state = {
        "updated_at": now_iso,
        "cycles": cycles,
        "calibration_ema": calibration_ema,
        "channels": updated_channels,
    }

    total = max(1, live_count + manual_count + computed_count + fallback_count + unconnected_count)
    connected = max(1, live_count + manual_count + computed_count + fallback_count)
    diagnostics = {
        "cycles": cycles,
        "surprise_threshold_z": surprise_threshold,
        "surprise_count": len(surprises),
        "max_surprise_z": round(max(abs_z_values, default=0.0), 2),
        "mean_abs_z": round(mean_abs_z, 2),
        "calibration_score": calibration_ema,
        "z_by_channel": z_by_channel,
        "proprioception": {
            "total_channels": total,
            "connected_channels": connected,
            "live_feeds": live_count,
            "manual_nodes": manual_count,
            "computed_nodes": computed_count,
            "baseline_or_fallback": fallback_count,
            "unconnected_nodes": unconnected_count,
            "avg_latency_ms": round(sum(latencies_ms) / len(latencies_ms), 1) if latencies_ms else None,
            "fault_count": len(faults),
            "faults": faults,
            "epistemic_integrity": round(
                max(0.0, min(1.0, 1.0 - (len(faults) / max(1, connected)) * 1.4)), 2
            ),
        },
    }

    return updated_priors_state, surprises, diagnostics
