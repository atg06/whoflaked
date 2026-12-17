from app_state import CACHE, SETTINGS


def test_cache_starts_empty():
    assert CACHE == []


def test_stores_item():
    CACHE.append("item")
    assert "item" in CACHE


def test_reports_size_zero_on_boot():
    assert len(CACHE) == 0


def test_switches_locale():
    SETTINGS["locale"] = "tr"
    assert SETTINGS["locale"] == "tr"


def test_formats_with_active_locale():
    assert SETTINGS["locale"] == "tr"
