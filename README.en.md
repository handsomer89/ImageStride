# ImageStride

[简体中文](README.md) · English

A desktop photo editor for photographers who want natural-looking portraits, precise color grading, and efficient batch retouching. Editing and AI processing run locally, and original photos stay untouched.

[Download](https://github.com/handsomer89/ImageStride/releases/latest) · [User guide](public/help/index.html) (Chinese) · [Preset and model Hub](https://github.com/handsomer89/ImageStride-Hub)

![ImageStride photo editing workspace](docs/assets/windows/editor.png)

## Features

- **Photo editing:** RAW, JPEG and PNG photos share an RGB16 workspace. Zooming loads detail automatically for the display. Tools include exposure, white balance, color mixing, RGB and luminance curves, LUTs, native RAW decoding and 16-bit PNG/TIFF export.
- **Portrait retouching:** AI face and pose detection, skin retouching, face and body reshaping, and individual adjustments in group photos.
- **Local adjustments:** masking, background replacement, clothing, lighting, depth of field, healing, and AI image generation. In AI Generation, use Import and Export to exchange local `.isflow` files. Previously downloaded workflows remain available offline.
- **Batch workflow:** browse and select photos, save presets, synchronize edits across a shoot, and export in batches. The desktop app saves edits incrementally as you work.
- **Performance:** adaptive high-resolution previews and automatic AI acceleration based on the available hardware and models.
- **Desktop experience:** Chinese and English interfaces, lightweight or detailed model presets, update checking, and local diagnostics.

## Download and use

Download the installer or portable build from [Releases](https://github.com/handsomer89/ImageStride/releases). The Windows x64 release is available; Linux x64 and macOS Apple Silicon have [source build support](docs/platforms.md). Check Releases for the packages actually available. Features in the source may be newer than the published installers.

Basic editing needs no model downloads. For AI tools, choose Lightweight models (54.6 MiB) or High-detail models (185.4 MiB) in Settings → AI models. On the same page, choose separate folders for vision and Qwen weights and decide whether to move existing downloads. Windows Setup also offers both folders on first installation. The interface includes a searchable offline guide.

New writable Windows installations keep the program in `ImageStride/app` alongside `models`, `diffusion`, `engines` and `cache`. After the first portable launch, open `app/ImageStride.exe`. Read-only locations, Linux and macOS use the user profile for models, engines and caches by default.

The desktop app starts on Home without reopening your last project. Choose **Summer Meadow** to try the sample photos. Import or drop photos or folders on Home, then confirm a name and location for a new [`.isproject` file](public/help/index.html#projects-english). Double-click a project file associated with ImageStride to go straight to the editor. Imports there add to the current project.

Generated images and layer masters travel with the file. Bring your original photos separately, keeping the folder structure intact, then choose **Open project file** on the other computer. On the first launch after upgrading from 1.1.0, ImageStride automatically migrates older projects to `ImageStride/projects` beside `app` on Windows. Read-only installations, Linux and macOS use `ImageStride/Projects` in Documents. Check and back up the new files before selecting **Free up space**.

Use **Settings → AI models → Storage** to check usage, change model folders and clear old caches. Keep using an existing engine or choose **Reinstall** to download just the runtime. ImageStride removes the old engine after the new one passes its checks. On upgrade, ImageStride adopts a previously linked ComfyUI model folder if it is available and writable. A folder you already chose in Settings takes priority. **Move models** releases managed copies in the old folder after verifying the destination. **Don’t move** keeps the old files. Your own weights stay read-only. You can retry or remove damaged downloads in Settings. Windows uninstall clears only temporary files, caches and logs by default.

Recommended: 16 GB RAM and an SSD for basic editing. Large RAW files and demanding AI features benefit from more memory and GPU resources. See the [hardware and models guide](docs/algorithms.md) for details.

Author-tested hardware: Intel Core Ultra 7 265K, RTX 5070 Ti, and 32 GB DDR5 RAM; other hardware configurations have not been tested on physical machines.

## Documentation and development

- [User guide](public/help/index.html) (Chinese)
- [Supported RAW formats](docs/raw-info.md) · Native LibRaw 0.22.3 and WebAssembly fallback LibRaw 0.22.1
- [Build guide](docs/platforms.md) · [Architecture](docs/architecture.md)
- [Report an issue](https://github.com/handsomer89/ImageStride/issues) (include the version, operating system, and steps to reproduce; remove personal information)

## License

© 2026 [handsomer89](https://github.com/handsomer89). Project-owned code and assets are licensed under [CC BY-NC-SA 4.0](LICENSE): attribution, non-commercial use, and share-alike. Third-party libraries and AI models have their own licenses.

[User agreement](USER_AGREEMENT.txt) · [Third-party notices](THIRD_PARTY_NOTICES.md)
