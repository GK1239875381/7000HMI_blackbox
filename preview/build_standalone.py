"""Build the single HTML attachment from the editable preview and its assets."""

import base64
import json
import re
from pathlib import Path


APP_VERSION = "v0.4.0-beta.3"


def render():
    source = Path(__file__).resolve().parent
    page = source / "7000HmiBlackBox.html"
    html = page.with_suffix(".html.in").read_text(encoding="utf-8")
    html = html.replace("{{APP_VERSION}}", APP_VERSION)

    html = html.replace('<link rel="stylesheet" href="bbox.css">',
                        "<style>" + (source / "bbox.css").read_text(encoding="utf-8") + "</style>")
    models = source / "vendor" / "ppocr"

    def inline_script(path):
        script = (source / path).read_text(encoding="utf-8")
        script = re.sub(r"</script", lambda _: r"<\/script", script, flags=re.I)
        return "<script>\n" + script + "\n</script>"

    def bundle_module(match):
        path = match.group(1)
        module = inline_script(path)
        if path == "local-ocr.js":
            license_text = (source / "vendor/OCR-LICENSE.txt").read_text(encoding="utf-8")
            license_text += "\n" + (models / "ONNX-NOTICES.txt").read_text(encoding="utf-8")
            return ('<script type="text/plain" id="ocr-license">\n' + license_text
                    + "\n</script>\n" + inline_script("vendor/nameplate-ocr-assets.js") + "\n" + module)
        return module

    html = re.sub(r'<script src="([^"]+)"></script>', bundle_module, html)
    scripts = {"ort": "ort.mjs", "loader": "ort-loader.mjs", "esearch": "esearch.mjs", "keys": "keys.txt"}
    assets = {key: (models / filename).read_text(encoding="utf-8") for key, filename in scripts.items()}
    for key, filename in (("wasm", "ort.wasm.gz"), ("det", "det.onnx.gz"), ("rec", "rec.onnx.gz")):
        assets[key] = base64.b64encode((models / filename).read_bytes()).decode("ascii")
    payload_json = json.dumps(assets, ensure_ascii=False).replace("<", r"\u003c")
    html = html.replace('id="paddle-ocr-assets"></script>', 'id="paddle-ocr-assets">' + payload_json + "</script>")
    image = base64.b64encode((source / "demo-plate.svg").read_bytes()).decode("ascii")
    html = html.replace('data-src="demo-plate.svg"', f'data-src="data:image/svg+xml;base64,{image}"')
    return html.encode("utf-8")


def build():
    # The file opened during preview must also work when sent as an attachment.
    source = Path(__file__).resolve().parent
    page = source / "7000HmiBlackBox.html"
    payload = render()
    outputs = (page, source.parent / "artifacts" / page.name,
               source.parent / "html" / "7000HmiBlackBox_win.html")
    for output in outputs:
        output.parent.mkdir(exist_ok=True)
        output.write_bytes(payload)
        print(output)


if __name__ == "__main__":
    build()
