import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT_DIR / "scripts"))

from active_inference import active_inference_step
from discover_couplings import append_history_entry, discover_couplings
from endocrine_engine import DEFAULT_STATE, describe_estuary_posture, metabolize_hormones
from compute_scores import normalize_sense_score, run_pipeline


class TestEndocrineEngine(unittest.TestCase):
    def test_missing_keys_and_unknown_keys_are_safe(self):
        out = metabolize_hormones(
            {"mobilization": 0.4, "unknown_hormone": 0.9},
            surprises={},
            aq_metrics={},
            hours_elapsed=1.0,
            local_hour=12,
        )
        self.assertEqual(set(out.keys()), {"mobilization", "co_regulation", "growth", "torpor"})
        self.assertTrue(all(0.05 <= v <= 1.0 for v in out.values()))

    def test_negative_surprise_triggers_mobilization(self):
        baseline = metabolize_hormones(
            {"mobilization": 0.2, "co_regulation": 0.5, "growth": 0.5, "torpor": 0.2},
            surprises={},
            aq_metrics={},
            hours_elapsed=1.0,
            local_hour=12,
        )
        spiked = metabolize_hormones(
            {"mobilization": 0.2, "co_regulation": 0.5, "growth": 0.5, "torpor": 0.2},
            surprises={"biophysical_flow": {"z": -3.2}},
            aq_metrics={},
            hours_elapsed=1.0,
            local_hour=12,
        )
        self.assertGreater(spiked["mobilization"], baseline["mobilization"])

    def test_torpor_secretes_on_night_noise_and_low_recovery(self):
        day_calm = metabolize_hormones(
            {"mobilization": 0.2, "co_regulation": 0.5, "growth": 0.5, "torpor": 0.2},
            surprises={},
            aq_metrics={"somatic_recovery_proxy": 0.8},
            hours_elapsed=1.0,
            cross_domain_std=8.0,
            local_hour=13,
        )
        night_loaded = metabolize_hormones(
            {"mobilization": 0.2, "co_regulation": 0.5, "growth": 0.5, "torpor": 0.2},
            surprises={},
            aq_metrics={"somatic_recovery_proxy": 0.32},
            hours_elapsed=1.0,
            cross_domain_std=24.0,
            local_hour=23,
        )
        self.assertGreater(night_loaded["torpor"], day_calm["torpor"])

    def test_quorum_secretions_nudge_pool(self):
        calm = metabolize_hormones(DEFAULT_STATE, {}, {}, hours_elapsed=1.0, local_hour=14)
        building = metabolize_hormones(
            DEFAULT_STATE,
            {},
            {},
            hours_elapsed=1.0,
            local_hour=14,
            quorum_postures=["building", "grounded"],
        )
        self.assertGreater(building["growth"], calm["growth"])
        self.assertGreater(building["co_regulation"], calm["co_regulation"])

    def test_posture_descriptors(self):
        braced = describe_estuary_posture({"mobilization": 0.72, "co_regulation": 0.4, "growth": 0.3, "torpor": 0.2})
        self.assertEqual(braced["estuary_phase"], "Braced Estuary")
        stasis = describe_estuary_posture({"mobilization": 0.2, "co_regulation": 0.4, "growth": 0.3, "torpor": 0.68})
        self.assertEqual(stasis["estuary_phase"], "Poikilohydric Stasis")
        swell = describe_estuary_posture({"mobilization": 0.2, "co_regulation": 0.5, "growth": 0.74, "torpor": 0.2})
        self.assertEqual(swell["estuary_phase"], "Swell & Fruit")


