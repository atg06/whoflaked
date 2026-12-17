import pathlib

import pytest


def test_adds():
    assert 1 + 1 == 2


def test_divides_bug():
    assert 7 / 2 == 3


@pytest.mark.parametrize("n", [1, 2])
def test_param(n):
    assert n > 0


def test_slow_service():
    f = pathlib.Path(__file__).parent.parent / ".flip"
    n = int(f.read_text()) if f.exists() else 0
    f.write_text(str(n + 1))
    assert n % 2 == 0
