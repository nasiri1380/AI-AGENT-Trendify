import hashlib
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from trendify_desktop import search, approved_file, read_file, root_check, dpapi, Metrics, clean_token, setup_inputs, verify_device, BridgeError, LIMIT

class DesktopTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(dir=Path.home() if os.name=="nt" else None)
        self.base = Path(self.tmp.name)
        self.root = self.base / "shared"
        self.root.mkdir()
    def tearDown(self):
        self.tmp.cleanup()
    def test_search_and_approval(self):
        p = self.root / "Report.txt"
        p.write_bytes(b"sample")
        items, cache = search(self.root, "report")
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["sha256"], hashlib.sha256(b"sample").hexdigest())
        self.assertEqual(approved_file(self.root, items[0], cache), b"sample")
        with self.assertRaises(ValueError):
            approved_file(self.root, dict(items[0], name="other.txt"), cache)
        p.write_bytes(b"changed")
        with self.assertRaises(ValueError):
            approved_file(self.root, items[0], cache)
    def test_outside_symlinks_and_hardlinks(self):
        outside = self.base / "secret.txt"
        outside.write_text("outside")
        try:
            (self.root / "link.txt").symlink_to(outside)
            (self.root / "escape").symlink_to(self.base, target_is_directory=True)
        except OSError:
            self.skipTest("Symlink privilege unavailable")
        os.link(outside, self.root / "hard.txt")
        for name in ("link", "secret", "hard"):
            self.assertEqual(search(self.root, name)[0], [])
        with self.assertRaises(ValueError):
            read_file(self.root, outside)
        with self.assertRaises(ValueError):
            read_file(self.root, self.root / "link.txt")
    def test_excludes_sensitive_and_oversized_types(self):
        for filename in ("test.exe", "test.pem", ".test.txt"):
            (self.root / filename).write_bytes(b"example")
        with (self.root / "test.pdf").open("wb") as f:
            f.truncate(LIMIT + 1)
        self.assertEqual(search(self.root, "test")[0], [])
    def test_persian_matching(self):
        (self.root / "كتاب.pdf").write_bytes(b"example")
        self.assertEqual(len(search(self.root, "کتاب")[0]), 1)
    def test_unapproved_key_and_root(self):
        with self.assertRaises(ValueError):
            approved_file(self.root, {"key":"fake"}, {})
        with self.assertRaises(ValueError):
            root_check(Path(self.root.anchor))

    def test_pasted_token_validation(self):
        token = "ab01" * 16
        self.assertEqual(clean_token(token), token)
        self.assertEqual(clean_token("  " + token.upper() + "\r\n"), token)
        for bad in ("", token[:-1], token+"a", token[:32]+" "+token[32:], "z"*64):
            with self.assertRaises(ValueError):
                clean_token(bad)

    def test_connect_validates_consent_folder_and_token(self):
        token = "a"*64
        with self.assertRaisesRegex(ValueError, "authorize"):
            setup_inputs(token, str(self.root), False)
        with self.assertRaisesRegex(ValueError, "64 hexadecimal"):
            setup_inputs("bad", str(self.root), True)
        with self.assertRaisesRegex(ValueError, "Use default folder"):
            setup_inputs(token, str(self.root.anchor), True)
        with self.assertRaisesRegex(ValueError, "missing"):
            setup_inputs(token, str(self.root / "missing"), True)
        self.assertEqual(setup_inputs(token, str(self.root), True), (token,self.root))

    def test_verify_reports_invalid_token_network_and_success(self):
        token = "a"*64
        with patch("trendify_desktop.request", return_value={"ok":True,"name":"office"}) as mock:
            self.assertEqual(verify_device(token),"office")
            mock.assert_called_once_with(token, "verify", timeout=12)
        for code, reason in [(401,"revoked"),(0,"Cannot reach"),(404,"does not support"),(503,"HTTP 503")]:
            with patch("trendify_desktop.request", side_effect=BridgeError(code)):
                with self.assertRaisesRegex(ValueError, reason):
                    verify_device(token)
        with patch("trendify_desktop.request", return_value={"ok":False}):
            with self.assertRaisesRegex(ValueError,"unexpected"):
                verify_device(token)

    @unittest.skipUnless(os.name=="nt", "Windows DPAPI and metrics")
    def test_windows_native_services(self):
        sample=b"test-only-secret"
        protected=dpapi(sample)
        self.assertNotEqual(protected,sample)
        self.assertEqual(dpapi(protected,decrypt=True),sample)
        metrics=Metrics().sample(self.root)
        self.assertIn("ram",metrics)
        self.assertIn("disk",metrics)
        self.assertTrue(all(0 <= x <= 100 for x in metrics.values()))

if __name__ == "__main__":
    unittest.main()
