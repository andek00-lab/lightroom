# Third-party notices and corresponding source

Lumina's own source is AGPL-3.0-only. The exact dependency versions and integrity records are in package-lock.json. Windows builds include a generated license inventory and available upstream license/notice files in resources/licenses. Electron also ships its own license and Chromium notices.

- IMG.LY background-removal-js 1.7.0 (AGPL-3.0; upstream source: https://github.com/imgly/background-removal-js ; package: https://www.npmjs.com/package/@imgly/background-removal/v/1.7.0 ). The ISNet library/model retrieval path remains intact.
- ONNX Runtime Web: MIT, https://github.com/microsoft/onnxruntime .
- OpenCV.js: Apache-2.0, https://github.com/opencv/opencv .
- YuNet: the two tracked ONNX files are duplicate copies of a model identified as YuNet 2023mar. Upstream directory: https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet ; upstream MIT notice: licenses/YuNet-MIT.txt . Model provenance/training-data questions are separate from the software license.
- BiRefNet Lite: downloaded on demand from https://huggingface.co/clevr-tools/birefnet-lite-web (MIT according to model card; upstream LICENSE and NOTICE available there).
- NAFNet-SIDD-width32: downloaded on demand from https://huggingface.co/mlboydaisuke/NAFNet-SIDD-width32-OpenVINO (MIT according to model card; see model repository for provenance and license).
- React, TypeScript, Vite, Express, MCP SDK, Zod and other packages: see generated inventory and upstream license files, not a blanket relicensing under AGPL.

Corresponding source for a Lumina binary must be offered under the applicable license terms: https://github.com/andek00-lab/lightroom ; use the exact source commit published alongside the build, including package-lock.json and build scripts. Release artifacts include a source archive and SHA-256 manifest. Original demo graphic and logo are procedural graphics created for this revision; unverified historical photos and screenshots are excluded from the new build.

Cloud services and separately downloaded models have their own terms. No provider credentials or private photos are included intentionally.
