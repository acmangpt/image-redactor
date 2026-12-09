"""Serve the image editor and run local text and face detection."""
import argparse
import csv
import io
import json
import math
import os
from pathlib import Path
import re
import struct
import subprocess
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import zipfile

ROOT = Path(__file__).resolve().parent
MAX_BYTES = 32 * 1024 * 1024
MAX_PIXELS = 24_000_000
ASSETS = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/style.css": ("style.css", "text/css; charset=utf-8"),
    "/editor.js": ("editor.js", "application/javascript; charset=utf-8"),
}
FACE_MODEL = "models/face_detection_yunet_2023mar.onnx"
APP_FILES = ("app.py", "index.html", "style.css", "editor.js", "README.md",
             FACE_MODEL, "models/YUNET-LICENSE")
EXTENSION_FILES = (
    "manifest.json.in", "background.js", "intercept.js", "review.css", "review.js", "README.md",
)


EXTENSION_ARCHIVE = "image-redactor-extension.zip"


def build_archive(include_extension=False):
    archive = io.BytesIO()
    with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as bundle:
        for filename in APP_FILES:
            bundle.write(ROOT / filename, f"image-redactor/{filename}")
        # Include the extension source so /download-extension works after extraction.
        for filename in EXTENSION_FILES:
            bundle.write(ROOT / "browser_extension" / filename,
                         f"image-redactor/browser_extension/{filename}")
        if include_extension:
            folder = "image-redactor-extension"
            bundle.write(ROOT / "browser_extension" / "manifest.json.in", f"{folder}/manifest.json")
            for filename in EXTENSION_FILES:
                if filename != "manifest.json.in":
                    bundle.write(ROOT / "browser_extension" / filename, f"{folder}/{filename}")
            for filename in ("style.css", "editor.js"):
                bundle.write(ROOT / filename, f"{folder}/{filename}")
            markup = (ROOT / "index.html").read_text(encoding="utf-8")
            markup = re.sub(r'<nav class="downloads".*?</nav>',
                            '<button id="cancel-review">Cancel review</button>', markup, flags=re.S)
            markup = markup.replace('<html lang="en">',
                                    '<html lang="en" data-ocr-endpoint="http://127.0.0.1:3000/detect">')
            markup = markup.replace('href="/style.css"', 'href="style.css"')
            markup = markup.replace('src="/editor.js" defer></script>',
                                    'src="editor.js" defer></script>\n'
                                    '  <link rel="stylesheet" href="review.css">\n'
                                    '  <script src="review.js" defer></script>')
            markup = markup.replace('Hide sensitive details before sharing an image with an LLM.',
                                    'Opening the image review…').replace('<p>Opening', '<p id="review-details">Opening')
            markup = markup.replace('<button id="download"',
                                    '<button id="approve" class="primary" disabled>Use redacted PNG</button>\n'
                                    '          <button id="use-original" disabled>Use original image</button>\n'
                                    '          <label class="close-redactor"><input id="close-redactor" type="checkbox"> Close Redactor</label>\n'
                                    '          <button id="download"')
            bundle.writestr(f"{folder}/review.html", markup)
    return archive.getvalue()


def detect_text(image, language, width, height):
    result = subprocess.run(
        ["tesseract", "stdin", "stdout", "-l", language, "--psm", "11", "tsv"],
        input=image, capture_output=True, timeout=45, check=True,
        env={**os.environ, "OMP_THREAD_LIMIT": "2"},
    )
    lines = {}
    rows = csv.DictReader(io.StringIO(result.stdout.decode(errors="replace")),
                          delimiter="\t", quoting=csv.QUOTE_NONE)
    for row in rows:
        if row.get("level") != "5" or not (row.get("text") or "").strip():
            continue
        x, y, w, h = (int(row[key]) for key in ("left", "top", "width", "height"))
        x1, y1 = max(0, x), max(0, y)
        x2, y2 = min(width, x + w), min(height, y + h)
        if x2 > x1 and y2 > y1:
            key = tuple(row[column] for column in ("page_num", "block_num", "par_num", "line_num"))
            lines.setdefault(key, []).append({
                "text": row["text"], "x": x1, "y": y1, "w": x2 - x1, "h": y2 - y1,
            })
    return list(lines.values())


