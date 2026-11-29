"""Offline tests for the setup's download/integrity/extraction boundaries."""
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import sys
import tarfile
import tempfile
import unittest

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("m0_setup", Path(__file__).with_name("setup.py"))
setup = importlib.util.module_from_spec(spec)
spec.loader.exec_module(setup)
inspector_spec = importlib.util.spec_from_file_location("m0_inspector", Path(__file__).with_name("inspect_codex_hooks.py"))
inspector = importlib.util.module_from_spec(inspector_spec)
inspector_spec.loader.exec_module(inspector)


class SetupTests(unittest.TestCase):
    def test_verified_download_and_no_overwrite(self):
        with tempfile.TemporaryDirectory(prefix="flow-m0-setup-") as directory:
            root = Path(directory)
            source = root / "source"
            source.write_bytes(b"fixture")
            target = root / "target"
            setup.download(source.as_uri(), target, hashlib.sha256(b"fixture").hexdigest())
            self.assertEqual(target.read_bytes(), b"fixture")
            with self.assertRaisesRegex(RuntimeError, "overwrite"):
                setup.download(source.as_uri(), target)

    def test_checksum_and_size_limits(self):
        with tempfile.TemporaryDirectory(prefix="flow-m0-setup-") as directory:
            root = Path(directory)
            source = root / "source"
            source.write_bytes(b"fixture")
            with self.assertRaisesRegex(RuntimeError, "checksum"):
                setup.download(source.as_uri(), root / "bad-hash", "0" * 64)
            with self.assertRaisesRegex(RuntimeError, "size limit"):
                setup.download(source.as_uri(), root / "too-big", max_bytes=1)

    def test_archive_traversal_is_rejected(self):
        with tempfile.TemporaryDirectory(prefix="flow-m0-setup-") as directory:
            root = Path(directory)
            archive = root / "archive.tar"
            with tarfile.open(archive, "w") as bundle:
                member = tarfile.TarInfo("../escaped")
                member.size = 1
                bundle.addfile(member, io.BytesIO(b"x"))
            with self.assertRaises(tarfile.FilterError):
                setup.extract_node(archive, root / "destination")
            self.assertFalse((root / "escaped").exists())

    def test_hook_metadata_drops_commands_warning_text_and_unknown_fields(self):
        safe = inspector.sanitize({"data": [{"cwd": "/fixture", "warnings": ["synthetic warning text"], "errors": [],
            "hooks": [{"command": "synthetic-private-command", "trustStatus": "untrusted", "unknown": "synthetic-secret"}]}]})
        self.assertEqual(safe[0]["warnings"], 1)
        self.assertEqual(safe[0]["hooks"][0]["trustStatus"], "untrusted")
        self.assertNotIn("synthetic", json.dumps(safe))


if __name__ == "__main__":
    unittest.main()
