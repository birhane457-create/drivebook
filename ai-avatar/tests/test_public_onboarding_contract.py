"""Content-contract tests for the public DriveBook product-discovery and onboarding guide."""
from pathlib import Path
import unittest


ROOT = Path(__file__).resolve().parents[1]
KNOWLEDGE = ROOT / "knowledge"


class PublicOnboardingContractTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.guide = (ROOT / "agent" / "guide_core.py").read_text(encoding="utf-8")
        cls.playbook = (KNOWLEDGE / "09_public_onboarding_playbook.md").read_text(encoding="utf-8")
        cls.seller = (KNOWLEDGE / "06_seller_assistant.md").read_text(encoding="utf-8")
        cls.tradies = (KNOWLEDGE / "07_tradies_saas.md").read_text(encoding="utf-8")
        cls.tradies_onboarding = (KNOWLEDGE / "08_tradies_onboarding.md").read_text(encoding="utf-8")
        cls.instructor = (KNOWLEDGE / "03_instructor_howto.md").read_text(encoding="utf-8")

    def test_guide_is_product_discovery_and_onboarding_not_general_chat(self):
        self.assertIn("public product-discovery and onboarding assistant", self.guide)
        self.assertIn("not a general-purpose chatbot", self.guide)
        self.assertIn("DISCOVER", self.guide)
        self.assertIn("SHOW VALUE", self.guide)
        self.assertIn("ONBOARD", self.guide)
        self.assertIn("Do not use repetitive generic endings", self.guide)

    def test_trial_claim_is_bounded_and_no_card_requirement_is_documented(self):
        self.assertIn("14-day", self.playbook)
        self.assertIn("BASIC", self.playbook)
        self.assertIn("credit card or payment details", self.playbook)
        self.assertIn("duration is configurable", self.playbook)
        self.assertIn("does not automatically include", self.playbook)

    def test_official_signup_links_are_present(self):
        self.assertIn("https://drivebook.com.au/register?businessType=driving", self.playbook)
        self.assertIn("https://drivebook.com.au/register/tradies", self.playbook)

    def test_tradies_and_instructor_journeys_are_separate(self):
        self.assertIn("driving-instructor marketplace", self.playbook)
        self.assertIn("separate SaaS product", self.playbook)
        self.assertIn("never mix", self.guide.lower())

    def test_unverified_tradies_workflows_are_not_promised(self):
        self.assertIn("full job-management lifecycle", self.playbook)
        self.assertIn("Quote creation", self.playbook)
        self.assertIn("generally available online payment workflow", self.playbook)
        self.assertIn("do not promise", self.playbook.lower())

    def test_receptionist_eligibility_is_qualified(self):
        self.assertIn("Pro upwards", self.playbook)
        self.assertIn("activation and voice-line setup", self.playbook)
        self.assertIn("initial BASIC trial", self.tradies)

    def test_tradies_signup_flow_includes_no_card_and_supported_industries(self):
        self.assertIn("does not ask for a credit card", self.tradies_onboarding)
        for industry in ("plumbing", "electrical", "beauty", "tax/accounting"):
            self.assertIn(industry, self.tradies_onboarding.lower())

    def test_instructor_trial_and_signup_are_documented(self):
        self.assertIn("14 days", self.instructor)
        self.assertIn("does not ask for a credit card", self.instructor)
        self.assertIn("register?businessType=driving", self.instructor)

    def test_seller_guidance_promotes_a_specific_next_step(self):
        self.assertIn("start the free trial", self.seller)
        self.assertIn("correct registration link", self.seller)
        self.assertIn("one short question", self.seller)


if __name__ == "__main__":
    unittest.main()
