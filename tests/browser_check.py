"""Exercise installed Whisper on an authorized, local speech recording via Chromium."""

import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from zipfile import ZipFile

from playwright.sync_api import sync_playwright


class StaticApp(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header(
            "Content-Security-Policy",
            "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; "
            "worker-src 'self' blob:; media-src 'self' blob:; "
            "connect-src 'self' https://huggingface.co https://*.huggingface.co https://*.hf.co",
        )
        super().end_headers()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("recording", type=Path)
    parser.add_argument("--model", default="tiny", choices=["tiny", "base"])
    parser.add_argument("--expect", help="word to search for after inference")
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1] / "web-dist"
    if not (root / "index.html").exists():
        parser.error("Build the app first with npm run build")
    if not args.recording.is_file() or args.recording.resolve().is_relative_to(root):
        parser.error("Pass a local speech recording outside web-dist")
    handler = partial(StaticApp, directory=root)
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server, sync_playwright() as p:
        Thread(target=server.serve_forever, daemon=True).start()
        browser = p.chromium.launch()
        page = browser.new_page()
        errors = []
        page.on("pageerror", lambda exc: errors.append(str(exc)))
        page.goto(f"http://127.0.0.1:{server.server_port}/")
        page.locator("#language option").first.wait_for(state="attached")
        for width in (320, 390, 768, 1200):
            page.set_viewport_size({"width": width, "height": 900})
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.locator("#model").select_option(args.model)
        page.locator("#files").set_input_files(args.recording)
        page.locator("#start").click()
        page.locator("#lines .cue").first.wait_for(timeout=180000)
        text = page.locator("#lines").inner_text()
        if args.expect:
            page.locator("#search").fill(args.expect)
            page.locator(".match").first.click(timeout=5000)
        with page.expect_download() as download:
            page.locator("#export").click()
        archive = download.value.path()
        with ZipFile(archive) as result:
            assert "channel.json" in result.namelist()
        page.locator("#model-size").filter(has_text="Ready offline").wait_for(timeout=15000)
        page.context.set_offline(True)
        page.reload()
        page.locator("#language option").first.wait_for(state="attached")
        with archive.open("rb") as data:
            page.locator("#archives").set_input_files(
                {"name": "batch.zip", "mimeType": "application/zip", "buffer": data.read()}
            )
        page.locator("#lines .cue").first.wait_for(timeout=10000)
        assert page.locator("#lines").inner_text() == text
        assert not errors, errors
        print("Transcription, download, offline reload and reimport passed.")
        browser.close()
        server.shutdown()


if __name__ == "__main__":
    main()
