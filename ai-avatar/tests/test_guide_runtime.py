import json
import sys
import unittest
from pathlib import Path

AGENT_DIR = Path(__file__).resolve().parents[1] / "agent"
sys.path.insert(0, str(AGENT_DIR))

from guide_runtime import (  # noqa: E402
    ACTION_REGISTRY,
    EphemeralSessionStore,
    SessionState,
    action_is_allowed,
    apply_completed_turn,
    state_from_dict,
)


def payload(category="tradies", action="START_TRADIES_TRIAL"):
    return {
        "assistant_reply": "You can start with the Tradies registration flow.",
        "visitor_category": category,
        "business_type": "plumbing" if category == "tradies" else "",
        "objective": "manage enquiries",
        "readiness": "ready_to_register",
        "confidence": 0.95,
        "next_behaviour": "recommend_action",
        "action_id": action,
        "explicit_facts": {
            "visitor_category": category,
            "business_type": "plumbing" if category == "tradies" else "",
            "objective": "manage enquiries",
            "stated_constraints": ["no credit card to start"],
        },
        "interests": ["online bookings", "calendar"],
    }


class GuideRuntimeTests(unittest.TestCase):
    def test_session_state_is_bounded_after_trimming(self):
        state = SessionState()
        state.explicit_facts.objective = "x" * 500
        state.explicit_facts.business_type = "y" * 500
        state.explicit_facts.stated_constraints = ["z" * 500] * 10
        state.inferred_context.objective = "a" * 500
        state.inferred_context.interests = ["b" * 500] * 10
        encoded = state.serialise_bounded()
        self.assertLessEqual(len(encoded), 1200)
        parsed = json.loads(encoded)
        self.assertLessEqual(len(parsed["explicit_facts"]["stated_constraints"]), 3)
        self.assertLessEqual(len(parsed["inferred_context"]["interests"]), 3)

    def test_explicit_category_overrides_new_inference(self):
        state = SessionState()
        state.explicit_facts.visitor_category = "driving_instructor"
        turn = payload("tradies", "START_TRADIES_TRIAL")
        turn["explicit_facts"] = {
            "visitor_category": "unknown",
            "business_type": "",
            "objective": "",
            "stated_constraints": [],
        }
        result, updated = apply_completed_turn(turn, state)
        self.assertEqual(result["visitor_category"], "driving_instructor")
        self.assertIsNone(result["action"])
        self.assertEqual(updated.explicit_facts.visitor_category, "driving_instructor")

    def test_new_explicit_path_correction_updates_previous_explicit_category(self):
        state = SessionState()
        state.explicit_facts.visitor_category = "driving_instructor"
        turn = payload("tradies", "START_TRADIES_TRIAL")
        result, updated = apply_completed_turn(turn, state)
        self.assertEqual(result["visitor_category"], "tradies")
        self.assertEqual(updated.explicit_facts.visitor_category, "tradies")
        self.assertIsNotNone(result["action"])

    def test_action_is_validated_against_category(self):
        state = SessionState()
        state.inferred_context.visitor_category = "tradies"
        self.assertTrue(action_is_allowed("START_TRADIES_TRIAL", state))
        self.assertFalse(action_is_allowed("JOIN_INSTRUCTOR", state))

    def test_action_url_is_from_allowlisted_registry(self):
        for action in ACTION_REGISTRY.values():
            self.assertTrue(action["url"].startswith("https://"))
            self.assertIn("drivebook", action["url"])
        self.assertEqual(
            ACTION_REGISTRY["FIND_INSTRUCTOR"]["url"],
            "https://drivebook.com.au/instructors",
        )

    def test_invalid_structured_turn_is_rejected_without_state_mutation(self):
        state = SessionState()
        with self.assertRaises(ValueError):
            apply_completed_turn({"assistant_reply": "partial"}, state)
        self.assertEqual(state.inferred_context.visitor_category, "unknown")

    def test_ephemeral_store_expires_and_enforces_max_size(self):
        store = EphemeralSessionStore(ttl_seconds=900, max_size=2)
        store.set("a", SessionState())
        store.set("b", SessionState())
        store.set("c", SessionState())
        self.assertEqual(len(store._items), 2)
        self.assertNotIn("a", store._items)

    def test_state_round_trip_is_bounded(self):
        state = state_from_dict({
            "explicit_facts": {"visitor_category": "tradies", "stated_constraints": ["no card"]},
            "inferred_context": {"visitor_category": "tradies", "readiness": "ready_to_register"},
        })
        self.assertEqual(state.explicit_facts.visitor_category, "tradies")
        self.assertLessEqual(len(state.serialise_bounded()), 1200)


if __name__ == "__main__":
    unittest.main()
