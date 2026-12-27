# Optional vision models and adapted inference code

ImageStride compiled this notice for the fifteen optional model files below.
The Windows installer includes the attribution and license texts. Users
obtain the model files separately through the model manager or local import.
The size and SHA-256 refer to the original file before inference. A mirror,
local filename or change of runtime does not change the applicable license.

## YuNet · face proposals

- `face_detection_yunet_2023mar.onnx` · 232,589 bytes
- SHA-256 `8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4`
- Copyright (c) 2020 Shiqi Yu. The [OpenCV Zoo model directory](https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet) and [OpenCV model card](https://huggingface.co/opencv/face_detection_yunet/blob/3cc26e7f1014a5ee5d74a42acee58bafc9d0a310/README.md) identify the [MIT license](LICENSE.yunet) for these model files.
- [Original ONNX file](https://huggingface.co/opencv/face_detection_yunet/blob/3cc26e7f1014a5ee5d74a42acee58bafc9d0a310/face_detection_yunet_2023mar.onnx). The local JavaScript decoder implements proposal scoring and suppression with additional overlapping crops. [OpenCV's FaceDetectorYN implementation](https://github.com/opencv/opencv/blob/4.x/modules/objdetect/src/face_detect.cpp) is a reference for decoding. OpenCV itself has a separate [source license](https://github.com/opencv/opencv/blob/4.x/LICENSE).

## SAM 2.1 Hiera Small · point-guided object selection

[Meta's SAM 2 project](https://github.com/facebookresearch/sam2#license)
publishes the model checkpoints under the [Apache License 2.0](LICENSE.apache).
[agriggio's ONNX model card](https://huggingface.co/agriggio/smart-onnx-models)
describes the conversion and specifies the same license. ImageStride loads
the following two files from revision `147fac7377264ca3a8942e681b8016a74d7d93bf`
for local image encoding and mask prediction.

| ONNX file | Bytes | SHA-256 |
| --- | ---: | --- |
| [`sam2.1_hiera_small_encoder.onnx`](https://huggingface.co/agriggio/smart-onnx-models/blob/147fac7377264ca3a8942e681b8016a74d7d93bf/sam2.1_hiera_small_encoder.onnx) | 138,018,779 | `d1eee90b60dd814dd16db38f4adcb7b7bf39686235b9afe5f00404bdde9188e5` |
| [`sam2.1_hiera_small_decoder.onnx`](https://huggingface.co/agriggio/smart-onnx-models/blob/147fac7377264ca3a8942e681b8016a74d7d93bf/sam2.1_hiera_small_decoder.onnx) | 16,508,159 | `a5e2fdb10ed20763df5e2d5937bdbcb6ee108e63ea8bdb87582489360e847c76` |

## BiRefNet · foreground segmentation

Copyright (c) 2024 ZhengPeng. The [BiRefNet project](https://github.com/ZhengPeng7/BiRefNet)
and both ONNX model cards identify the [MIT license](LICENSE.birefnet).
The ONNX Community conversions below use FP16 weights with float32 input
and output. ImageStride performs RGB normalization, converts logits to alpha
and maps the mask back to the original aspect ratio. The optional weights
are fetched separately and are not bundled with ImageStride.

| Model card and pinned ONNX file | Local filename | Bytes | SHA-256 |
| --- | --- | ---: | --- |
| [BiRefNet](https://huggingface.co/onnx-community/BiRefNet-ONNX) · [FP16](https://huggingface.co/onnx-community/BiRefNet-ONNX/blob/534d3c82d3bb8b2f0867db6dfbc3a525b8e42f67/onnx/model_fp16.onnx) | `birefnet_fp16.onnx` | 489,666,272 | `3654c741eb80bd926ada8fed1713b506ccf8d30eb1f6487e87eb9f234f33df09` |
| [BiRefNet Lite](https://huggingface.co/onnx-community/BiRefNet_lite-ONNX) · [FP16](https://huggingface.co/onnx-community/BiRefNet_lite-ONNX/blob/de15b22ba131738a16dff04aab8bdf8dc32e3ac1/onnx/model_fp16.onnx) | `birefnet_lite_fp16.onnx` | 114,538,221 | `d39b897ceb16ae654c1731f3dba0cf9b368d9cae74b5a57459b455cc8bfec402` |

## MODNet · portrait matting

- `onnx/model.onnx` cached as `modnet.onnx` · 25,888,640 bytes
- SHA-256 `07c308cf0fc7e6e8b2065a12ed7fc07e1de8febb7dc7839d7b7f15dd66584df9`
- [Xenova ONNX release](https://huggingface.co/Xenova/modnet/blob/fa2fa546052fba4c08921230a26cc69a333fca12/onnx/model.onnx) and [model card](https://huggingface.co/Xenova/modnet/blob/fa2fa546052fba4c08921230a26cc69a333fca12/README.md) · [Apache License 2.0](LICENSE.apache).
- MODNet by Zhanghan Ke, Jiayu Sun, Kaican Li, Qiong Yan and Rynson W. H. Lau. The [original project](https://github.com/ZHKKKe/MODNet#license) applies Apache 2.0 to its code, models and demos with an exception for specified GIF files. ImageStride uses the ONNX model to estimate alpha and does not include those GIFs.

## Real-ESRGAN General x4v3 · detail enhancement

- `Real-ESRGAN-General-x4v3.onnx` cached as `realesr_general_x4v3.onnx` · 4,872,481 bytes
- SHA-256 `c176659ed7fcefdb3c1a69c00120af8a909aed9aaa350f2664751e9a6b0571c6`
- Copyright (c) 2021, Xintao Wang. The [Qualcomm ONNX file](https://huggingface.co/qualcomm/Real-ESRGAN-General-x4v3/blob/8afb649e7a9db2636188a040918af9811593b98e/Real-ESRGAN-General-x4v3.onnx) is used under the [BSD 3-Clause License](LICENSE.realesrgan). See [Qualcomm's license reference](https://huggingface.co/qualcomm/Real-ESRGAN-General-x4v3/blob/main/LICENSE) and the [original license](https://github.com/xinntao/Real-ESRGAN/blob/v0.2.5.0/LICENSE).
- [Qualcomm's model definition](https://github.com/qualcomm/ai-hub-models/blob/main/src/qai_hub_models/models/real_esrgan_general_x4v3/model.py) names `realesr-general-x4v3.pth` from [Real-ESRGAN v0.2.5.0](https://github.com/xinntao/Real-ESRGAN/releases/tag/v0.2.5.0). The application uses the exported model with local tiling, downsampling and strength blending. It does not use the Qualcomm SDK or the upstream Python inference program.

## ModelScope · skin tone and blemish repair

### Weights

The [ModelScope model card](https://www.modelscope.cn/models/iic/cv_unet_skin_retouching_torch/summary)
and [v1.0.4 metadata](https://www.modelscope.cn/api/v1/models/iic/cv_unet_skin_retouching_torch/repo?Revision=v1.0.4&FilePath=README.md)
declare [Apache License 2.0](LICENSE.apache). Both files appear in the
[v1.0.4 repository listing](https://www.modelscope.cn/api/v1/models/iic/cv_unet_skin_retouching_torch/repo/files?Revision=v1.0.4&Recursive=true)
at file revision `30f890aab89b787aae93c3f396dbf32714bd950e`.

| File and use | Bytes | SHA-256 |
| --- | ---: | --- |
| `pytorch_model.pt` · blend prediction | 53,646,276 | `760d0c0b95c4e0a692165677fe2b82dbdf8fbbd4a3780ca966599c627b082993` |
| `joint_20210926.pth` · detection and inpainting | 227,618,450 | `c9e1388b19d9334c90db08308c86de208f535920ee381ae8a9cb63484a78351a` |

### Code and modifications

Copyright (c) Alibaba, Inc. and its affiliates. The [upstream source](https://github.com/modelscope/modelscope/tree/055496c59786022f8ecaf6b241cb8ea4b3a00d63/modelscope/models/cv/skin_retouching)
is covered by the [ModelScope repository license](https://github.com/modelscope/modelscope/blob/055496c59786022f8ecaf6b241cb8ea4b3a00d63/LICENSE).
The accompanying [Apache License 2.0](LICENSE.apache) is a copy from that revision.

ImageStride adapted the detection U-Net, gated inpainting U-Net and blend
prediction U-Net to fixed ONNX operators in `scripts/models/build_retouch.py`.
The resulting `desktop/ai/abpn/{detect,repair,smooth}.json` templates contain
graph structure and tensor offsets. The Windows app reconstructs each graph
in memory using verified tensor bytes from the selected file. It does not
execute the checkpoint as code. ImageStride's JavaScript implementation
uses landmark-based crops, local masks, selective tile processing and
adjustable compositing. The upstream RetinaFace and skin-whitening stages
are outside this implementation.

The model card cites Biwen Lei et al., [ABPN, CVPR 2022](https://openaccess.thecvf.com/content/CVPR2022/papers/Lei_ABPN_Adaptive_Blend_Pyramid_Network_for_Real-Time_Local_Retouching_of_CVPR_2022_paper.pdf).
The file ID `abpn` in ImageStride refers to the two-network local repair
checkpoint. ImageStride implements selected stages of the published
multi-model workflow. It does not reproduce the full research pipeline
or include its training data.

## Runtime licenses

The ONNX Runtime, DirectML and MediaPipe runtime licenses are supplied
separately under `resources/licenses/onnxruntime/` and
`resources/licenses/mediapipe/`. The four MediaPipe model notices are
in `resources/licenses/mediapipe-models/`.
## OpenCV SFace · matching a chosen subject

- [SFace 2021dec ONNX file](https://huggingface.co/opencv/face_recognition_sface/blob/89e1f6f89ab68a12ab974b5b65162abf464a461f/face_recognition_sface_2021dec.onnx), 38,696,353 bytes, SHA-256 `0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79`.
- The OpenCV Zoo [SFace directory](https://github.com/opencv/opencv_zoo/blob/main/models/face_recognition_sface/LICENSE) provides the [Apache-2.0 license](LICENSE.apache). ImageStride uses its own face alignment, ranking and confirmation workflow. See [upstream discussion about training data and commercial use](https://github.com/opencv/opencv_zoo/issues/313). No expanded rights to training data or personal likenesses are asserted.

## Depth Anything V2 Small · relative scene depth

- [Depth Anything V2](https://github.com/DepthAnything/Depth-Anything-V2) by Lihe Yang, Bingyi Kang, Zilong Huang, Xiaogang Xu, Jiashi Feng and Hengshuang Zhao. [Apache License 2.0](LICENSE.apache) for the **Small** model. This entry covers only Small. Larger variants have separate license terms.
- [ONNX conversion](https://huggingface.co/onnx-community/depth-anything-v2-small/tree/4472b7362082ad9968fee890ca0f1e5aca36b93d/onnx), cached under distinct names for full and reduced precision. The local engine normalizes relative depth and computes surface and defocus effects independently.
- `depth_anything_v2_small.onnx`, 99,060,839 bytes, SHA-256 `afb6a5c28f3b6bf1618c6e43f02073ef9dfdc70e937502d51603e57b0a1df10c`.
- `depth_anything_v2_small_fp16.onnx`, 49,642,442 bytes, SHA-256 `2df6223f206b5164e21f664ace61dabeb9bb6a49b8b5a3e00510b4807d0f5b04`.

## DRUNet and NAFNet · local RGB noise reduction

- `drunet_color.onnx`, 130,589,232 bytes, SHA-256 `2ae3ab5eb15daac2ee79be984d584b908ce7f0f60b27be87d005f728c2aa0087`. [ONNX model by synthscript](https://huggingface.co/synthscript/drunet-color-onnx/tree/a2b9fccfa27b197f44a3876c567f5e48970c44a7) from Kai Zhang's [KAIR](https://github.com/cszn/KAIR/releases/tag/v1.0). [MIT license](LICENSE.drunet). Consult the [training corpus note](https://huggingface.co/synthscript/drunet-color-onnx#a-note-on-the-training-corpora) including DIV2K before deployment.
- `nafnet-sidd-w32-fp16.onnx`, 58,957,563 bytes, SHA-256 `74bb136d6e78ebab8490c7db29b5bda37c270bd382a03990c66d9cc17271f581`. [ONNX release by tomfl](https://huggingface.co/tomfl/obscura-models/tree/d55684db2a6d43c29bed6223c6bbf0fb11bbcdae) from the [Megvii NAFNet](https://github.com/megvii-research/NAFNet) SIDD checkpoint. [Upstream license including BasicSR notices](LICENSE.nafnet). The [SIDD data](https://abdokamel.github.io/sidd/) are not included.
- ImageStride implements independent noise sampling, tiling, blending and preview logic. The referenced ONNX files are used unchanged, with no accompanying training images.

## QuickSRNet Large · optional fast enlargement

- [Original float32 checkpoint](https://github.com/quic/aimet-model-zoo/releases/download/phase_2_january_artifacts/quicksrnet_large_4x_checkpoint_float32.pth.tar), 5,259,689 bytes, SHA-256 `c366b9e2f1436cec4d49d4cc18f65af53ee82a8f4a1a8af13a64cf1ef6a9c0fb`.
- [AIMET Model Zoo](https://github.com/quic/aimet-model-zoo/tree/1bd2bf5b17cdda9251437c444009b29e1a25054b/aimet_zoo_torch/quicksrnet), [license text and attribution](LICENSE.quicksrnet), [link to the original trained model license](https://huggingface.co/qualcomm/QuickSRNetLarge/blob/main/LICENSE). ImageStride independently assembles its inference graph from verified raw tensor ranges. The graph template contains wiring and offsets. Neither the trained weights nor compiled AI Hub assets are distributed.
