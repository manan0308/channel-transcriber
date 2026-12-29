#!/usr/bin/env python3
"""Batch YouTube transcription and local inference with a portable transcript archive."""

import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass
from datetime import datetime
import hashlib
import json
import logging
from pathlib import Path
import re
import sqlite3
import threading
import time
import zipfile
from typing import List, Optional
from urllib.parse import urlparse


logger = logging.getLogger(__name__)


def safe_part(value):
    """Keep both the path and its UTF-8 length within one filename component."""
    text = "".join(c for c in value if c.isalnum() or c in " -_").strip()
    return text.encode("utf-8")[:160].decode("utf-8", errors="ignore").strip() or "untitled"


def channel_videos_url(value):
    url = urlparse(value)
    if url.scheme != "https" or url.netloc.lower() not in {"youtube.com", "www.youtube.com", "m.youtube.com"}:
        raise ValueError("Supply a YouTube HTTPS channel URL")
    path = url.path.rstrip("/").removesuffix("/videos")
    if not re.fullmatch(r"/(?:@[^/]+|(?:channel|c|user)/[^/]+)", path):
        raise ValueError("Use a YouTube channel handle or channel URL")
    return f"https://www.youtube.com{path}/videos"


def youtube_client(options):
    # Only the YouTube workflow needs the downloader.
    from yt_dlp import YoutubeDL
    return YoutubeDL(options)


@dataclass
class VideoInfo:
    """Data class for video information"""
    video_id: str
    url: str
    title: str
    duration: int
    channel: str


class ProgressTracker:
    """SQLite-based progress tracker for resumability"""

    def __init__(self, db_path: str = "transcription_progress.db"):
        self.db_path = db_path

        # Create parent directory if it doesn't exist
        db_dir = Path(db_path).parent
        if db_dir and str(db_dir) != '.':
            db_dir.mkdir(parents=True, exist_ok=True)

        self.conn = sqlite3.connect(db_path, check_same_thread=False)
        self._lock = threading.Lock()  # Add thread lock for database operations
        self._create_tables()

    def _create_tables(self):
        """Create database tables if they don't exist"""
        cursor = self.conn.cursor()
        cursor.execute('''
            CREATE TABLE IF NOT EXISTS videos (
                video_id TEXT PRIMARY KEY,
                url TEXT NOT NULL,
                title TEXT,
                duration INTEGER,
                channel TEXT,
                status TEXT DEFAULT 'pending',
                audio_path TEXT,
                transcript_path TEXT,
                error_message TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        ''')
        if "segments_json" not in {row[1] for row in cursor.execute("PRAGMA table_info(videos)")}:
            cursor.execute("ALTER TABLE videos ADD COLUMN segments_json TEXT")
        self.conn.commit()

    def add_video(self, video: VideoInfo):
        """Add a video to the database"""
        if not re.fullmatch(r"[a-zA-Z0-9_-]+", video.video_id):
            raise ValueError("Invalid media ID")
        with self._lock:
            cursor = self.conn.cursor()
            cursor.execute('''
                INSERT OR IGNORE INTO videos (video_id, url, title, duration, channel, status)
                VALUES (?, ?, ?, ?, ?, 'pending')
            ''', (video.video_id, video.url, video.title, video.duration, video.channel))
            self.conn.commit()

    def update_status(self, video_id: str, status: str, **kwargs):
        """Update video status and optional fields"""
        if kwargs.keys() - {"audio_path", "transcript_path", "error_message", "segments_json"}:
            raise ValueError("Unknown progress field")
        with self._lock:
            cursor = self.conn.cursor()

            # Build dynamic update query
            fields = ['status = ?', 'updated_at = CURRENT_TIMESTAMP']
            values = [status]

            for key, value in kwargs.items():
                fields.append(f'{key} = ?')
                values.append(value)

            values.append(video_id)
            query = f"UPDATE videos SET {', '.join(fields)} WHERE video_id = ?"

            cursor.execute(query, values)
            self.conn.commit()

    def queue(self, videos):
        """Scope work to this exact selection, including jobs interrupted mid-batch."""
        jobs = []
        for video in videos:
            self.add_video(video)
            status, audio, transcript = self.conn.execute(
                "SELECT status, audio_path, transcript_path FROM videos WHERE video_id = ?",
                (video.video_id,),
            ).fetchone()
            if status == "completed" and transcript and Path(transcript).is_file():
                continue
            jobs.append(dict(vars(video), audio_path=audio))
        return jobs

    def close(self):
        """Close database connection"""
        self.conn.close()


