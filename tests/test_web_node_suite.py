"""The page's own tests live in web/test/*.test.js and run under Node's test runner.
This runs them from pytest, so one command and the CI job cover both suites."""

import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).parent.parent
NODE = shutil.which("node")


@pytest.mark.skipif(NODE is None, reason="node is not installed")
def test_the_pages_own_tests_pass():
    files = sorted(str(p) for p in (ROOT / "web/test").glob("*.test.js"))
    assert files, "no page tests found in web/test"
    out = subprocess.run([NODE, "--test", *files], capture_output=True, text=True, cwd=ROOT, timeout=600)
    assert out.returncode == 0, (out.stdout + out.stderr)[-6000:]
