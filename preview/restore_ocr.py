"""Restore the exact bundled OCR dependencies from the pinned public v0.2.0 ZIP."""
import base64
import hashlib
import json
import sys
import urllib.request
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile

URL = "https://github.com/GK1239875381/7000HMI_blackbox/releases/download/v0.2.0/7000HmiBlackBox-offline.zip"
DIGEST = "82193fd54adafe06a173a47ba937dd4e9b72d5a93cff45527b47dc9bb7ec5b96"


def restore(payload):
    if hashlib.sha256(payload).hexdigest() != DIGEST:
        raise ValueError("Expected the unmodified v0.2.0 release ZIP")
    with ZipFile(BytesIO(payload)) as archive:
        html = archive.read("7000HmiBlackBox_win.html").decode("utf-8")
        files = {"OCR-LICENSE.txt": archive.read("licenses/OCR-LICENSE.txt"),
                 "ppocr/ONNX-NOTICES.txt": archive.read("licenses/ONNX-NOTICES.txt")}
    start = html.index("// Tesseract.js-core 6.0.0 LSTM build")
    files["nameplate-ocr-assets.js"] = html[start:html.index("\n</script>", start)].encode()
    assets = json.loads(html.split('id="paddle-ocr-assets">', 1)[1].split("</script>", 1)[0])
    for key, file in (("ort", "ort.mjs"), ("loader", "ort-loader.mjs"),
                      ("esearch", "esearch.mjs"), ("keys", "keys.txt")):
        files["ppocr/" + file] = assets[key].encode()
    for key, file in (("wasm", "ort.wasm.gz"), ("det", "det.onnx.gz"), ("rec", "rec.onnx.gz")):
        files["ppocr/" + file] = base64.b64decode(assets[key], validate=True)
    root = Path(__file__).resolve().parent / "vendor"
    for name, data in files.items():
        dest = root / name
        if dest.exists() and dest.read_bytes() != data:
            raise ValueError(f"Refusing to replace a different file: {name}")
    for name, data in files.items():
        dest = root / name
        if not dest.exists():
            dest.parent.mkdir(exist_ok=True, parents=True)
            dest.write_bytes(data)
    print("OCR dependencies verified")


if __name__ == "__main__":
    if len(sys.argv) == 2:
        restore(Path(sys.argv[1]).read_bytes())
    else:
        with urllib.request.urlopen(URL, timeout=90) as response:
            restore(response.read())
