# Optional Google MediaPipe models

ImageStride prepared this attribution for four optional models. The Windows
installer includes this notice and the [Apache License, Version 2.0](LICENSE).
The application downloads only the selected models and their required
dependencies, or imports matching local files. Each file retains the original
Google model bytes, including metadata. The model cards below specify Apache
2.0 independently of the license for ImageStride and for its runtime libraries.

The pinned Google object paths below are the sources for the original files.
Equivalent mirrors can have different revision IDs. The expected size and
SHA-256 always refer to the complete file, including a task archive's contents.

## Face Landmarker · float16 · version 1

- [Original Google download](https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task) · [Model card](https://huggingface.co/litert-community/MediaPipe-FaceLandmarker/blob/cfb66f449dc5cb9f8dada3d52174d4cdae1c9ef1/README.md)
- `face_landmarker.task` · 3,758,596 bytes
- SHA-256 `64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff`
- BlazeFace (Short Range) — Valentin Bazarevsky, Google.
- Face Mesh V2 — Geng Yan and Ivan Grishchenko, Google.
- Blendshape V2 — Ivan Grishchenko, Geng Yan, Andrei Zanfir and Eduard Gabriel Bazavan, Google.
- The original bundle includes the canonical landmark geometry metadata.

## Pose Landmarker Lite · float16 · version 1

- [Original Google download](https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task) · [Model card](https://huggingface.co/litert-community/MediaPipe-PoseLandmarker-Lite/blob/105f65fd3484e46a25fe517a3722932d4392083c/README.md)
- `pose_landmarker_lite.task` · 5,777,746 bytes
- SHA-256 `59929e1d1ee95287735ddd833b19cf4ac46d29bc7afddbbf6753c459690d574a`
- BlazePose GHUM 3D — Valentin Bazarevsky, Ivan Grishchenko and Eduard Gabriel Bazavan, Google.

## Pose Landmarker Heavy · float16 · version 1

- [Original Google download](https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_heavy/float16/1/pose_landmarker_heavy.task) · [Model card](https://huggingface.co/litert-community/MediaPipe-PoseLandmarker-Heavy/blob/8a9deee6a176119dbaf22006b4a1db71fd889d82/README.md)
- `pose_landmarker_heavy.task` · 30,664,242 bytes
- SHA-256 `64437af838a65d18e5ba7a0d39b465540069bc8aae8308de3e318aad31fcbc7b`
- BlazePose GHUM 3D — Valentin Bazarevsky, Ivan Grishchenko and Eduard Gabriel Bazavan, Google.

## Selfie Multiclass Image Segmenter · float32 · version 1

- [Original Google download](https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_multiclass_256x256/float32/1/selfie_multiclass_256x256.tflite) · [Model card](https://huggingface.co/litert-community/MediaPipe-ImageSegmenter-Selfie-Multiclass/blob/c7b7e9e0f1e73c10a12114379077b5257e60c25c/README.md)
- `selfie_multiclass_256x256.tflite` · 16,371,837 bytes
- SHA-256 `c6748b1253a99067ef71f7e26ca71096cd449baefa8f101900ea23016507e0e0`
- Multiclass Segmentation model card — Adel Ahmadyan, Google.

## Runtime and scope

ImageStride uses the models for landmark localization and subject-region
selection in photographs. Small, obscured or overlapping people can produce
inaccurate results. The application does not use these files for identity
matching, surveillance or safety-critical decisions.

The [MediaPipe license file](https://github.com/google-ai-edge/mediapipe/blob/e41c6b6251f5a469f031e876ccd7d287568b0e2b/LICENSE)
is included verbatim. Its supplementary notice for specific UTF source files
is retained as published by upstream. Those files are outside the models.
The separate `@mediapipe/tasks-vision` runtime includes its own LICENSE and
NOTICE under `resources/licenses/mediapipe/` in the Windows installation.
