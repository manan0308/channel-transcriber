# Channel Transcriber

[Browser app](#start-the-browser-app) · [Python CLI](#run-locally) · [More projects](https://www.mananagarwal.in/ai-tinkering/)

Turn a batch of recordings into searchable transcripts. Search across files, jump to the matching audio and export text or subtitles. Run the browser app or Python command-line tool on your own computer.

| What you have | Where to start |
| --- | --- |
| Audio, video or a folder of recordings | [Start the browser app](#start-the-browser-app) and choose **Files & folders** |
| An SRT, WebVTT or a ZIP made by this tool | [Start the browser app](#start-the-browser-app) and choose **Import transcripts** in the Batch panel |
| A YouTube channel you have permission to process | [YouTube channel workflow](#process-an-authorized-youtube-channel) |
| A long recording or a job you need to resume | [Python command-line tool](#run-locally) |

## Start the browser app

Use Git, Node.js 20 or newer, npm, `tar` and Python 3.11 or 3.12. The browser version runs independently of the Python transcription packages.

```sh
git clone https://github.com/manan0308/channel-transcriber.git
cd channel-transcriber
npm ci --ignore-scripts
npm run build
python3 -m http.server 8074 --bind 127.0.0.1 --directory web-dist
```

Open [the local transcriber](http://127.0.0.1:8074/). Keep this server running as you work. Stop it with Ctrl+C and repeat the last command from the repository root to start it again.

The first build downloads a pinned Transformers.js browser distribution from the npm registry. It verifies the SHA-512 digest before extracting the browser assets and licence. The archive is cached in `.runtime-cache/`.

## Transcribe files in your browser

1. **Choose files** or **Add folder**. On phones without folder support, select multiple files in the file picker.
2. Choose the spoken language or leave **Auto-detect** on. Pick **Tiny** for speed or **Base** for a larger model. Start the batch and keep this tab open.
3. Open a completed transcript. Search across files, tap a timestamp to listen, or copy and save a single result. **Download all** creates a ZIP containing text, SRT subtitles and a searchable index.

Use **Import transcripts** to reopen the ZIP. It contains no recordings. Stop a batch to keep completed files available, then resume pending items in the same tab. Save a copy before clearing the batch or closing the tab.

## What stays private

Your browser decodes one recording at a time and runs Whisper locally. The web app keeps audio, filenames, captions and search terms on your device. It stores the queue in memory. Copying and downloading transcripts puts them on your clipboard or device. Opening a YouTube timestamp navigates to YouTube.

On first use the app loads the speech engine from your local server and downloads model weights from Hugging Face. Allow about 65 MB in total for Tiny or 105 MB for Base. After a successful online run, look for **Ready offline** before disconnecting. That browser can then reopen the app and transcribe using the saved model. Storage limits, private browsing or clearing site data may remove the cache.

Auto-detection uses the first voiced section of each file. Choose a language manually if the introduction is unrepresentative. Review names, numbers and timing, especially in mixed speech. If a browser cannot decode a file, try PCM WAV or MP3. For long recordings or limited device memory, use the Python tool.

## Process an authorized YouTube channel

1. In **YouTube channel**, paste a channel URL or handle. Start with **Latest upload** and select your terminal. **Build channel command** generates commands locally.
2. On your computer, install Git, Python 3.11 or 3.12 and Deno. Run the setup commands once, then the generated command from the repository directory. The Python tool reads the channel’s Videos tab and saves `channel.zip`.
3. Open the ZIP with **Import transcripts**. Search the results and select a timestamp to open the original video on YouTube. Increase the upload count once the first run looks right.

Only download and transcribe material you have permission to process. YouTube may restrict downloads. Keep yt-dlp and Deno current. The channel job needs internet access. Local Whisper inference is the default. The [optional Modal route](#optional-modal-gpu-batch) sends audio off-device and may incur charges.

## Run locally

Use Python 3.11 or 3.12. These commands assume a macOS or Linux shell. If you have already cloned the repository, open a terminal in that directory and start at the virtual environment step.

```sh
git clone https://github.com/manan0308/channel-transcriber.git
cd channel-transcriber
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -r requirements.txt
python src/channel_transcriber.py --help
```

On Windows, activate the environment with `.venv\Scripts\Activate.ps1` in PowerShell. The first transcription downloads model weights. Later runs can use `--offline` with a cached model. Local audio stays on the machine. Output goes under `data/transcripts/Local/`. The command preserves the input audio.

Replace `RECORDING` with a local media path or `CHANNEL_URL` with your authorized channel’s HTTPS address. Use the command for your input. In a macOS or Linux shell you can set these variables before running the command.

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

## Tests and self-hosting

From the repository root, run the browser build above and activate the Python virtual environment from [Run locally](#run-locally) before running the tests.

```sh
npm test
python -m unittest discover -s tests -v
```

Python tests use isolated progress databases and mocked network services. Installing `requirements.txt` also enables the real audio decoder test. Browser unit tests cover command validation, input segmentation, subtitle conversion and archive validation.

To exercise real browser transcription, build the app first. Install Python Playwright with `python -m pip install playwright`, run `python -m playwright install chromium`, then run `python tests/browser_check.py "$RECORDING"` with a short recording you may process. The check opens a temporary localhost server, loads public model weights, verifies mobile and desktop widths, transcribes the recording, and reopens the downloaded ZIP.

Deploy only `web-dist/` under a URL ending in a slash. Serve JavaScript modules as JavaScript and WebAssembly as `application/wasm`. Use HTTPS or localhost and let the browser revalidate `sw.js` for app updates. With a strict Content Security Policy, allow the following directives.

```text
default-src 'self'
script-src 'self' 'wasm-unsafe-eval'
worker-src 'self' blob:
media-src 'self' blob:
connect-src 'self' https://huggingface.co https://*.huggingface.co https://*.hf.co
```

The build bundles [Transformers.js](https://github.com/huggingface/transformers.js), [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) and [fflate](https://github.com/101arrowz/fflate). Model revisions for [Whisper tiny](https://huggingface.co/Xenova/whisper-tiny) and [Whisper base](https://huggingface.co/Xenova/whisper-base) are pinned in `web/shared.js`.

## License

[MIT](LICENSE)