class ChannelScraper:
    """Scrapes all video URLs and metadata from a YouTube channel"""

    def __init__(self, channel_url: str):
        self.channel_url = channel_url

    def scrape(self, limit=None) -> List[VideoInfo]:
        """
        Scrape all videos from the channel
        Returns list of VideoInfo objects
        """
        channel_url = channel_videos_url(self.channel_url)

        logger.info(f"Scraping channel: {channel_url}")

        ydl_opts = {
            'quiet': True,
            'no_warnings': True,
            'extract_flat': True,  # Don't download, just get metadata
            'force_generic_extractor': False,
            'playlistend': limit,
            'ignoreerrors': True,  # Continue on errors
        }

        videos = []

        try:
            with youtube_client(ydl_opts) as ydl:
                logger.info("Fetching channel information...")
                result = ydl.extract_info(channel_url, download=False)

                if not result or not result.get('entries'):
                    logger.error("No videos found in channel")
                    return videos

                channel_name = result.get('channel') or result.get('uploader') or 'Unknown'
                logger.info(f"Channel: {channel_name}")
                logger.info(f"Found {len(result['entries'])} videos")

                seen = set()
                for entry in result['entries']:
                    if entry is None:
                        continue

                    video_id = entry.get('id')
                    if not video_id:
                        continue

                    if not re.fullmatch(r"[a-zA-Z0-9_-]{11}", video_id) or video_id in seen:
                        continue
                    seen.add(video_id)

                    video = VideoInfo(
                        video_id=video_id,
                        url=f"https://www.youtube.com/watch?v={video_id}",
                        title=entry.get('title') or video_id,
                        duration=entry.get('duration') or 0,
                        channel=channel_name
                    )
                    videos.append(video)

                logger.info(f"Successfully scraped {len(videos)} videos")

        except Exception as e:
            logger.error(f"Error scraping channel: {e}")
            raise

        return videos


class AudioDownloader:
    """Handles parallel audio downloads from YouTube"""

    def __init__(self, output_dir: str = "temp_audio", channel_name: str = None, max_workers: int = 2):
        self.base_dir = Path(output_dir)

        self.output_dir = self.base_dir / safe_part(channel_name) if channel_name else self.base_dir

        self.output_dir.mkdir(parents=True, exist_ok=True)
        self.max_workers = max_workers

        logger.info(f"Audio download directory: {self.output_dir}")

    def download_single(self, video: dict, tracker: ProgressTracker) -> Optional[str]:
        """
        Download audio for a single video
        Returns path to downloaded audio file or None on error
        """
        video_id = video['video_id']
        url = video['url']

        try:
            if video.get("audio_path"):
                saved = Path(video["audio_path"])
                if (saved.parent == self.output_dir and saved.stem == video_id and
                        saved.is_file() and not saved.is_symlink()):
                    tracker.update_status(video_id, "downloaded", error_message=None)
                    return str(saved)
            tracker.update_status(video_id, "downloading", error_message=None)
            logger.info(f"Downloading: {video['title'][:50]}...")

            output_template = str(self.output_dir / f"{video_id}.%(ext)s")

            ydl_opts = {
                'format': 'bestaudio/best',
                'outtmpl': output_template,
                'quiet': True,
                'no_warnings': True,
            }

            with youtube_client(ydl_opts) as ydl:
                info = ydl.extract_info(url, download=True)
                ext = info.get('ext', 'webm')
                if not re.fullmatch("[a-zA-Z0-9]{1,8}", ext):
                    raise ValueError("Unexpected downloaded file extension")
                audio_path = str(self.output_dir / f"{video_id}.{ext}")

                if Path(audio_path).is_file() and not Path(audio_path).is_symlink():
                    tracker.update_status(video_id, 'downloaded', audio_path=audio_path)
                    logger.info(f"Downloaded: {video_id}")
                    return audio_path
                else:
                    logger.error(f"Audio file not found after download: {video_id}")
                    tracker.update_status(video_id, 'error', error_message="Audio file not found after download")
                    return None

        except Exception as e:
            logger.error(f"Error downloading {video_id}: {e}")
            tracker.update_status(video_id, 'error', error_message=str(e))
            return None

    def download_batch(self, videos: List[dict], tracker: ProgressTracker) -> List[str]:
        """
        Download multiple videos in parallel
        Returns list of successfully downloaded audio paths
        """
        logger.info(f"Starting parallel download of {len(videos)} videos with {self.max_workers} workers")

        audio_paths = []

        with ThreadPoolExecutor(max_workers=self.max_workers) as executor:
            futures = {
                executor.submit(self.download_single, video, tracker): video
                for video in videos
            }

            for future in as_completed(futures):
                audio_path = future.result()
                if audio_path:
                    audio_paths.append(audio_path)

        logger.info(f"Downloaded {len(audio_paths)}/{len(videos)} videos successfully")
        return audio_paths