class TestActiveInferenceAndScoring(unittest.TestCase):
    def test_surprise_detection_and_prior_update(self):
        senses = [
            {
                "id": "biophysical_flow",
                "number": 1,
                "nidra_sense": "Fluid Flow",
                "cluster": "biophysical",
                "value": 9500.0,
                "fallback_value": 5000.0,
                "expected_std": 1000.0,
                "unit": "cfs",
                "provenance": "live",
                "latency_ms": 120.0,
            }
        ]
        priors_0 = {"cycles": 1, "calibration_ema": 0.85, "channels": {"biophysical_flow": {"predicted_next": 5000.0, "expected_std": 1000.0, "observations": 2}}}
        updated, surprises, diag = active_inference_step(senses, priors_0)
        self.assertIn("biophysical_flow", surprises)
        self.assertAlmostEqual(surprises["biophysical_flow"]["z"], 4.5, places=1)
        self.assertGreater(updated["channels"]["biophysical_flow"]["predicted_next"], 5000.0)
        self.assertEqual(diag["proprioception"]["live_feeds"], 1)

    def test_normalize_sense_score_modes(self):
        self.assertEqual(
            normalize_sense_score(5000, {"direction": "optimal_band", "optimal_min": 2500, "optimal_max": 12000, "critical_low": 900, "critical_high": 35000}),
            93,
        )
        self.assertEqual(
            normalize_sense_score(10, {"direction": "lower_is_better", "ideal": 10, "critical": 100}),
            100,
        )
        self.assertEqual(
            normalize_sense_score(100, {"direction": "higher_is_better", "ideal": 100, "critical": 0}),
            100,
        )

    def test_full_offline_pipeline(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_root = Path(tmp)
            (tmp_root / "config").mkdir()
            (tmp_root / "public" / "data").mkdir(parents=True)
            (tmp_root / "config" / "thresholds.json").write_text(
                (ROOT_DIR / "config" / "thresholds.json").read_text(encoding="utf-8"),
                encoding="utf-8",
            )
            (tmp_root / "public" / "data" / "manual-field-log.json").write_text(
                (ROOT_DIR / "public" / "data" / "manual-field-log.json").read_text(encoding="utf-8"),
                encoding="utf-8",
            )
            snap = run_pipeline(root_dir=tmp_root, offline=True, hours_override=1.0)
            self.assertEqual(len(snap["senses"]), 27)
            self.assertTrue(0 <= snap["composite_score"] <= 100)
            # Personal HRV (Sense 18) must remain unconnected unless explicitly logged
            sense_18 = next(s for s in snap["senses"] if s["number"] == 18)
            self.assertEqual(sense_18["provenance"], "unconnected")
            self.assertIsNone(sense_18["value"])
            self.assertIsNone(snap["agency_quotient"]["sub_indices"]["somatic_recovery_proxy"])
            self.assertTrue((tmp_root / "public" / "data" / "snapshot.json").exists())
            self.assertTrue((tmp_root / "public" / "data" / "bundle.js").exists())
            self.assertTrue((tmp_root / "public" / "data" / "endocrine_state.json").exists())
            self.assertTrue((tmp_root / "public" / "data" / "priors.json").exists())
            self.assertTrue((tmp_root / "public" / "data" / "history.jsonl").exists())
            self.assertTrue((tmp_root / "public" / "data" / "couplings.json").exists())
            self.assertEqual(snap["active_inference"]["couplings"]["status"], "accumulating_history")


class TestLongitudinalCouplingDiscovery(unittest.TestCase):
    def _meta(self):
        return {
            "biophysical_flow": {"number": 1, "nidra_sense": "Fluid Flow", "cluster": "biophysical"},
            "biophysical_turbidity": {"number": 2, "nidra_sense": "Turbidity", "cluster": "biophysical"},
            "biophysical_baroception": {"number": 4, "nidra_sense": "Baroception", "cluster": "biophysical"},
            "meta_chronoception": {"number": 24, "nidra_sense": "Chronoception", "cluster": "meta_noetic"},
            "civic_shelter": {"number": 13, "nidra_sense": "Shelter", "cluster": "civic_somatic"},
        }

    def test_sparse_history_never_fabricates_couplings(self):
        entries = [
            {"timestamp": f"2026-12-20T0{i}:00:00Z", "values": {"biophysical_flow": 5000 + i * 100}, "live_ids": ["biophysical_flow"]}
            for i in range(4)
        ]
        res = discover_couplings(entries, self._meta(), min_samples=8)
        self.assertEqual(res["status"], "accumulating_history")
        self.assertEqual(res["couplings"], [])
        self.assertEqual(res["sample_count"], 4)

    def test_discovers_same_tick_and_lagged_cross_domain_couplings_and_skips_flat_seeds(self):
        import math
        from datetime import datetime, timedelta, timezone

        base_dt = datetime(2026, 12, 1, 0, 0, tzinfo=timezone.utc)
        # 18 six-hour ticks:
        #   - flow & turbidity move strongly together at lag 0
        #   - barometric pressure leads chronoception by 2 ticks (+12h) inversely
        #   - civic_shelter is a flat baseline seed (constant 51.8) -> must be ignored
        baro_series = [1015.0 + 12.0 * math.sin(i * 0.7) for i in range(20)]
        entries = []
        for i in range(18):
            ts = (base_dt + timedelta(hours=6 * i)).isoformat()
            flow = 4000.0 + 1800.0 * math.cos(i * 0.55)
            turb = 5.0 + 0.004 * (flow - 4000.0) + (0.2 if i % 2 == 0 else -0.2)
            # Chronoception inversely mirrors barometric pressure from 2 ticks earlier
            chrono = 0.65 - 0.015 * (baro_series[max(0, i - 2)] - 1015.0)
            entries.append(
                {
                    "timestamp": ts,
                    "values": {
                        "biophysical_flow": flow,
                        "biophysical_turbidity": turb,
                        "biophysical_baroception": baro_series[i],
                        "meta_chronoception": chrono,
                        "civic_shelter": 51.8,
                    },
                    "live_ids": ["biophysical_flow", "biophysical_turbidity", "biophysical_baroception", "meta_chronoception"],
                }
            )

        res = discover_couplings(entries, self._meta(), min_samples=8)
        self.assertEqual(res["status"], "active")
        self.assertEqual(res["cadence_hours"], 6.0)
        self.assertEqual(res["dynamic_channel_count"], 4)  # flat civic_shelter excluded

        # Must discover flow <-> turbidity (lag 0, positive)
        ft = next(
            (c for c in res["couplings"] if {c["source_id"], c["target_id"]} == {"biophysical_flow", "biophysical_turbidity"}),
            None,
        )
        self.assertIsNotNone(ft)
        self.assertEqual(ft["lag_cycles"], 0)
        self.assertGreater(ft["r"], 0.9)

        # Must discover baroception -> (+12h) -> chronoception (lag 2, inverse, cross-domain)
        bc = next(
            (c for c in res["couplings"] if c["source_id"] == "biophysical_baroception" and c["target_id"] == "meta_chronoception"),
            None,
        )
        self.assertIsNotNone(bc)
        self.assertEqual(bc["lag_cycles"], 2)
        self.assertEqual(bc["lag_hours"], 12.0)
        self.assertLess(bc["r"], -0.8)
        self.assertTrue(bc["cross_domain"])

    def test_history_deduplication_within_min_gap(self):
        with tempfile.TemporaryDirectory() as tmp:
            hpath = Path(tmp) / "history.jsonl"
            snap1 = {"generated_at": "2026-12-23T12:00:00+00:00", "composite_score": 70, "senses": []}
            snap2 = {"generated_at": "2026-12-23T12:02:00+00:00", "composite_score": 71, "senses": []}
            snap3 = {"generated_at": "2026-12-23T18:00:00+00:00", "composite_score": 72, "senses": []}
            append_history_entry(hpath, snap1, min_gap_seconds=300)
            append_history_entry(hpath, snap2, min_gap_seconds=300)  # skipped (< 5m)
            entries = append_history_entry(hpath, snap3, min_gap_seconds=300)
            self.assertEqual(len(entries), 2)


if __name__ == "__main__":
    unittest.main()
