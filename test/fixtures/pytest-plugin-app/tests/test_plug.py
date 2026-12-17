def test_fills_cache(plug_cache):
    plug_cache.append("x")
    assert len(plug_cache) == 1


def test_cache_is_empty_on_boot(plug_cache):
    assert plug_cache == []
