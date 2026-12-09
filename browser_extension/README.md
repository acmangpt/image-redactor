# Image Redactor browser extension

## Install

Extract the ZIP into a folder you can keep in place while the browser uses it.

- **Chrome or Edge 140 or later** — Open `chrome://extensions` or `edge://extensions`, turn on **Developer mode**, and click **Load unpacked**. Choose `image-redactor-extension`, which contains both `manifest.json` and `review.html`. If you already have a previous copy installed in that browser, disable it first.
- **Firefox 140 or later** — Open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on**, and choose `image-redactor-extension/manifest.json`. This unsigned build needs to be loaded again after each Firefox restart. A permanent install in standard Firefox requires a Mozilla-signed build.

The extension needs site access on the pages where it intercepts paste and file selection. Reload open website tabs after installation.
The downloads permission lets the review window wait for the browser to accept a PNG download before it closes.

## Use it

Enable **Close Redactor** to close the review window when the last image is sent with **Use redacted PNG** or **Use original image**, or when a redacted PNG download starts. The preference is saved in the browser profile. Closing after a download cancels any pending paste or upload, including the rest of a multi-image selection.

Paste a PNG, JPEG or WebP, or select one in a standard file input. Mask the sensitive details in the review window and choose **Use redacted PNG**. Choose **Use original image** to pass one image through with its original file data, including any metadata. You can decide separately for each image in a multiple-file selection. Canceling stops the pending upload or paste. The browser passes an approved image back to the site as a flattened PNG. For a normal upload, the site's regular upload handler may run as soon as you approve.

Manual redaction works independently of Python. To enable automatic form-text detection and matching additional phrases, run `python app.py` from the bundled `image-redactor` folder on the same computer, using the default loopback address and port. Install Tesseract for OCR. For **Redact faces**, install OpenCV in the Python app environment with `python -m pip install "opencv-python-headless<5"` and restart the app. The scan targets frontal faces, so review the image and mask any missed faces by hand. Originals are held in browser memory during review. An explicit scan sends the image to the local Python process. The extension uses no cloud OCR service.

The extension handles standard clipboard paste and native file-input events on sites where it has access. Browsers block extensions on certain pages. Drag and drop, website-specific clipboard readers, the File System Access API, and other custom upload paths can bypass interception. Some sites reject synthetic paste or file events. If the site doesn't show your redacted image after approval, use **Download redacted PNG** in the review window. To attach that file manually without another review prompt, temporarily turn off extension access for that site and reload its tab. The interception layer is a review aid and cannot enforce a browser-wide upload policy.

Image review supports PNG, JPEG and WebP up to 32 MB and 24 megapixels, with a maximum side of 8,192 pixels. A review request expires after 30 minutes. The site receives the selection once you choose an action for every image. Use solid masks for sensitive information.
