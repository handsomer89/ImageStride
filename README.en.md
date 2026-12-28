# ImageStride

[简体中文](README.md) · English

A desktop photo editor for photographers who want natural-looking portraits, precise color grading, and efficient batch retouching. Editing and AI processing run locally, and original photos stay untouched.

[Download](https://github.com/handsomer89/ImageStride/releases/latest) · [User guide](public/help/index.html) (Chinese) · [Presets and workflows](https://github.com/handsomer89/ImageStride-Hub)

![ImageStride photo editing workspace](docs/assets/windows/editor.png)

## Features

- **Photo editing:** RAW and common image formats, exposure, white balance, color mixing, RGB and luminance curves, LUTs, native RAW decoding, and high-precision 16-bit processing with PNG/TIFF export.
- **Portrait retouching:** AI face and pose detection, skin retouching, face and body reshaping, and individual adjustments in group photos.
- **Local adjustments:** masking, background replacement, clothing, lighting, depth of field, healing, and AI image generation.
- **Batch workflow:** browse and select photos, save presets, synchronize edits across a shoot, and export in batches.
- **Performance:** adaptive high-resolution previews and automatic AI acceleration based on the available hardware and models.
- **Desktop experience:** Chinese and English interfaces, lightweight or detailed model presets, update checking, and local diagnostics.

## Download and use

Download the installer or portable build from [Releases](https://github.com/handsomer89/ImageStride/releases). The Windows x64 release is available; Linux x64 and macOS Apple Silicon have [source build support](docs/platforms.md). Check Releases for the packages actually available. Features in the source may be newer than the published installers.

Basic photo editing works without downloading AI models. Install only the models you need, then use them locally. The interface includes a searchable offline guide.

Recommended: 16 GB RAM and an SSD for basic editing. Large RAW files and demanding AI features benefit from more memory and GPU resources. See the [hardware and models guide](docs/algorithms.md) for details.

## Documentation and development

- [User guide](public/help/index.html) (Chinese)
- [Supported RAW formats](docs/raw-info.md)
- [Build guide](docs/platforms.md) · [Architecture](docs/architecture.md)
- [Report an issue](https://github.com/handsomer89/ImageStride/issues) (include the version, operating system, and steps to reproduce; remove personal information)

## License

© 2026 [handsomer89](https://github.com/handsomer89). Project-owned code and assets are licensed under [CC BY-NC-SA 4.0](LICENSE): attribution, non-commercial use, and share-alike. Third-party libraries and AI models have their own licenses.

[User agreement](USER_AGREEMENT.txt) · [Third-party notices](THIRD_PARTY_NOTICES.md)
