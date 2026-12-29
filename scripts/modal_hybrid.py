"""Optional Modal GPU runner for deliberately selected channel downloads."""

from pathlib import Path
import re
import sqlite3

import modal


app = modal.App("youtube-transcriber-hybrid")
image = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install("ffmpeg")
    .uv_pip_install("openai-whisper", "torch")
)


@app.cls(image=image, gpu="A10G", timeout=1800, retries=0, max_containers=4)
class WhisperTranscriber:
    """Keep one Whisper model ready per GPU worker."""

    @modal.enter()
    def load_model(self):
        import whisper
        self.model = whisper.load_model("base", device="cuda")

    @modal.method()
    def transcribe(self, audio_bytes: bytes):
        from tempfile import TemporaryDirectory
        with TemporaryDirectory() as temp_dir:
            # FFmpeg identifies the actual audio format from its contents.
            source = Path(temp_dir) / "input"
            source.write_bytes(audio_bytes)
            result = self.model.transcribe(str(source))
        lines = []
        for segment in result["segments"]:
            minutes, seconds = divmod(int(segment["start"]), 60)
            lines.append(f"[{minutes:02d}:{seconds:02d}] {segment['text'].strip()}")
        return "\n".join(lines) + "\n"


def selected_downloads(conn, folder, count):
    """Only include registered downloads from this specific channel directory."""
    if not 1 <= count <= 20:
        raise ValueError("Choose between 1 and 20 files per invocation")
    rows = conn.execute(
        "SELECT video_id, audio_path FROM videos WHERE status = 'downloaded' ORDER BY updated_at, video_id"
    )
    files = []
    for video_id, value in rows:
        if not value or not re.fullmatch(r"[a-zA-Z0-9_-]{11}", video_id):
            continue
        path = Path(value)
        if (path.parent == folder and path.stem == video_id and path.is_file()
                and not path.is_symlink()):
            files.append(path)
            if len(files) == count:
                break
    return files


@app.local_entrypoint()
def main(audio_dir: str, max_files: int = 1, confirm_upload: bool = False):
    """Transcribe one explicitly selected batch. Modal may bill for execution."""
    folder = Path(audio_dir).resolve(strict=True)
    if not folder.is_dir() or folder.parent.name != "temp_audio":
        raise ValueError("Use a channel folder inside your data/temp_audio directory")
    root = folder.parent.parent
    database = root / "transcription_progress.db"
    if not database.is_file():
        raise ValueError("No progress database. Run --download-only first.")
    conn = sqlite3.connect(database)
    try:
        files = selected_downloads(conn, folder, max_files)
        if not files:
            raise ValueError("No new registered downloads in this folder")
        print("Selected downloads:", *(file.name for file in files))
        if not confirm_upload:
            print("Review these files before adding --confirm-upload. GPU time incurs charges.")
            return

        output = root / "transcripts" / folder.name
        output.mkdir(parents=True, exist_ok=True)
        worker = WhisperTranscriber()
        work = [(path, worker.transcribe.spawn(path.read_bytes())) for path in files]
        failed = []
        for path, future in work:
            try:
                transcript = future.get()
                destination = output / f"{path.stem}.txt"
                temporary = destination.with_suffix(".txt.tmp")
                temporary.write_text(transcript, encoding="utf-8")
                temporary.replace(destination)
                conn.execute(
                    "UPDATE videos SET status = 'completed', transcript_path = ?, "
                    "updated_at = CURRENT_TIMESTAMP WHERE video_id = ? AND audio_path = ?",
                    (str(destination), path.stem, str(path)),
                )
                conn.commit()
                print("Saved", destination)
            except Exception as exc:
                failed.append(path.name)
                print(f"Failed {path.name}: {exc}")
        if failed:
            raise RuntimeError(f"{len(failed)} transcriptions failed. Rerun to retry.")
    finally:
        conn.close()
