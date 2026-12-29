# Channel Transcriber

Turn a YouTube channel or a local recording into plain text with timestamps. The channel workflow downloads a few files at a time, reuses one Whisper model and saves progress in SQLite. Run it on a CPU, a CUDA machine or an optional Modal GPU.

## Hear the example

Open [preview/index.html](preview/index.html) in a browser after cloning. Select any line to play it from its timestamp. The [nine-second recording](preview/sample.wav) uses an original script voiced by eSpeak NG. The [saved transcript](preview/transcript.txt) came from a CPU run of faster-whisper 1.2.1 with its base model.

```text
[00:00] The first video was about the moon.
[00:03] The second was about the stars.
[00:06] Now I can search both videos in a few seconds.
```

## Run locally

Use Python 3.11 or 3.12. These commands assume a macOS or Linux shell.

```sh
git clone https://github.com/manan0308/channel-transcriber.git
cd channel-transcriber
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -r requirements.txt
python src/channel_transcriber.py --audio preview/sample.wav --language en
```

On Windows, activate the environment with `.venv\Scripts\Activate.ps1` in PowerShell. The first transcription downloads model weights. Later runs can use `--offline` with a cached model. Local audio stays on the machine. Output goes under `data/transcripts/Local/`. The command preserves the input audio.

For an offline check with only Python installed, run these commands from the project root.

```sh
python3 src/channel_transcriber.py --demo
python3 -m unittest discover -s tests -v
```

The demo uses simulated speech segments to check transcript writing and resume behavior. The tests simulate YouTube and Whisper, so no account, network, GPU or weights are necessary.

## Process a channel

Use recordings you have permission to download and process. Supply an actual channel URL and start with one upload.

```sh
python src/channel_transcriber.py --channel 'https://www.youtube.com/@YourChannel' --limit 1
```

The program reads the channel's **Videos** tab. Omit `--limit 1` to process all accessible uploads from that tab. YouTube may restrict downloads, particularly from server IP addresses. Keep yt-dlp current and install Deno if yt-dlp requests a JavaScript runtime. You can always use `--audio` with a local recording.

| Option | Effect |
| --- | --- |
| `--language hi` | Set the spoken language. The default is automatic detection. |
| `--model small` | Change the model from `base`. A path to local weights works too. |
| `--device cuda` | Use an NVIDIA GPU with compatible CTranslate2, CUDA and cuDNN libraries. The default is CPU int8. |
| `--batch-size 2 --workers 1` | Limit simultaneous downloads to one and process batches of two. |
| `--keep-audio` | Keep temporary downloads after successful local transcription. |
| `--download-only` | Download the selected channel audio without running a model. |
| `--data-dir PATH` | Use a separate directory for the database, temporary audio and transcripts. |

Rerun the same channel command after an interruption. It checks the selected video IDs, reuses available downloads and skips transcripts that already exist. If a download or transcription fails, the command exits with a nonzero status. Repeat it to retry failed jobs. To compare models, choose a different `--data-dir` for each run.

Keep the data directory private. Its SQLite database records titles, paths, source URLs and errors. Timestamp boundaries are approximate. Review important passages against the original audio.

## Optional Modal GPU batch

**Modal uploads selected audio and may charge for GPU usage.** Use this only with files approved for processing off-device. The default local commands above never invoke Modal.

Install `requirements-modal.txt` and sign in with the Modal CLI. Download a small batch using `--download-only`. Substitute the channel folder printed by the downloader for `CHANNEL` below.

```sh
python -m pip install -r requirements-modal.txt
python src/channel_transcriber.py --channel 'https://www.youtube.com/@YourChannel' --limit 1 --download-only
modal run scripts/modal_hybrid.py --audio-dir 'data/temp_audio/CHANNEL' --max-files 1
```

Review the filenames. Repeat the last command with `--confirm-upload` to send the selected audio bytes to GPU workers. The runner processes registered downloads from the specified folder, saves timestamped text under `data/transcripts/CHANNEL/` and retains the audio. Start with one file. A batch accepts up to 20 files and uses up to four workers. The cloud path needs an active Modal account and GPU quota. The offline tests cover local processing only.

## Serve the preview

Copy only the six files in `preview/` to a static directory on your web server. Keep the folder structure intact and use a URL ending in a slash. For a local check run `python3 -m http.server 8080 --bind 127.0.0.1 --directory preview` and visit [localhost](http://127.0.0.1:8080/). No inference service or upload endpoint is required.

## License

[MIT](LICENSE)
