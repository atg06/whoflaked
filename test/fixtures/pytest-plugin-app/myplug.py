"""A local pytest plugin that tests need (loaded with -p myplug)."""
import pytest

CACHE = []


@pytest.fixture
def plug_cache():
    return CACHE
