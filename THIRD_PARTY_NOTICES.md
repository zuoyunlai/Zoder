# Third-Party Notices

Zoder itself is licensed under the MIT License; see [LICENSE](LICENSE).

## Bundled agent engine

Release installers bundle a patched build of the goose CLI
(https://github.com/aaif-goose/goose, tag `v1.62.0`) as
`zoder-engine-x86_64-pc-windows-msvc.exe`.

- License: Apache License 2.0
- License text: [licenses/goose-LICENSE](licenses/goose-LICENSE)
- Local patches applied to the upstream source are listed in
  [patches/goose](patches/goose).

## Frontend and Rust dependencies

The UI and desktop shell link third-party npm and Rust crates. Release
installers include `licenses/THIRD_PARTY_NOTICES.generated.md`, generated with
`python -I scripts/generate-notices.py` from the npm lockfile and Cargo
metadata, with duplicate license texts collapsed by content hash. Rust 直接依赖包含 `toml`（MIT OR Apache-2.0），条目已包含在生成文件中。
