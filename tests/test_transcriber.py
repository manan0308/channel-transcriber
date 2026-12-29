"""No network, model files, credentials or optional packages needed."""

import contextlib
import io
import importlib.util
from pathlib import Path
import sqlite3
import json
import zipfile
import wave
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from src import channel_transcriber as app


class FakeYouTube:
    downloads = []

    def __init__(self, options):
        self.options = options

    def __enter__(self):
        return self

    def __exit__(self, *args):
        pass

    def extract_info(self, url, download):
        if not download:
            entries = [
                {"id": "UC012345678", "title": "A first test"},
                {"id": "abc12345678", "title": "Another / test"},
                {"id": "abc12345678"},
                {"id": "../outside!"},
                None,
            ]
            return {"channel": "Test / Channel", "entries": entries[:self.options["playlistend"]]}
        self.downloads.append(url)
        Path(self.options["outtmpl"] % {"ext": "webm"}).write_bytes(b"simulated audio")
        return {"ext": "webm"}


class FakeWhisper:
    def __init__(self, model_size, **options):
        self.options = options

    def transcribe(self, path, **options):
        if not Path(path).is_file():
            raise ValueError("Missing audio")
        return iter([SimpleNamespace(start=3662.7, end=3664.99, text=" Synthetic speech.")]), SimpleNamespace(
            language="en", duration=3665.1
        )


class AudioIntegrationTests(unittest.TestCase):
    @unittest.skipUnless(importlib.util.find_spec("faster_whisper"), "install requirements.txt for audio decoding")
    def test_installed_decoder_reads_pcm(self):
        from faster_whisper.audio import decode_audio
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "blank.wav"
            with wave.open(str(path), "wb") as audio:
                audio.setparams((1,2,16000,0,"NONE","NONE"))
                audio.writeframes(bytes(32000))
            self.assertEqual(len(decode_audio(str(path), sampling_rate=16000)), 16000)


class TranscriberTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.database = self.root / "transcription_progress.db"
        self.command = ["--channel", "https://www.youtube.com/@example/videos/"]
        FakeYouTube.downloads.clear()
        for change in (
            patch.object(app, "youtube_client", FakeYouTube),
            patch.dict(sys.modules, {"faster_whisper": SimpleNamespace(WhisperModel=FakeWhisper)}),
            patch.object(app.logging, "basicConfig"),
        ):
            change.start()
            self.addCleanup(change.stop)

    def cli(self, *args):
        return app.main(["--data-dir", str(self.root), *args])

    def statuses(self):
        with contextlib.closing(sqlite3.connect(self.database)) as con:
            return dict(con.execute("SELECT video_id,status FROM videos"))

    def test_selected_channel_to_browser_archive(self):
        archive = self.root / "channel.zip"
        self.assertEqual(self.cli(*self.command), 0)
        self.assertEqual(self.cli(*self.command,"--limit","1","--export-zip",str(archive)), 0)
        with zipfile.ZipFile(archive) as z:
            self.assertEqual(set(z.namelist()), {"channel.json","transcripts/UC012345678.txt"})
            data = json.loads(z.read("channel.json"))
            self.assertEqual(data["items"][0]["segments"][0]["start"],3662.7)
            self.assertNotIn(str(self.root), str(data))
            self.assertEqual(z.getinfo("channel.json").compress_type, zipfile.ZIP_STORED)

    def test_older_transcripts(self):
        lines = app.old_timestamps("[00:03] One\n[01:01:03] Two", 3700)
        self.assertEqual(lines[0]["end"], 3663)
        self.assertEqual(lines[-1]["end"], 3700)

    def test_filter_channel_urls(self):
        expected = "https://www.youtube.com/@example/videos"
        self.assertEqual(app.channel_videos_url(self.command[1]), expected)
        self.assertEqual(app.channel_videos_url("https://youtube.com/@example?foo=1"), expected)
        for invalid in ("https://example.com/@channel", "file:///foo", "https://youtube.com/watch?v=x"):
            with self.assertRaises(ValueError):
                app.channel_videos_url(invalid)

    def test_batches_resume_and_rebuild_missing_outputs(self):
        self.assertEqual(self.cli(*self.command, "--batch-size", "1"), 0)
        self.assertEqual(self.statuses(), {"UC012345678": "completed", "abc12345678": "completed"})
        self.assertEqual(len(FakeYouTube.downloads), 2)
        self.assertFalse(list(self.root.rglob("*.webm")))
        files = list(self.root.rglob("*.txt"))
        self.assertEqual(len(files), 2)
        self.assertIn("[01:01:02] Synthetic speech.", files[0].read_text(encoding="utf-8"))
        self.assertEqual(self.cli(*self.command), 0)
        self.assertEqual(len(FakeYouTube.downloads), 2)
        files[0].unlink()
        self.assertEqual(self.cli(*self.command), 0)
        self.assertTrue(files[0].exists())
        self.assertEqual(len(FakeYouTube.downloads), 3)

    def test_restart_scoped_to_current_selection(self):
        self.assertEqual(self.cli(*self.command, "--download-only"), 0)
        self.assertEqual(set(self.statuses().values()), {"downloaded"})
        with contextlib.closing(sqlite3.connect(self.database)) as con:
            con.execute("UPDATE videos SET status='transcribing' WHERE video_id='UC012345678'")
            con.commit()
        self.assertEqual(self.cli(*self.command, "--limit", "1", "--keep-audio"), 0)
        self.assertEqual(self.statuses(), {"UC012345678": "completed", "abc12345678": "downloaded"})
        self.assertEqual(len(FakeYouTube.downloads), 2)
        self.assertEqual(len(list(self.root.rglob("*.webm"))), 2)

    def test_error_retries_without_duplicate_download(self):
        with self.assertLogs(app.logger, level="ERROR"):
            with patch.object(FakeWhisper, "transcribe", side_effect=RuntimeError("interrupted")):
                self.assertEqual(self.cli(*self.command, "--limit", "1"), 1)
        self.assertEqual(self.statuses(), {"UC012345678": "error"})
        self.assertEqual(self.cli(*self.command, "--limit", "1"), 0)
        self.assertEqual(len(FakeYouTube.downloads), 1)
        self.assertEqual(self.statuses(), {"UC012345678": "completed"})

    def test_audio_keeps_input_and_requests_local_weights(self):
        audio = self.root / "recording.wav"
        audio.write_bytes(b"local fixture")
        real_constructor = FakeWhisper.__init__
        options = {}

        def record(instance, *args, **kwargs):
            options.update(kwargs)
            real_constructor(instance, *args, **kwargs)

        with patch.object(FakeWhisper, "__init__", record):
            self.assertEqual(self.cli("--audio", str(audio), "--offline"), 0)
        self.assertEqual(audio.read_bytes(), b"local fixture")
        self.assertTrue(options["local_files_only"])
        self.assertEqual(options["device"], "cpu")
        self.assertFalse(FakeYouTube.downloads)

    def test_invalid_modes(self):
        for args in (["--offline"], ["--batch-size", "0"], ["--workers", "-1"]):
            with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
                self.cli(*self.command, *args)
        self.assertFalse(FakeYouTube.downloads)

if __name__ == "__main__":
    unittest.main()
