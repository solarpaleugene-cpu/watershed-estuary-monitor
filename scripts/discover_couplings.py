"""
Empirical Cross-Channel Coupling Discovery & Longitudinal Memory Analysis.

Pure Python stdlib (zero numpy/scipy dependencies).
Reads `public/data/history.jsonl` accumulated over scheduled runs and discovers:
  1. Same-tick Pearson correlations (lag = 0) between dynamic channels.
  2. Lagged lead/lag cross-correlations (lags 1, 2, 4 cycles) to spot directional
     couplings (e.g., weather fronts or river turbidity leading local AQ shifts).
  3. Rolling feed uptime / proprioceptive reliability across the history window.

Honesty rules:
  - Never reports couplings until at least `min_samples` distinct cycles exist.
  - Ignores constant / zero-variance series (such as annual baseline seeds).
  - Applies a t-statistic filter so random noise on small samples stays quiet.
"""

from __future__ import annotations

import json
import math
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple

DEFAULT_MIN_SAMPLES = 8
MAX_HISTORY_ENTRIES = 1460  # ~365 days at 6-hour cadence
CANDIDATE_LAGS = (0, 1, 2, 4)


def load_history(path: Path) -> List[Dict[str, Any]]:
    if not path.exists():
        return []
    entries: List[Dict[str, Any]] = []
    try:
        for line in path.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line:
                continue
            try:
                entries.append(json.loads(line))
            except json.JSONDecodeError:
                continue
    except OSError:
        return []
    return entries


def append_history_entry(
    path: Path,
    snapshot: Mapping[str, Any],
    *,
    min_gap_seconds: int = 300,
    max_entries: int = MAX_HISTORY_ENTRIES,
) -> List[Dict[str, Any]]:
    """Append a compact longitudinal observation to `history.jsonl` with deduplication & cap."""
    entries = load_history(path)
    ts_str = str(snapshot.get("generated_at") or datetime.now(timezone.utc).isoformat())

    # Avoid duplicating near-identical timestamps during rapid local rebuilds
    if entries and min_gap_seconds > 0:
        last_ts = entries[-1].get("timestamp")
        try:
            dt_new = datetime.fromisoformat(ts_str.replace("Z", "+00:00"))
            dt_old = datetime.fromisoformat(str(last_ts).replace("Z", "+00:00"))
            if abs((dt_new - dt_old).total_seconds()) < min_gap_seconds:
                return entries
        except ValueError:
            pass

    values: Dict[str, float] = {}
    scores: Dict[str, int] = {}
    live_ids: List[str] = []
    for s in snapshot.get("senses", []):
        sid = s["id"]
        if s.get("value") is not None and s.get("provenance") != "unconnected":
            values[sid] = float(s["value"])
        if s.get("score") is not None:
            scores[sid] = int(s["score"])
        if s.get("provenance") == "live":
            live_ids.append(sid)

    record = {
        "timestamp": ts_str,
        "composite_score": snapshot.get("composite_score"),
        "hormones": snapshot.get("endocrine", {}).get("hormones", {}),
        "values": values,
        "scores": scores,
        "live_ids": live_ids,
    }
    entries.append(record)
    if len(entries) > max_entries:
        entries = entries[-max_entries:]

    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        "\n".join(json.dumps(e, separators=(",", ":")) for e in entries) + "\n",
        encoding="utf-8",
    )
    return entries


def _pearson(xs: Sequence[float], ys: Sequence[float]) -> Optional[float]:
    n = len(xs)
    if n < 4 or n != len(ys):
        return None
    mx = sum(xs) / n
    my = sum(ys) / n
    num = 0.0
    dx2 = 0.0
    dy2 = 0.0
    for x, y in zip(xs, ys):
        dx = x - mx
        dy = y - my
        num += dx * dy
        dx2 += dx * dx
        dy2 += dy * dy
    if dx2 < 1e-10 or dy2 < 1e-10:
        return None
    return num / math.sqrt(dx2 * dy2)


def _t_stat(r: float, n: int) -> float:
    if n <= 2:
        return 0.0
    denom = max(1e-9, 1.0 - r * r)
    return abs(r) * math.sqrt((n - 2) / denom)


