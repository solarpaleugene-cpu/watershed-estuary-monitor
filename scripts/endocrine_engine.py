"""
Watershed Estuary Endocrine & Homeostatic Engine.

Translates 27-channel active-inference prediction errors, Agency Quotient (AQ)
signals, seasonal/circadian rhythm, and optional human quorum secretions into
four slow-decaying ambient water-column / endocrine concentrations:

  - mobilization  (12h half-life): acute vigilance & kinetic readiness
  - co_regulation (36h half-life): mutual aid & polyphonic steadiness
  - growth        (48h half-life): generative building & seasonal momentum
  - torpor        (18h half-life): poikilohydric rest, recovery & consolidation

Pure Python stdlib; safe against missing keys and variable cron intervals.
"""

from __future__ import annotations

import math
from datetime import datetime, timezone
from typing import Any, Dict, List, Mapping, Optional

HALF_LIVES_HOURS: Dict[str, float] = {
    "mobilization": 12.0,   # Adrenaline/Cortisol analog: sharp rise, medium decay
    "co_regulation": 36.0,  # Oxytocin analog: slow build, long warm tail
    "growth": 48.0,         # Auxin/GH analog: sustained seasonal momentum
    "torpor": 18.0,         # Melatonin analog: circadian & poikilohydric recovery
}

DEFAULT_STATE: Dict[str, float] = {
    "mobilization": 0.22,
    "co_regulation": 0.56,
    "growth": 0.52,
    "torpor": 0.30,
}

QUORUM_DELTAS: Dict[str, Dict[str, float]] = {
    "grounded": {"co_regulation": 0.045, "mobilization": -0.02},
    "building": {"growth": 0.05, "co_regulation": 0.015},
    "stretched": {"mobilization": 0.035, "torpor": 0.045, "growth": -0.02},
    "resting": {"torpor": 0.06, "mobilization": -0.03},
}


def metabolize_hormones(
    prev_hormones: Optional[Mapping[str, float]],
    surprises: Mapping[str, Mapping[str, Any]],
    aq_metrics: Mapping[str, float],
    hours_elapsed: float = 1.0,
    *,
    cross_domain_std: float = 0.0,
    local_hour: Optional[int] = None,
    quorum_postures: Optional[List[str]] = None,
    floor: float = 0.05,
    ceiling: float = 1.0,
) -> Dict[str, float]:
    """Advance circulating estuary/endocrine concentrations by ``hours_elapsed``."""
    prev = prev_hormones or DEFAULT_STATE
    dt = max(0.0, float(hours_elapsed))
    # Sublinear scaling preserves the calibrated 1-hour impulse while allowing
    # 6-hour cron steps to integrate smoothly without instant saturation.
    step_scale = 1.0 if dt == 1.0 else (min(4.0, max(0.25, dt)) ** 0.65)

    # 1. Exponential half-life decay across all known hormones (KeyError-safe)
    next_state: Dict[str, float] = {}
    for h_name, half_life in HALF_LIVES_HOURS.items():
        prev_val = float(prev.get(h_name, DEFAULT_STATE[h_name]))
        decay_factor = math.pow(0.5, dt / half_life) if half_life > 0 else 1.0
        next_state[h_name] = prev_val * decay_factor

    # 2. Compute unsigned peak surprise across all active-inference channels
    max_surprise = max(
        (abs(float(s.get("z", 0.0))) for s in surprises.values()),
        default=0.0,
    )
    high_surprise_count = sum(
        1 for s in surprises.values() if abs(float(s.get("z", 0.0))) > 1.5
    )

    mutual_aid = float(aq_metrics.get("mutual_aid_index") or 0.0)
    future_horizon = float(aq_metrics.get("future_horizon_ratio") or 0.0)
    micro_formation = float(aq_metrics.get("micro_formation_velocity") or 0.0)
    somatic_raw = aq_metrics.get("somatic_recovery_proxy")
    somatic_recovery = float(somatic_raw) if somatic_raw is not None else None

    # 3. Glandular / estuarine secretion rules
    # 3a. Mobilization: triggered by sharp prediction errors (|z| > 1.5)
    if max_surprise > 1.5:
        mob_impulse = min(0.35, (max_surprise - 1.5) * 0.12 + 0.02 * max(0, high_surprise_count - 1))
        # High co-regulation gently buffers acute mobilization spikes
        buffer = 1.0 - 0.18 * next_state["co_regulation"]
        next_state["mobilization"] += mob_impulse * buffer * step_scale

    # 3b. Co-Regulation: steady mutual-aid and civic repair presence
    if mutual_aid > 0.60:
        coreg_impulse = 0.04 + (mutual_aid - 0.60) * 0.22
        next_state["co_regulation"] += min(0.14, coreg_impulse) * step_scale

    # 3c. Growth: high future horizon + constructive formation when not in acute alarm
    if future_horizon > 0.62 and max_surprise < 1.8:
        growth_base = 0.045 + max(0.0, micro_formation - 0.55) * 0.12
        # Elevated mobilization gently dampens long-horizon growth
        damping = max(0.35, 1.0 - 0.55 * next_state["mobilization"])
        next_state["growth"] += min(0.12, growth_base) * damping * step_scale

    # 3d. Torpor (Melatonin / Poikilohydric Stasis):
    #     secreted by nocturnal hours, low somatic recovery, cross-domain noise,
    #     or post-mobilization recovery debt.
    torpor_impulse = 0.0
    if local_hour is None:
        local_hour = datetime.now(timezone.utc).hour
    if local_hour >= 21 or local_hour < 6:
        torpor_impulse += 0.055  # Nocturnal circadian rhythm
    if somatic_recovery is not None and somatic_recovery < 0.55:
        torpor_impulse += (0.55 - somatic_recovery) * 0.28
    if cross_domain_std > 16.0:
        torpor_impulse += min(0.12, (cross_domain_std - 16.0) * 0.008)
    prev_mob = float(prev.get("mobilization", DEFAULT_STATE["mobilization"]))
    if prev_mob > 0.60 and max_surprise < 1.2:
        torpor_impulse += 0.05  # Post-stress recovery wave
    if torpor_impulse > 0:
        next_state["torpor"] += min(0.22, torpor_impulse) * step_scale

    # 4. Optional human / node quorum secretions (small, bounded nudges)
    if quorum_postures:
        # Cap collective quorum influence per tick so no single tap hijacks the pool
        per_node_weight = min(1.0, 2.5 / max(1, len(quorum_postures)))
        for posture in quorum_postures:
            deltas = QUORUM_DELTAS.get(posture.lower().strip())
            if not deltas:
                continue
            for h_name, delta in deltas.items():
                if h_name in next_state:
                    next_state[h_name] += delta * per_node_weight

    # 5. Clamp circulating concentrations to [floor, ceiling]
    return {
        k: round(max(floor, min(ceiling, v)), 3)
        for k, v in next_state.items()
    }


