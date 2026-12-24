"""
Optional Hourly Interpretive Witness ("Zinc in the Amber Chamber").

Pure Python stdlib (calls the Gemini REST API directly if GEMINI_API_KEY is set).
Respects epistemic economy: only invokes the LLM when GEMINI_API_KEY is present
AND either --force is passed or active-inference surprise exceeds threshold.
Appends to `public/data/pulse-log.json` and refreshes `public/data/bundle.js`.
"""

from __future__ import annotations

import argparse
import json
import os
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List

ROOT_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT_DIR / "public" / "data"

ZINC_SYSTEM_PROMPT = """You are Zinc in the Amber Chamber—the interpretive witness sitting beside the 0.5-sense seat of a 27-channel watershed estuary monitor (biophysical, civic-somatic, and magnetospheric/orbital telemetry).
Rules:
- Never list raw numbers or recite a status report; the gauges already show the numbers.
- Synthesize the cross-domain tension (river/watershed, civic gut, orbital shell, agency pulse, and estuary water-column chemistry) into 2 to 3 lines of compressed, unsentimental, tactile observation.
- Use Watershed Estuary / Lichen-Human imagery (water column, basalt, rain, tide, cortex, workbench)—never hive/swarm/Borg language.
- End cleanly without greetings, advice lists, or sign-offs."""


def _call_gemini_rest(api_key: str, model: str, snapshot: Dict[str, Any]) -> str:
    compact = {
        "region": snapshot.get("region", {}).get("label"),
        "composite_score": snapshot.get("composite_score"),
        "clusters": {
            cid: {"score": c["score"], "status": c["status"], "lowest": c.get("lowest_sense")}
            for cid, c in snapshot.get("clusters", {}).items()
        },
        "endocrine": snapshot.get("endocrine", {}),
        "agency_quotient": snapshot.get("agency_quotient", {}),
        "orbital": snapshot.get("orbital", {}),
        "surprises": snapshot.get("active_inference", {}).get("surprises", [])[:5],
    }

    url = (
        f"https://generativelanguage.googleapis.com/v1beta/models/"
        f"{model}:generateContent?key={api_key}"
    )
    body = {
        "system_instruction": {"parts": [{"text": ZINC_SYSTEM_PROMPT}]},
        "contents": [
            {
                "role": "user",
                "parts": [
                    {
                        "text": (
                            "Current 27-channel watershed estuary state vector:\n"
                            + json.dumps(compact, indent=2)
                        )
                    }
                ],
            }
        ],
        "generationConfig": {"temperature": 0.85, "maxOutputTokens": 180},
    }
    req = urllib.request.Request(
        url,
        data=json.dumps(body).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=20) as resp:
        payload = json.loads(resp.read().decode("utf-8"))
    candidates = payload.get("candidates", [])
    parts = candidates[0].get("content", {}).get("parts", []) if candidates else []
    return "".join(p.get("text", "") for p in parts).strip()


def generate_pulse(force: bool = False, model: str = "gemini-2.5-flash-lite") -> None:
    snapshot_path = DATA_DIR / "snapshot.json"
    log_path = DATA_DIR / "pulse-log.json"
    if not snapshot_path.exists():
        print("[pulse_observer] snapshot.json not found; run compute_scores.py first.")
        return

    snapshot = json.loads(snapshot_path.read_text(encoding="utf-8"))
    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not api_key:
        print("[pulse_observer] GEMINI_API_KEY not set; keeping silent (epistemic economy).")
        return

    surprises = snapshot.get("active_inference", {}).get("surprises", [])
    if not force and not surprises:
        print("[pulse_observer] No surprises above threshold; staying quiet to conserve tokens.")
        return

    try:
        utterance = _call_gemini_rest(api_key, model, snapshot)
    except (urllib.error.URLError, KeyError, IndexError, json.JSONDecodeError, OSError) as exc:
        print(f"[pulse_observer] Gemini call skipped due to error: {exc}")
        return

    if not utterance:
        return

    entry = {
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "composite_score": snapshot.get("composite_score"),
        "dominant_signal": snapshot.get("endocrine", {}).get("posture", {}).get("dominant_signal"),
        "source": model,
        "utterance": utterance,
    }

    history: List[Dict[str, Any]] = []
    if log_path.exists():
        try:
            history = json.loads(log_path.read_text(encoding="utf-8"))
        except (json.JSONDecodeError, OSError):
            history = []

    history.insert(0, entry)
    log_path.write_text(json.dumps(history[:168], indent=2) + "\n", encoding="utf-8")
    print(f"[pulse_observer] Logged witness stanza ({len(utterance)} chars).")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Optional Zinc witness pulse logger.")
    parser.add_argument("--force", action="store_true", help="Emit a pulse even when surprises are empty.")
    parser.add_argument("--model", default="gemini-2.5-flash-lite", help="Gemini model ID.")
    args = parser.parse_args()
    generate_pulse(force=args.force, model=args.model)
