"""Offline extraction of ImageStride's fixed source archive and binary wheels."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import stat
import sys
import tarfile
import zipfile


def segments(name):
    parts = name.rstrip("/").split("/")
    if "\\" in name or "\0" in name or any(part in ("", ".", "..") for part in parts):
        raise ValueError("unsafe path")
    return parts


def main():
    config = json.load(sys.stdin)
    budget = config["budget"]
    root = Path.cwd().resolve()
    modules = root / "python/lib/python3.12/site-packages"
    os.umask(0o077)

    def write(base, parts, length, source, executable=False):
        nonlocal budget
        budget -= length
        if not parts or length < 0 or budget < 0:
            raise ValueError("archive size")
        target = base.joinpath(*parts)
        target.parent.mkdir(parents=True, exist_ok=True)
        if target.parent.resolve() != target.parent:
            raise ValueError("redirected destination")
        with source, target.open("xb") as out:
            shutil.copyfileobj(source, out, 1024 * 1024)
            if out.tell() != length:
                raise ValueError("truncated entry")
        if executable:
            target.chmod(0o700)

    total = sum(row[1] for row in config["files"])
    received = 0
    for i, (name, size, digest) in enumerate(config["files"]):
        with os.fdopen(os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as stream:
            info = os.fstat(stream.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size != size:
                raise ValueError("invalid file")
            if hashlib.file_digest(stream, "sha256").hexdigest() != digest:
                raise ValueError("invalid digest")
            stream.seek(0)
            if i == 0:
                with tarfile.open(fileobj=stream, mode="r:gz") as archive:
                    for item in archive:
                        parts = segments(item.name)
                        if parts[0] != "ComfyUI-0.50.0":
                            raise ValueError("unexpected source")
                        if item.isdir() or parts[1] in ("custom_nodes", ".github", ".ci", "tests", "tests-unit"):
                            continue
                        if not item.isreg():
                            raise ValueError("tar link or device")
                        write(root / "ComfyUI", parts[1:], item.size, archive.extractfile(item))
            else:
                # Only importable wheel payloads. Do not install entry points,
                # launchers, build hooks or global .data paths.
                with zipfile.ZipFile(stream) as wheel:
                    for item in wheel.infolist():
                        parts = segments(item.filename)
                        if item.is_dir():
                            continue
                        mode = item.external_attr >> 16
                        if stat.S_IFMT(mode) not in (0, stat.S_IFREG):
                            raise ValueError("wheel link or device")
                        if parts[0].endswith(".data"):
                            if parts[1] not in ("purelib", "platlib"):
                                continue
                            parts = parts[2:]
                        write(modules, parts, item.file_size, wheel.open(item), bool(mode & 0o111))
        received += size
        print(received * 100 // total)


if __name__ == "__main__":
    main()
