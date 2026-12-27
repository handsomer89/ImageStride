# ImageStride desktop RAW decoder

The RAW worker loads the unmodified WebAssembly build supplied by
[@colorhythm/libraw-wasm 1.1.1](https://www.npmjs.com/package/@colorhythm/libraw-wasm/v/1.1.1).
The following components retain their own licenses. The ImageStride license
does not replace these licenses or restrict their original grants.

- [LibRaw 0.22.1](https://github.com/LibRaw/LibRaw/tree/b860248a89d9082b8e0a1e202e516f46af9adb29)
  is distributed here under [CDDL 1.0](LICENSE.CDDL). See [COPYRIGHT](COPYRIGHT)
  for the upstream notice and included third-party components.
- [TypeScript and WebAssembly bindings](https://github.com/colorhythm/libraw-wasm/tree/9b0f59a5e0f6d3d12a8f6fa594015ef4f30a6e95)
  are distributed under the [MIT license](LICENSE.binding).
- [typed-cstruct 0.10.2](https://www.npmjs.com/package/typed-cstruct/v/0.10.2)
  is distributed under the [MIT license](LICENSE.typed-cstruct).

## Obtaining the corresponding source

The links above point to the source used to produce the bundled build. To
check out the binding sources with the matching LibRaw submodule, run

```sh
git clone https://github.com/colorhythm/libraw-wasm.git
cd libraw-wasm
git checkout 9b0f59a5e0f6d3d12a8f6fa594015ef4f30a6e95
git submodule update --init --recursive
```

The [LibRaw source archive](https://github.com/LibRaw/LibRaw/archive/b860248a89d9082b8e0a1e202e516f46af9adb29.tar.gz)
can also be obtained directly. The wrapper repository documents the
Emscripten toolchain and build steps. ImageStride does not patch LibRaw.

## Offline camera index

The [offline index](../../public/help/cameras.js) is generated with
`node scripts/raw-cameras.mjs` from this build's `LibRaw.cameraList()`.
The [camera table](https://github.com/LibRaw/LibRaw/blob/b860248a89d9082b8e0a1e202e516f46af9adb29/src/tables/cameralist.cpp)
is Copyright 2019-2025 LibRaw LLC. ImageStride contributors packaged that
table and the application's file picker extensions as a script, distributed
under the same [CDDL 1.0](LICENSE.CDDL). Upstream model names and caveats
are preserved. The table records decoder coverage, not app-level testing.
