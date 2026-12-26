"""Build the weight-free graph wiring for AIMET QuickSRNet Large 4x.

Maintainer-only. Run with Python and onnx==1.19.1. The model card pins the
float32 training checkpoint. Read the 28 selected tensor entries as bytes;
never open data.pkl, optimizer state or unpickle an object.
"""
import argparse
import base64
import hashlib
import json
from pathlib import Path
from zipfile import ZipFile, ZIP_STORED

import onnx
from onnx import TensorProto as T, helper as H

SHA = "c366b9e2f1436cec4d49d4cc18f65af53ee82a8f4a1a8af13a64cf1ef6a9c0fb"


def digest(data):
    return hashlib.sha256(data).hexdigest()


def encode(data):
    return base64.b64encode(data).decode("ascii")


def generate(file):
    checkpoint = file.read_bytes()
    if digest(checkpoint) != SHA:
        raise ValueError("Expected the pinned QuickSRNet Large 4x float32 checkpoint")
    layers = []
    slots = []
    fields = [H.make_tensor("lo", T.FLOAT, [], [0]), H.make_tensor("hi", T.FLOAT, [], [1])]

    def tensor(archive, key, dims):
        idx = len(slots)
        entry = archive.getinfo("archive/data/" + str(idx))
        size = 4
        for n in dims:
            size *= n
        if entry.compress_type != ZIP_STORED or entry.file_size != size:
            raise ValueError(key)
        raw = archive.read(entry)
        offset = checkpoint.index(raw)
        slots.append((offset, raw))
        fields.append(H.make_tensor(key, T.FLOAT, dims, raw, raw=True))
        return key

    def convolution(archive, name, src, inputs, outputs, k):
        weight = tensor(archive, name + ".w", [outputs, inputs, k, k])
        bias = tensor(archive, name + ".b", [outputs])
        layers.append(H.make_node("Conv", [src, weight, bias], [name],
                                  kernel_shape=[k, k], pads=[k // 2] * 4))
        return name

    def clip(src, dst):
        layers.append(H.make_node("Clip", [src, "lo", "hi"], [dst]))
        return dst

    # AIMET QuickSRNet Large integer scale path. 12 hidden convolutions,
    # 1 output convolution, input-to-output anchor and channel-first shuffle.
    with ZipFile(file) as archive:
        x = "image"
        for j in range(12):
            x = convolution(archive, f"conv{j}", x, 64 if j else 3, 64, 3)
            x = clip(x, f"act{j}")
        residual = convolution(archive, "residual", x, 64, 48, 3)
        anchor = convolution(archive, "anchor", "image", 3, 48, 1)
    layers.append(H.make_node("Add", [residual, anchor], ["sum"]))
    x = clip("sum", "bounded")
    layers.append(H.make_node("DepthToSpace", [x], ["upscaled_image"], blocksize=4, mode="CRD"))

    def image(name, side):
        return H.make_tensor_value_info(name, T.FLOAT, [1, 3, side, side])

    graph = H.make_graph(layers, "quick_4x", [image("image", 128)],
                         [image("upscaled_image", 512)], fields)
    model = H.make_model(graph, opset_imports=[H.make_opsetid("", 13)],
                         ir_version=8, producer_name="ImageStride")
    onnx.checker.check_model(model)
    wire = model.SerializeToString()
    pieces = []
    cursor = 0
    for offset, content in slots:
        head = wire.index(content, cursor)
        pieces.append([encode(wire[cursor:head]), offset, len(content)])
        cursor = head + len(content)
    return {
        "source": SHA,
        "bytes": len(checkpoint),
        "size": len(wire),
        "sha256": digest(wire),
        "pieces": pieces,
        "end": encode(wire[cursor:]),
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("checkpoint", type=Path)
    options = parser.parse_args()
    output = Path("desktop/ai/detail/quick.json")
    wiring = generate(options.checkpoint)
    output.write_text(json.dumps(wiring, indent=2) + "\n", encoding="utf8", newline="\n")
    print(output, len(wiring["pieces"]), "tensors", wiring["sha256"])
