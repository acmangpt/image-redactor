# Image Redactor

Image Redactor masks or pixelates sensitive details before you share an image with an LLM. This repository contains the standalone Python app, the shared image editor, and one extension codebase for Chrome, Edge, and Firefox. Manual redaction works in the browser. Automatic form-text detection uses Tesseract on your computer.

## Build and install the browser extension

Download the ready-to-install ZIP from [GitHub](https://raw.githubusercontent.com/acmangpt/image-redactor/downloads/image-redactor-extension.zip). To build it yourself, use Python 3.9 or newer and run this from the repository root:

```sh
python app.py --build-extensions dist
```

Extract `image-redactor-extension.zip`. A local build writes it to `dist/`. All three browsers use the extracted `image-redactor-extension` folder.

| Browser | Install |
| --- | --- |
| Chrome | Open `chrome://extensions`, enable **Developer mode**, and use **Load unpacked** to select the extension folder. |
| Edge | Open `edge://extensions`, enable **Developer mode**, and use **Load unpacked** to select the extension folder. |
| Firefox | Open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on**, and select `manifest.json` inside the extension folder. |

Use desktop browser version 140 or newer. Refresh open website tabs after installing. The unsigned Firefox build needs to be loaded again after each Firefox restart. See the [extension guide](browser_extension/README.md) for the review controls, permissions, and compatibility limits.

The extension uses one manifest with a service worker for Chrome and Edge and a background script for Firefox. The archive also includes the Python app for optional OCR.

## Run locally

Install Python 3.9 or newer. For automatic OCR, install Tesseract and make sure `tesseract --version` works in the same terminal. For example, use `brew install tesseract` on macOS or `sudo apt install tesseract-ocr` on Debian/Ubuntu. On Windows, install a Tesseract distribution and add its installation directory to PATH.

Run the following from the repository root or the bundled `image-redactor` folder.

```sh
python app.py
```

Open http://127.0.0.1:3000 in a current browser. To use another installed OCR language, run, for example, `python app.py --language eng+fra`. Check available languages with `tesseract --list-langs`. The default is English.

## Redact an image

1. Choose, drop, or paste a PNG, JPEG, or WebP. The editor accepts images up to 32 MB, 24 megapixels, and 8,192 pixels per side.
2. Use **Redact form text** to mark recognized words inside outlined form fields. To redact text elsewhere, enter one word or phrase per line in **Additional text to redact**, then scan again. Matching ignores case. You can also drag rectangles over missed text, faces, codes, or other details. Select **Pixelate** before adding regions for a blocky effect. Use solid masks for confidential details. **Mask entire image** covers all pixels.
3. For automatic face masks, install OpenCV with `python -m pip install "opencv-python-headless>=4.8,<5"` in the Python app’s environment and restart the app. Click **Redact faces**. The detector scans at several angles. Draw masks over any faces it misses, including small, obscured, or illustrated faces.
4. Inspect the preview and click **Download redacted PNG**. Share that file with your LLM. The export is a single flattened image with the original dimensions and without the source metadata.

Automatic field detection looks for visible rectangular outlines and may miss borderless or faint inputs. Other outlined regions can sometimes be picked up as fields. OCR can miss handwriting, tiny or low-contrast letters, or languages you haven't configured. Use shorter phrases or manual marks for text that wraps across OCR lines. Faces, barcodes and other graphics require manual marking. Manual editing and export happen in the browser. OCR sends the image to the Python process running the app, which pipes it through Tesseract without saving an image file. Use the loopback address on your own computer for private images. The hosted preview is useful for trying a sample.

Press Ctrl+C in the terminal to stop the app.

## Face detection model

The app bundles OpenCV Zoo’s [YuNet face detector](https://github.com/opencv/opencv_zoo/tree/48b10fa505aeb51fbd127fc60a5c660040e823b7/models/face_detection_yunet) under its [MIT license](models/YUNET-LICENSE). Detection runs in the Python process and works offline.
