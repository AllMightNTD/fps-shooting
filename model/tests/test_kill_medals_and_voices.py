import os
import subprocess
import unittest
from PIL import Image

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
MEDAL_FILES = [
    "medal_1_kill.webp",
    "medal_2_kill.webp",
    "medal_3_kill.webp",
    "medal_4_kill.webp",
    "medal_5_kill.webp",
    "medal_6_kill.webp",
    "medal_ace_kill.webp",
]
VOICE_FILES = [
    "kill_first_blood.mp3",
    "kill_1.mp3",
    "kill_2.mp3",
    "kill_3.mp3",
    "kill_4.mp3",
    "kill_5.mp3",
    "kill_6.mp3",
    "kill_ace.mp3",
]


class TestKillMedalsAndVoices(unittest.TestCase):
    def test_medal_webp_assets_exist_with_alpha(self):
        assets_dir = os.path.join(ROOT, "public", "assets")
        for name in MEDAL_FILES:
            path = os.path.join(assets_dir, name)
            self.assertTrue(os.path.isfile(path), f"Missing medal WebP: {path}")
            with Image.open(path) as im:
                self.assertEqual(im.size, (512, 512))
                rgba = im.convert("RGBA")
                self.assertEqual(rgba.getpixel((0, 0))[3], 0, f"{name} corner must be transparent")
                alpha_min, alpha_max = rgba.getchannel("A").getextrema()
                self.assertEqual(alpha_min, 0)
                self.assertGreater(alpha_max, 240)

    def test_announcer_mp3_files_exist_and_decode_cleanly(self):
        medals_sound_dir = os.path.join(ROOT, "sound", "medals")
        for name in VOICE_FILES:
            path = os.path.join(medals_sound_dir, name)
            self.assertTrue(os.path.isfile(path), f"Missing voice MP3: {path}")
            self.assertGreater(os.path.getsize(path), 8_000, f"Voice MP3 suspiciously small: {name}")
            probe = subprocess.run(
                ["ffmpeg", "-v", "error", "-i", path, "-f", "null", "-"],
                capture_output=True,
                text=True,
            )
            self.assertEqual(probe.returncode, 0, f"ffmpeg failed decoding {name}: {probe.stderr}")


if __name__ == "__main__":
    unittest.main()

