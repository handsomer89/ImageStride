"""Regenerate ONNX wiring, without weights, for ModelScope's retouching checkpoint.

Developer-only, with torch 2.11, onnx 1.19.1 and numpy. Run from the repository
root with a local, digest-verified file. The shipped app never uses Python.
Based on the published detection and gated inpainting U-Nets by Alibaba, Inc.
and its affiliates (Apache-2.0). The two heads are expressed as ONNX ops here.
"""

import argparse
import base64
import hashlib
import json
from pathlib import Path

import onnx
import torch
from onnx import TensorProto as T, helper as H, numpy_helper

SHA = "c9e1388b19d9334c90db08308c86de208f535920ee381ae8a9cb63484a78351a"


SMOOTH_SHA = "760d0c0b95c4e0a692165677fe2b82dbdf8fbbd4a3780ca966599c627b082993"


def wiring(repair, checkpoint, state, smoothing=False):
    side = 576 if repair else 768
    nodes = []
    tensors = [
        H.make_tensor("scales", T.FLOAT, [4], [1.0, 1.0, 2.0, 2.0]),
    ]
    slots = []
    for name, tensor in state.items():
        if name.endswith(".num_batches_tracked") or name.startswith("dsoutc"):
            continue
        if tensor.dtype != torch.float32:
            raise ValueError(name)
        init = numpy_helper.from_array(tensor.contiguous().numpy(), name)
        raw = init.raw_data
        marker = tensor.numel().to_bytes(8, "little") + raw[:64]
        pos = checkpoint.index(marker) + 8
        if checkpoint[pos:pos+len(raw)] != raw:
            raise ValueError(name)
        slots.append((init, pos, len(raw)))
        tensors.append(init)

    def op(kind, *inputs, out=None, **attributes):
        target = out or "s" + str(len(nodes))
        nodes.append(H.make_node(kind, list(inputs), [target], **attributes))
        return target

    def shape(name, channels):
        return H.make_tensor_value_info(name, T.FLOAT, [1, channels, side, side])

    def block(x, key, stride, activation=None, normalize=True):
        def convolution(prefix):
            inputs = [x, prefix + ".weight"]
            if prefix + ".bias" in state:
                inputs.append(prefix + ".bias")
            kernel = state[prefix + ".weight"].shape[-1]
            return op("Conv", *inputs, kernel_shape=[kernel, kernel],
                      strides=[stride, stride], pads=[kernel//2]*4)

        v = convolution(key if key == "dc_images_1" and not repair else key + ".conv")
        if normalize:
            params = [key + ".bn." + k for k in ("weight", "bias", "running_mean", "running_var")]
            v = op("BatchNormalization", v, *params, epsilon=1e-5)
        if activation == "relu":
            v = op("Relu", v)
        if activation == "leaky":
            v = op("LeakyRelu", v, alpha=.2)
        if repair:
            v = op("Mul", v, op("Sigmoid", convolution(key + ".gate")))
        return v

    if smoothing:
        side = 512

        def pair(x, label):
            for idx in (0, 3):
                k = f"{label}.conv.{idx}"
                v = op("Conv", x, k+".weight", k+".bias", kernel_shape=[3, 3], pads=[1]*4)
                bn = f"{label}.conv.{idx+1}"
                params = [bn+"."+s for s in ("weight", "bias", "running_mean", "running_var")]
                x = op("Relu", op("BatchNormalization", v, *params, epsilon=1e-5))
            return x

        inputs = [shape("input", 3)]
        stages = [pair("input", "inc.conv")]
        for step in range(1, 5):
            x = op("MaxPool", stages[-1], kernel_shape=[2, 2], strides=[2, 2])
            stages.append(pair(x, f"down{step}.mpconv.1"))
        x = stages[-1]
        for step in range(1, 5):
            x = op("Resize", x, "", "scales", mode="linear",
                   coordinate_transformation_mode="align_corners")
            x = pair(op("Concat", stages[-1-step], x, axis=1), f"up{step}.conv")
        x = op("Conv", x, "outc.conv.weight", "outc.conv.bias", kernel_shape=[1, 1])
        result = shape(op("Sigmoid", x, out="blend"), 3)
    elif repair:
        inputs = [shape("image", 3), shape("mask", 1)]
        tensors.append(H.make_tensor("one", T.FLOAT, [1], [1]))
        preserved = op("Mul", "image", "mask")
        layers = [op("Concat", preserved, "mask", axis=1)]
    else:
        inputs = [shape("input", 3)]
        layers = ["input"]

    if not smoothing:
        for i in range(1, 7):
            layers.append(block(layers[-1], f"ec_images_{i}", 2, "relu", i > 1))
        x = layers[-1]
        for i in range(6, 0, -1):
            x = op("Resize", x, "", "scales", mode="nearest",
                   coordinate_transformation_mode="asymmetric", nearest_mode="floor")
            x = op("Concat", x, layers[i-1], axis=1)
            x = block(x, f"dc_images_{i}", 1, "leaky" if i > 1 else None, i > 1)

        if repair:
            fill = op("Mul", op("Sub", "one", "mask"), op("Tanh", x))
            result = shape(op("Add", preserved, fill, out="restored"), 3)
        else:
            result = shape(op("Sigmoid", x, out="probability"), 1)
    graph = H.make_graph(nodes, "ImageStride", inputs, [result], initializer=tensors)
    model = H.make_model(graph, opset_imports=[H.make_opsetid("", 17)], ir_version=9)
    onnx.checker.check_model(model)
    blob = model.SerializeToString()

    # Retain protobuf headers and constant hyperparameters only. A fixed
    # checkpoint offset substitutes for every learned tensor, including biases.
    pieces = []
    cursor = 0
    for tensor, offset, count in slots:
        buf = tensor.SerializeToString()
        if not buf.endswith(tensor.raw_data):
            raise ValueError("Unsupported ONNX serializer")
        prefix_size = len(buf)-count
        start = blob.index(buf[:prefix_size], cursor) + prefix_size
        if blob[start:start+count] != checkpoint[offset:offset+count]:
            raise ValueError(tensor.name)
        pieces.append([base64.b64encode(blob[cursor:start]).decode(), offset, count])
        cursor = start+count
    if len(blob)-sum(p[2] for p in pieces) > 32000:
        raise ValueError("Unexpected embedded data")
    return dict(size=len(blob), sha256=hashlib.sha256(blob).hexdigest(),
                pieces=pieces, end=base64.b64encode(blob[cursor:]).decode())


if __name__ == "__main__":
    cli = argparse.ArgumentParser()
    cli.add_argument("checkpoint", type=Path)
    args = cli.parse_args()
    data = args.checkpoint.read_bytes()
    digest = hashlib.sha256(data).hexdigest()
    if digest not in (SHA, SMOOTH_SHA):
        raise ValueError("Unknown checkpoint")
    state = torch.load(args.checkpoint, weights_only=True, map_location="cpu")
    folder = Path("desktop/ai/abpn")
    folder.mkdir(parents=True, exist_ok=True)
    jobs = [("smooth", "generator")] if digest == SMOOTH_SHA else [
        ("detect", "detection_net"), ("repair", "inpainting_net")]
    for name, key in jobs:
        record = wiring(name == "repair", data, state[key], digest == SMOOTH_SHA)
        (folder / (name + ".json")).write_text(json.dumps(record, indent=2) + "\n", encoding="utf-8", newline="\n")
        print(name, len(record["pieces"]), record["size"], record["sha256"])