class Transcriber:
    """Reuse one faster-whisper model across a batch, on CPU or CUDA."""

    def __init__(self, output_dir, model_size="base", device="cpu", language=None,
                 offline=False, model=None):
        self.output_dir = Path(output_dir)
        self.output_dir.mkdir(parents=True, exist_ok=True)
        self.device = device
        self.language = language
        self.model_size = model_size
        if model is None:
            from faster_whisper import WhisperModel
            model = WhisperModel(
                model_size, device=device, compute_type="float16" if device == "cuda" else "int8",
                local_files_only=offline,
            )
        self.model = model

    def transcribe_single(self, video_id: str, audio_path: str, tracker: ProgressTracker) -> Optional[str]:
        """
        Transcribe a single audio file
        Returns path to transcript file or None on error
        """
        try:
            tracker.update_status(video_id, 'transcribing')
            logger.info(f"Transcribing: {video_id}")

            # Get video info for title
            cursor = tracker.conn.cursor()
            cursor.execute('SELECT title FROM videos WHERE video_id = ?', (video_id,))
            result = cursor.fetchone()
            title = result[0] if result else video_id

            start_time = time.time()

            segments, info = self.model.transcribe(
                audio_path,
                language=self.language,
                task="transcribe",
                vad_filter=True,  # Voice Activity Detection - skip silence
                temperature=0.0,
            )

            # Convert generator to list and build result dict
            segments_list = list(segments)
            result = {
                'text': ' '.join(seg.text.strip() for seg in segments_list),
                'segments': segments_list,
                'language': info.language,
                'duration': info.duration
            }

            elapsed = time.time() - start_time

            # Format transcript
            transcript = self._format_transcript(result, title, video_id)

            # Save transcript
            transcript_path = self.output_dir / f"{safe_part(title)}_{video_id}.txt"
            temporary = transcript_path.with_suffix(".txt.tmp")
            temporary.write_text(transcript, encoding="utf-8")
            temporary.replace(transcript_path)
            logger.info("Transcribed %s in %.1fs → %s", video_id, elapsed, transcript_path)
            timing = [
                {"start": float(seg.start), "end": float(seg.end), "text": seg.text.strip()}
                for seg in segments_list if seg.text.strip()
            ]
            tracker.update_status(video_id, "completed", transcript_path=str(transcript_path),
                                  error_message=None, segments_json=json.dumps(timing, ensure_ascii=False))

            return str(transcript_path)

        except Exception as e:
            logger.error(f"Error transcribing {video_id}: {e}")
            tracker.update_status(video_id, 'error', error_message=str(e))
            return None

    def _format_transcript(self, result: dict, title: str, video_id: str) -> str:
        """Format transcription result into readable text"""
        lines = []

        # Header
        lines.append("=" * 80)
        lines.append(f"TRANSCRIPT: {title}")
        lines.append(f"Video ID: {video_id}")
        lines.append("=" * 80)
        lines.append(f"Transcription Date: {datetime.now().strftime('%Y-%m-%d %H:%M:%S')}")
        lines.append(f"Model: {self.model_size} ({self.device})")
        lines.append(f"Language: {result.get('language', 'unknown')}")
        lines.append("=" * 80)
        lines.append("")

        # Full transcript
        lines.append("FULL TRANSCRIPT")
        lines.append("-" * 80)
        lines.append(result['text'].strip())
        lines.append("")

        # Timestamped transcript
        lines.append("DETAILED TRANSCRIPT WITH TIMESTAMPS")
        lines.append("-" * 80)
        lines.append("")

        for segment in result['segments']:
            # Handle both dict (old) and Segment object (faster-whisper) formats
            if hasattr(segment, 'start'):
                timestamp = self._format_timestamp(segment.start)
                text = segment.text.strip()
            else:
                timestamp = self._format_timestamp(segment['start'])
                text = segment['text'].strip()
            lines.append(f"[{timestamp}] {text}")

        lines.append("")
        lines.append("=" * 80)
        lines.append("END OF TRANSCRIPT")
        lines.append("=" * 80)

        return "\n".join(lines)

    @staticmethod
    def _format_timestamp(seconds: float) -> str:
        """Convert seconds to HH:MM:SS format"""
        hours = int(seconds // 3600)
        minutes = int((seconds % 3600) // 60)
        secs = int(seconds % 60)

        if hours > 0:
            return f"{hours:02d}:{minutes:02d}:{secs:02d}"
        else:
            return f"{minutes:02d}:{secs:02d}"


def run_channel(args, tracker, videos, model=None):
    if not videos:
        raise ValueError("No accessible uploads found")
    jobs = tracker.queue(videos)
    if not jobs:
        logger.info("The selected videos already have transcripts.")
        return 0

    channel_name = safe_part(videos[0].channel)
    downloader = AudioDownloader(args.data_dir / "temp_audio", channel_name, args.workers)
    transcriber = None
    if not args.download_only:
        transcriber = Transcriber(args.data_dir / "transcripts" / channel_name,
                                  args.model, args.device, args.language, model=model)

    failures = 0
    for start in range(0, len(jobs), args.batch_size):
        batch = jobs[start:start + args.batch_size]
        downloaded = downloader.download_batch(batch, tracker)
        failures += len(batch) - len(downloaded)
        if args.download_only:
            continue
        for path in map(Path, downloaded):
            result = transcriber.transcribe_single(path.stem, str(path), tracker)
            if not result:
                failures += 1
            elif not args.keep_audio:
                # Only cached downloads managed by this run are eligible for deletion.
                try:
                    path.unlink(missing_ok=True)
                except OSError as exc:
                    logger.warning("Could not remove cached audio: %s", exc)
    logger.info("Selected %d · already complete %d · failed %d",
                len(videos), len(videos) - len(jobs), failures)
    return int(failures > 0)


def run_local(args, tracker, model=None):
    path = args.audio.resolve(strict=True)
    if not path.is_file():
        raise ValueError("Expected an audio file")
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    video_id = f"local-{digest.hexdigest()[:16]}"
    tracker.add_video(VideoInfo(video_id, path.as_uri(), path.stem, 0, "Local"))
    transcriber = Transcriber(args.data_dir / "transcripts" / "Local", args.model,
                              args.device, args.language, args.offline, model=model)
    # A local file is never a disposable download. Keep the original intact.
    return transcriber.transcribe_single(video_id, str(path), tracker)


def old_timestamps(text, duration):
    """Read a text-only record from an earlier CLI run or the optional GPU runner."""
    text = text.partition("DETAILED TRANSCRIPT WITH TIMESTAMPS")[2] or text
    segments = []
    for stamp, line in re.findall(r"^\[(\d+(?::\d+){1,2})\]\s+(.+)$", text, re.MULTILINE):
        seconds = 0
        for number in stamp.split(":"):
            seconds = seconds * 60 + int(number)
        if segments:
            segments[-1]["end"] = seconds
        segments.append({"start": seconds, "end": max(seconds+1, duration or seconds+5), "text": line})
    return segments


def export_zip(tracker, videos, target):
    """Only export completed jobs from this exact channel selection, never paths or media."""
    records = []
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = target.with_suffix(".zip.tmp")
    try:
        with zipfile.ZipFile(temporary, "w") as archive:
            for video in videos:
                row = tracker.conn.execute(
                    "SELECT transcript_path, segments_json FROM videos WHERE video_id = ? AND status='completed'",
                    (video.video_id,),
                ).fetchone()
                if not row or not row[0] or not Path(row[0]).is_file():
                    continue
                text = Path(row[0]).read_text(encoding="utf-8")
                segments = json.loads(row[1]) if row[1] else old_timestamps(text, video.duration)
                if not segments:
                    continue
                records.append({"video": video.video_id, "title": video.title, "segments": segments})
                archive.writestr(f"transcripts/{video.video_id}.txt", text, compress_type=zipfile.ZIP_DEFLATED)
            if not records:
                raise ValueError("No completed transcripts with speech to export.")
            data = json.dumps({"version": 1, "items": records}, ensure_ascii=False, separators=(",", ":"))
            archive.writestr("channel.json", data, compress_type=zipfile.ZIP_STORED)
        temporary.replace(target)
    finally:
        temporary.unlink(missing_ok=True)
    logger.info("Exported %d of %d selected transcripts to %s", len(records), len(videos), target)


def positive(value):
    number = int(value)
    if number < 1:
        raise argparse.ArgumentTypeError("Use a positive integer")
    return number


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    parser.add_argument("--export-zip", type=Path, help="write selected completed channel transcripts to a .zip file")
    source.add_argument("--audio", type=Path, help="transcribe one local media file and keep it")
    source.add_argument("--channel", help="YouTube channel URL with permission to download and transcribe")
    parser.add_argument("--data-dir", type=Path, default=Path("data"))
    parser.add_argument("--limit", type=positive, help="inspect the first N channel uploads only")
    parser.add_argument("--workers", type=positive, default=2, help="parallel downloads (default 2)")
    parser.add_argument("--batch-size", type=positive, default=4, help="download up to N files before inference")
    parser.add_argument("--model", default="base", help="faster-whisper model name or local model directory")
    parser.add_argument("--device", choices=["cpu", "cuda"], default="cpu")
    parser.add_argument("--language", help="language code such as en or hi (default auto-detect)")
    parser.add_argument("--offline", action="store_true", help="local audio only, use an already cached model")
    parser.add_argument("--keep-audio", action="store_true", help="retain channel downloads after transcription")
    parser.add_argument("--download-only", action="store_true", help="download channel audio without running Whisper")
    args = parser.parse_args(argv)
    if args.offline and args.channel:
        parser.error("Use --offline with --audio")
    if args.export_zip and (not args.channel or args.download_only or args.export_zip.suffix.lower() != ".zip"):
        parser.error("--export-zip requires --channel, a .zip output path and transcription enabled")
    if (args.download_only or args.limit or args.keep_audio) and not args.channel:
        parser.error("--download-only, --limit and --keep-audio require --channel")
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    try:
        args.data_dir = args.data_dir.resolve()
        tracker = ProgressTracker(args.data_dir / "transcription_progress.db")
        try:
            if args.audio:
                return 0 if run_local(args, tracker) else 1
            videos = ChannelScraper(args.channel).scrape(args.limit)
            status = run_channel(args, tracker, videos)
            if args.export_zip:
                export_zip(tracker, videos, args.export_zip)
            return status
        finally:
            tracker.close()
    except KeyboardInterrupt:
        logger.warning("Interrupted. Repeat the channel command to resume.")
        return 130
    except Exception as exc:
        logger.error("%s", exc)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