def _median_cadence_hours(entries: Sequence[Mapping[str, Any]]) -> float:
    deltas: List[float] = []
    for i in range(1, len(entries)):
        try:
            t1 = datetime.fromisoformat(str(entries[i - 1]["timestamp"]).replace("Z", "+00:00"))
            t2 = datetime.fromisoformat(str(entries[i]["timestamp"]).replace("Z", "+00:00"))
            dh = (t2 - t1).total_seconds() / 3600.0
            if 0.05 <= dh <= 168.0:
                deltas.append(dh)
        except (ValueError, KeyError):
            continue
    if not deltas:
        return 6.0
    deltas.sort()
    return round(deltas[len(deltas) // 2], 1)


def discover_couplings(
    entries: Sequence[Mapping[str, Any]],
    sense_meta: Mapping[str, Mapping[str, Any]],
    *,
    min_samples: int = DEFAULT_MIN_SAMPLES,
    min_abs_r: float = 0.48,
    min_t_stat: float = 2.2,
    max_results: int = 8,
) -> Dict[str, Any]:
    """
    Analyze longitudinal `history.jsonl` entries to discover empirical couplings
    (same-tick and lagged) and per-channel live availability.
    """
    n_entries = len(entries)
    cadence_h = _median_cadence_hours(entries)

    # Compute rolling live uptime for each channel across observed history
    uptime: Dict[str, float] = {}
    if n_entries > 0:
        for sid in sense_meta.keys():
            hits = sum(1 for e in entries if sid in (e.get("live_ids") or []))
            if hits > 0:
                uptime[sid] = round(hits / n_entries, 3)

    if n_entries < min_samples:
        return {
            "generated_at": datetime.now(timezone.utc).isoformat(),
            "status": "accumulating_history",
            "sample_count": n_entries,
            "min_samples": min_samples,
            "cadence_hours": cadence_h,
            "dynamic_channel_count": 0,
            "couplings": [],
            "live_uptime": uptime,
            "note": (
                f"Collecting longitudinal baseline ({n_entries}/{min_samples} cycles logged). "
                "Empirical cross-channel correlations and lagged lead/lag couplings will activate automatically once enough cycles accumulate."
            ),
        }

    # Build aligned raw-value series for each sense, excluding Sense 26 (derived variance)
    series: Dict[str, List[Optional[float]]] = {}
    dynamic_ids: List[str] = []
    for sid, meta in sense_meta.items():
        if sid == "meta_synesthetic_coherence":
            continue
        vals = [
            float(e["values"][sid]) if sid in (e.get("values") or {}) else None
            for e in entries
        ]
        present = [v for v in vals if v is not None]
        if len(present) < min_samples:
            continue
        mean_v = sum(present) / len(present)
        var_v = sum((v - mean_v) ** 2 for v in present) / len(present)
        # Skip flat / constant baseline seeds
        if var_v < 1e-8:
            continue
        series[sid] = vals
        dynamic_ids.append(sid)

    discovered: List[Dict[str, Any]] = []
    checked_pairs = set()

    for i, id_a in enumerate(dynamic_ids):
        for j in range(i + 1, len(dynamic_ids)):
            id_b = dynamic_ids[j]
            pair_key = (id_a, id_b)
            if pair_key in checked_pairs:
                continue
            checked_pairs.add(pair_key)

            best: Optional[Dict[str, Any]] = None

            # Test lag 0 (contemporaneous) and directional lags (A leads B, B leads A)
            for lag in CANDIDATE_LAGS:
                directions: List[Tuple[str, str, int]] = (
                    [(id_a, id_b, 0)] if lag == 0 else [(id_a, id_b, lag), (id_b, id_a, lag)]
                )
                for src, dst, k in directions:
                    if n_entries - k < min_samples:
                        continue
                    xs: List[float] = []
                    ys: List[float] = []
                    src_arr = series[src]
                    dst_arr = series[dst]
                    for idx in range(n_entries - k):
                        vx = src_arr[idx]
                        vy = dst_arr[idx + k]
                        if vx is not None and vy is not None:
                            xs.append(vx)
                            ys.append(vy)
                    n_pair = len(xs)
                    if n_pair < min_samples:
                        continue
                    r = _pearson(xs, ys)
                    if r is None or abs(r) < min_abs_r:
                        continue
                    t_val = _t_stat(r, n_pair)
                    if t_val < min_t_stat:
                        continue

                    # Prefer stronger |r|; require a lagged link to beat lag-0 by at least 0.04
                    # so we don't invent spurious lags on autocorrelated signals.
                    if best is None:
                        pick = True
                    elif k == 0 and best["lag_cycles"] > 0:
                        pick = abs(r) >= abs(best["r"]) - 0.04
                    elif k > 0 and best["lag_cycles"] == 0:
                        pick = abs(r) >= abs(best["r"]) + 0.04
                    else:
                        pick = abs(r) > abs(best["r"])

                    if pick:
                        meta_src = sense_meta[src]
                        meta_dst = sense_meta[dst]
                        cross_domain = meta_src.get("cluster") != meta_dst.get("cluster")
                        best = {
                            "source_id": src,
                            "source_number": meta_src.get("number"),
                            "source_name": meta_src.get("nidra_sense"),
                            "source_cluster": meta_src.get("cluster"),
                            "target_id": dst,
                            "target_number": meta_dst.get("number"),
                            "target_name": meta_dst.get("nidra_sense"),
                            "target_cluster": meta_dst.get("cluster"),
                            "r": round(r, 3),
                            "t_stat": round(t_val, 2),
                            "n": n_pair,
                            "lag_cycles": k,
                            "lag_hours": round(k * cadence_h, 1),
                            "direction": "positive" if r > 0 else "inverse",
                            "cross_domain": cross_domain,
                        }

            if best is not None:
                discovered.append(best)

    # Sort cross-domain discoveries slightly higher when strength is comparable
    discovered.sort(
        key=lambda c: (abs(c["r"]) + (0.06 if c["cross_domain"] else 0.0), c["t_stat"]),
        reverse=True,
    )

    return {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "status": "active",
        "sample_count": n_entries,
        "min_samples": min_samples,
        "cadence_hours": cadence_h,
        "dynamic_channel_count": len(dynamic_ids),
        "couplings": discovered[:max_results],
        "live_uptime": uptime,
        "note": (
            f"Scanned {len(dynamic_ids)} dynamic channels across {n_entries} longitudinal cycles "
            f"(~{cadence_h}h cadence); surfaced {min(len(discovered), max_results)} statistically significant couplings."
        ),
    }
