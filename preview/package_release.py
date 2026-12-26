"""Build the public offline ZIP. Run from the project root with Python 3."""

from hashlib import sha256
import json
from pathlib import Path
import re
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

from build_standalone import APP_VERSION, render


ROOT = Path(__file__).resolve().parents[1]
ZIP_NAME = f"7000HmiBlackBox-{APP_VERSION}-offline.zip"
HTML_NAME = f"7000HmiBlackBox_win-{APP_VERSION}.html"
SAMPLES = ("fault-with-clock.mock.json", "fault-relative-only.mock.json")


def package():
    page = render()
    if (b'data:image/jpeg' in page or b'nameplate-example.jpg' in page
            or b'data-example="DEMO00000001"' not in page
            or b'data:image/svg+xml;base64,' not in page
            or b'<script src=' in page):
        raise ValueError("Public page contains unexpected assets")
    def public_notes(filename):
        text = (ROOT / "preview" / filename).read_bytes()
        return text.partition(b"<!-- local-only -->")[0].rstrip() + b"\n"

    if b"bbox-payload" in page or b"Bbox.parse(" not in page or b"bbox.key" in page:
        raise ValueError("Expected the offline waveform parser")
    guide = (ROOT / "README.md").read_text(encoding="utf-8")
    guide = guide.partition("## 从源码构建")[0].rstrip() + "\n"
    guide = guide.replace("\n", f" · {APP_VERSION}\n", 1)
    guide = guide.replace("[日志信息交接说明](preview/LOG_INFO_HANDOFF.md)", "同目录的《日志信息交接说明.md》")
    guide = guide.replace("[黑匣子数据处理交接说明](preview/BBOX_HANDOFF.md)", "同目录的《黑匣子数据处理交接说明.md》")
    guide = re.sub(r"^1\. .*7000HmiBlackBox[^\s)]*?-offline\.zip.*$",
                   f"1. 找到已下载的 {ZIP_NAME}。", guide, count=1, flags=re.M)
    guide = re.sub(r"7000HmiBlackBox_win(?:-v[\w.-]+)?\.html", HTML_NAME, guide)
    if ZIP_NAME not in guide or HTML_NAME not in guide:
        raise ValueError("Offline instructions must name the packaged ZIP and HTML files")
    guide = re.sub(r'[*#`]', '', guide).replace("\n", "\r\n")
    files = {
        HTML_NAME: page,
        "README.txt": guide.encode("utf-8-sig"),
        "日志信息交接说明.md": public_notes("LOG_INFO_HANDOFF.md"),
        "黑匣子数据处理交接说明.md": public_notes("BBOX_HANDOFF.md"),
        "licenses/OCR-LICENSE.txt": (ROOT / "preview/vendor/OCR-LICENSE.txt").read_bytes(),
        "licenses/ONNX-NOTICES.txt": (ROOT / "preview/vendor/ppocr/ONNX-NOTICES.txt").read_bytes(),
    }
    for name in SAMPLES:
        sample = (ROOT / "samples" / name).read_bytes()
        if json.loads(sample)["recording"]["isSimulated"] is not True:
            raise ValueError("Only simulated records may be distributed")
        files["samples/" + name] = sample
    folder = ROOT / "artifacts" / "release"
    folder.mkdir(parents=True, exist_ok=True)
    output = folder / ZIP_NAME
    with ZipFile(output, "w") as archive:
        for name, data in files.items():
            if any(marker in data for marker in [b"/Users/", b"-----BEGIN PRIVATE KEY", b"github_pat_"]):
                raise ValueError(f"Check private information in {name}")
            info = ZipInfo(name, (2026, 1, 1, 0, 0, 0))
            info.external_attr = 0o100644 << 16
            archive.writestr(info, data, compress_type=ZIP_DEFLATED, compresslevel=9)
    with ZipFile(output) as archive:
        if archive.namelist() != list(files) or any(archive.read(k) != v for k, v in files.items()):
            raise ValueError("Release archive failed verification")
    checksum = sha256(output.read_bytes()).hexdigest()
    (folder / "SHA256SUMS.txt").write_text(f"{checksum}  {output.name}\n", encoding="ascii")
    print(output, output.stat().st_size, checksum)


if __name__ == "__main__":
    package()