def describe_estuary_posture(hormones: Mapping[str, float]) -> Dict[str, Any]:
    """Translate circulating signals into Watershed Estuary & Lichen-Human state."""
    mob = float(hormones.get("mobilization", 0.2))
    coreg = float(hormones.get("co_regulation", 0.5))
    growth = float(hormones.get("growth", 0.5))
    torpor = float(hormones.get("torpor", 0.3))

    dominant = max(
        ("mobilization", "co_regulation", "growth", "torpor"),
        key=lambda k: float(hormones.get(k, 0.0)),
    )

    if mob >= 0.62:
        phase = "Braced Estuary"
        lichen_state = "Cortex Tightened — Active Triage"
        water_column = "Fast turbid tide; high salinity push from upper shells or acute shocks."
        posture_cue = "Narrow focus to physical readiness, local supply margins, and clear ground truth."
        breath_seconds = 6.5
    elif torpor >= 0.58 and torpor >= growth:
        phase = "Poikilohydric Stasis"
        lichen_state = "Curled & Conserving Moisture"
        water_column = "Slack low tide; high cross-domain noise or nocturnal recovery window."
        posture_cue = "Step away from long-range optimization. Rest, prune noise, tend the hearth."
        breath_seconds = 11.5
    elif growth >= 0.55 and mob < 0.45:
        phase = "Swell & Fruit"
        lichen_state = "Hydrated & Photosynthesizing"
        water_column = "Clear freshwater replenishment; steady nutrients and low ambient alarm."
        posture_cue = "Good window to build, sew books, repair infrastructure, and place long-horizon bets."
        breath_seconds = 8.5
    else:
        phase = "Polyphonic Tide"
        lichen_state = "Steady Crustose Symbiosis"
        water_column = "Mixed brackish equilibrium; distinct organisms reading a shared tide gauge."
        posture_cue = "Keep a steady conversational tempo—host a neighbor, mend a tool, stay loose."
        breath_seconds = 9.5

    return {
        "dominant_signal": dominant,
        "estuary_phase": phase,
        "lichen_state": lichen_state,
        "water_column": water_column,
        "posture_cue": posture_cue,
        "breath_cycle_seconds": breath_seconds,
        "half_lives_hours": HALF_LIVES_HOURS,
    }
