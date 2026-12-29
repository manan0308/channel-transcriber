# Channel Transcriber

Turn a YouTube channel or a local recording into plain text with timestamps. The channel workflow downloads a few files at a time, reuses one Whisper model and saves progress in SQLite. Run it on a CPU, a CUDA machine or an optional Modal GPU.

## Transcribe in your browser

Open [Channel Transcriber](https://www.mananagarwal.in/ai-tinkering/channel-transcriber/) and choose **Files & folders**. Add recordings, select a spoken language or auto-detection, then start the batch. Choose a timestamp to replay audio. Search across your transcripts and download text, SRT subtitles or a ZIP containing everything.

The first transcription fetches a pinned multilingual Whisper model from Hugging Face. Tiny uses roughly 65 MB including the runtime. Base requires roughly 105 MB. The app decodes recordings locally and runs one model in a Web Worker. It sends no recordings or transcripts to the server. It keeps the queue in memory, so download a copy before closing the tab. Use **Import transcripts** to reopen an archive or work with existing SRT and WebVTT files.

Browser codec support varies. For unsupported formats, convert to WAV or use the Python command below. The browser decodes one entire recording into memory at a time. Use the CLI for long videos or memory-constrained devices. Review the result, especially mixed-language passages, names, numbers and timestamps.

## Process an authorized YouTube channel

1. Choose **YouTube channel** in the web app. Paste a channel URL or handle, then choose a batch size, model, language and terminal.
2. Copy the setup commands and run them locally with Git, Python and Deno installed. Run the generated channel command from the repository directory. The browser never sends the channel URL to an inference server.
3. Open the resulting **channel.zip** under **Import transcripts**. Select any timestamp to open the original upload on YouTube.

The command reads the channel’s Videos tab. Start with one upload and select all uploads after checking the result. Use only content you have permission to download and transcribe. YouTube can restrict downloads from some locations. Keep yt-dlp and Deno current.

## Run locally

Use Python 3.11 or 3.12. These commands assume a macOS or Linux shell.

```sh
git clone https://github.com/manan0308/channel-transcriber.git
cd channel-transcriber
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -r requirements.txt
python src/channel_transcriber.py --help
```

On Windows, activate the environment with `.venv\Scripts\Activate.ps1` in PowerShell. The first transcription downloads model weights. Later runs can use `--offline` with a cached model. Local audio stays on the machine. Output goes under `data/transcripts/Local/`. The command preserves the input audio.

For an individual recording, set `RECORDING` to a local path. For a channel, set `CHANNEL_URL` to the channel’s full HTTPS address.

```sh
python src/channel_transcriber.py --audio "$RECORDING"
python src/channel_transcriber.py --channel "$CHANNEL_URL" --limit 1 --export-zip channel.zip
```

Omit `--limit 1` for all uploads. The ZIP contains text and a machine-readable index of completed transcripts in the current selection. It excludes recordings, credential files and the SQLite database. Repeating the command replaces the named archive. Keep a separate copy if you want to preserve an earlier selection.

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
python src/channel_transcriber.py --channel "$CHANNEL_URL" --limit 1 --download-only
modal run scripts/modal_hybrid.py --audio-dir 'data/temp_audio/CHANNEL' --max-files 1
```

Review the filenames. Repeat the last command with `--confirm-upload` to send the selected audio bytes to GPU workers. The runner processes registered downloads from the specified folder, saves timestamped text under `data/transcripts/CHANNEL/` and retains the audio. Start with one file. A batch accepts up to 20 files and uses up to four workers. The cloud path needs an active Modal account and GPU quota. The offline tests cover local processing only.

## Build and test the browser app

Use Node.js 20 or later and Python 3.11 or 3.12 from the repo root.

```sh
npm ci --ignore-scripts
npm test
python -m unittest discover -s tests -v
npm run build
python -m http.server 8080 --bind 127.0.0.1 --directory web-dist
```

Open [localhost](http://127.0.0.1:8080/). Python tests use isolated progress databases and mocked network services. Installing `requirements.txt` also enables the real audio decoder test. Browser unit tests cover command validation, input segmentation, subtitle conversion and archive validation.

To exercise real browser transcription, build the app first. Install Python Playwright with `python -m pip install playwright`, run `python -m playwright install chromium`, then run `python tests/browser_check.py "$RECORDING"` with a short recording you may process. The check opens a temporary localhost server, loads public model weights, verifies mobile and desktop widths, transcribes the recording, and reopens the downloaded ZIP.

Deploy only `web-dist/` under a URL ending in a slash. Serve JavaScript modules as JavaScript and WebAssembly as `application/wasm`. The static app needs HTTPS or localhost. With a strict Content Security Policy, allow the following directives.

```text
default-src 'self'
script-src 'self' 'wasm-unsafe-eval'
worker-src 'self' blob:
media-src 'self' blob:
connect-src 'self' https://huggingface.co https://*.huggingface.co https://*.hf.co
```

The build bundles [Transformers.js](https://github.com/huggingface/transformers.js), [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) and [fflate](https://github.com/101arrowz/fflate). Model revisions for [Whisper tiny](https://huggingface.co/Xenova/whisper-tiny) and [Whisper base](https://huggingface.co/Xenova/whisper-base) are pinned in `web/engine.js`.

## License

[MIT](LICENSE)
