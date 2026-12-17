from app_state import FLAGS


class TestFeatureFlags:
    def test_enables_beta(self):
        FLAGS.add("beta")

    def test_unrelated(self):
        assert True

    def test_enables_dark_mode(self):
        FLAGS.add("dark")

    def test_more_unrelated(self):
        assert 2 > 1


def test_default_theme_is_light():
    # Only breaks when BOTH flags were left on by earlier tests.
    assert not {"beta", "dark"} <= FLAGS
