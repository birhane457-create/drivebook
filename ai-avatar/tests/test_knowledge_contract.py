"""Lightweight content-contract checks for the DriveBook voice guide knowledge.

Run from the repository root:
    python -m unittest discover -s ai-avatar/tests -v
"""
from pathlib import Path
import unittest

KNOWLEDGE = Path(__file__).resolve().parents[1] / "knowledge"


class KnowledgeContractTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.overview = (KNOWLEDGE / "01_platform_overview.md").read_text(encoding="utf-8")
        cls.instructor = (KNOWLEDGE / "03_instructor_howto.md").read_text(encoding="utf-8")
        cls.policies = (KNOWLEDGE / "04_policies_faq.md").read_text(encoding="utf-8")
        cls.subscriptions = (KNOWLEDGE / "05_subscription_features.md").read_text(encoding="utf-8")
        cls.seller = (KNOWLEDGE / "06_seller_assistant.md").read_text(encoding="utf-8")
        cls.tradies = (KNOWLEDGE / "07_tradies_saas.md").read_text(encoding="utf-8")
        cls.tradies_onboarding = (KNOWLEDGE / "08_tradies_onboarding.md").read_text(encoding="utf-8")
        cls.agent_source = (KNOWLEDGE.parent / "agent" / "guide_core.py").read_text(encoding="utf-8")

    def test_studio_is_not_multi_provider(self):
        self.assertIn("Multi-provider management belongs to a future BUSINESS tier", self.subscriptions)
        self.assertNotIn("Multi-instructor management: run a driving school", self.subscriptions)

    def test_full_white_label_is_not_claimed_as_current(self):
        self.assertIn("future roadmap item", self.subscriptions)
        self.assertNotIn("Full white-label branding:", self.subscriptions)

    def test_ai_receptionist_is_conditional(self):
        self.assertIn("AI receptionist as a Premium feature", self.subscriptions)
        self.assertIn("not automatically live", self.subscriptions)
        self.assertNotIn("included in PRO, STUDIO, and PREMIUM", self.subscriptions)

    def test_tradies_and_marketplace_are_distinguished(self):
        self.assertIn("separate DriveBook for Tradies / SaaS pathway", self.overview)
        self.assertIn("do not describe them as being listed in the driving-instructor marketplace", self.overview.lower())

    def test_policy_answers_are_brief_and_refer_to_official_terms(self):
        self.assertIn("Do not recite long policy clauses", self.policies)
        self.assertIn("current official document", self.policies)

    def test_seller_assistant_prioritises_provider_benefits(self):
        self.assertIn("practical benefits", self.seller)
        self.assertIn("Ask one question at a time", self.seller)

    def test_marketplace_subscription_document_is_explicitly_instructor_only(self):
        self.assertIn("driving-instructor marketplace only", self.subscriptions.lower())
        self.assertIn("do not use its plan prices", self.subscriptions.lower())

    def test_tradies_pricing_has_its_own_source_and_environment_caveat(self):
        self.assertIn("A$29", self.tradies)
        self.assertIn("A$79", self.tradies)
        self.assertIn("A$129", self.tradies)
        self.assertIn("A$199", self.tradies)
        self.assertIn("environment", self.tradies.lower())
        self.assertIn("GST", self.tradies)

    def test_tradies_white_label_and_domain_claims_are_not_overstated(self):
        self.assertIn("full saas white-label", self.tradies.lower())
        self.assertIn("not confirmed", self.tradies.lower())
        self.assertIn("custom domain", self.tradies.lower())

    def test_tradies_payment_and_receptionist_conflicts_are_disclosed(self):
        self.assertIn("conflict", self.tradies.lower())
        self.assertIn("pro and above", self.tradies.lower())
        self.assertIn("saasPaymentsEnabled", self.tradies)

    def test_tradies_onboarding_uses_canonical_route_and_allow_list(self):
        self.assertIn("https://drivebook.com.au/register/tradies", self.tradies_onboarding)
        for industry in ("plumber", "electrician", "beauty", "tax"):
            self.assertIn(industry, self.tradies_onboarding.lower())
        self.assertIn("builder", self.tradies_onboarding.lower())
        self.assertIn("email-verification message", self.tradies_onboarding.lower())

    def test_agent_prompt_enforces_model_specific_knowledge(self):
        self.assertIn("07_tradies_saas.md", self.agent_source)
        self.assertIn("05_subscription_features.md", self.agent_source)
        self.assertIn("driving-instructor marketplace-only", self.agent_source)

    def test_instructor_documents_are_not_invented(self):
        self.assertIn("Do not invent a universal document checklist", self.instructor)
        self.assertNotIn("2–5 business days", self.instructor)


if __name__ == "__main__":
    unittest.main()