def detect_faces(image):
    import cv2
    import numpy as np

    photo = cv2.imdecode(np.frombuffer(image, dtype=np.uint8), cv2.IMREAD_COLOR)
    if photo is None:
        raise ValueError("Could not decode the PNG for face detection.")
    height, width = photo.shape[:2]
    long_side = max(width, height)
    scale = min(1280, max(960, long_side)) / long_side
    size = (max(1, round(width * scale)), max(1, round(height * scale)))
    if scale != 1:
        interpolation = cv2.INTER_AREA if scale < 1 else cv2.INTER_LINEAR
        photo = cv2.resize(photo, size, interpolation=interpolation)

    threshold = 0.75
    detector = cv2.FaceDetectorYN.create(str(ROOT / FACE_MODEL), "", size, threshold)
    boxes, scores = [], []
    center = (size[0] / 2, size[1] / 2)
    for angle in (0, -30, 30):
        rotation = cv2.getRotationMatrix2D(center, angle, 1)
        view = cv2.warpAffine(photo, rotation, size) if angle else photo
        inverse = cv2.invertAffineTransform(rotation)
        _, detected = detector.detect(view)
        if detected is None:
            continue
        for face in detected:
            x, y, w, h = face[:4]
            corners = np.array([[(x, y), (x + w, y), (x, y + h), (x + w, y + h)]])
            projected = cv2.transform(corners, inverse)[0]
            left, top = projected.min(axis=0)
            right, bottom = projected.max(axis=0)
            boxes.append([float(left), float(top), float(right - left), float(bottom - top)])
            scores.append(float(face[-1]))

    scale_x, scale_y = width / size[0], height / size[1]
    faces = []
    for index in cv2.dnn.NMSBoxes(boxes, scores, threshold, 0.3):
        x, y, w, h = boxes[index]
        left = max(0, math.floor((x - 0.2 * w) * scale_x))
        top = max(0, math.floor((y - 0.3 * h) * scale_y))
        right = min(width, math.ceil((x + 1.2 * w) * scale_x))
        bottom = min(height, math.ceil((y + 1.2 * h) * scale_y))
        if right > left and bottom > top:
            faces.append({"x": left, "y": top, "w": right - left, "h": bottom - top})
    return faces


class EditorServer(BaseHTTPRequestHandler):
    def respond(self, code, body, content_type, filename=None):
        self.send_response(code)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy", "default-src 'self'; img-src 'self' blob:; object-src 'none'; frame-ancestors 'self'")
        if filename:
            self.send_header("Content-Disposition", f'attachment; filename="{filename}"')
        self.end_headers()
        self.wfile.write(body)

    def reply_json(self, code, data):
        self.respond(code, json.dumps(data).encode(), "application/json")

    def do_GET(self):
        if self.path in ASSETS:
            filename, content_type = ASSETS[self.path]
            self.respond(200, (ROOT / filename).read_bytes(), content_type)
        elif self.path == "/download-source":
            self.respond(200, build_archive(), "application/zip", "image-redactor.zip")
        elif self.path in ("/download-extension", "/download-firefox"):
            self.respond(200, build_archive(include_extension=True), "application/zip", EXTENSION_ARCHIVE)
        else:
            self.send_error(404)

    def do_POST(self):
        if self.path not in ("/detect", "/detect-faces"):
            self.send_error(404)
            return
        if self.headers.get_content_type() != "image/png":
            self.reply_json(415, {"error": "Send a PNG image for detection."})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            length = 0
        if not 24 <= length <= MAX_BYTES:
            self.reply_json(413, {"error": "Detection accepts PNGs up to 32 MB."})
            return
        image = self.rfile.read(length)
        if len(image) != length or image[:16] != b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR":
            self.reply_json(400, {"error": "Could not read the PNG."})
            return
        width, height = struct.unpack(">II", image[16:24])
        if not width or not height or width * height > MAX_PIXELS:
            self.reply_json(413, {"error": "Detection accepts images up to 24 megapixels."})
            return
        if self.path == "/detect-faces":
            try:
                faces = detect_faces(image)
            except (ImportError, AttributeError):
                self.reply_json(503, {"error": "Install opencv-python-headless version 4.8 or later in the 4.x series in the Python app environment for face detection."})
            except ValueError as error:
                self.reply_json(422, {"error": str(error)})
            else:
                self.reply_json(200, {"faces": faces})
            return
        try:
            lines = detect_text(image, self.server.language, width, height)
        except FileNotFoundError:
            self.reply_json(503, {"error": "Install Tesseract for automatic detection. Manual redaction is available."})
        except subprocess.TimeoutExpired:
            self.reply_json(504, {"error": "Text detection timed out. Try a smaller image or use manual redaction."})
        except subprocess.CalledProcessError:
            self.reply_json(422, {"error": "Tesseract could not scan this image. Check the configured OCR language or use manual redaction."})
        else:
            self.reply_json(200, {"lines": lines})


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--build-extensions", type=Path, metavar="DIRECTORY",
                        help="Write the unified browser extension ZIP to DIRECTORY and exit")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=3000)
    parser.add_argument("--language", default="eng", help="Installed Tesseract language, e.g. eng+fra")
    args = parser.parse_args()
    if args.build_extensions:
        args.build_extensions.mkdir(parents=True, exist_ok=True)
        archive = args.build_extensions / EXTENSION_ARCHIVE
        archive.write_bytes(build_archive(include_extension=True))
        print(archive)
        raise SystemExit(0)
    if not re.fullmatch(r"[a-zA-Z0-9_]+(?:\+[a-zA-Z0-9_]+)*", args.language):
        parser.error("Provide one or more Tesseract language codes joined by +.")
    with ThreadingHTTPServer((args.host, args.port), EditorServer) as server:
        server.language = args.language
        print(f"Image Redactor is running at http://{args.host}:{args.port}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
