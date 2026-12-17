from app_state import CACHE


def test_cache_clean_in_other_module():
    assert CACHE == []
