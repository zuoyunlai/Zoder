# goose fork patches

本目录保存针对 `aaif-goose/goose` tag `v1.61.1`（commit `66a0e6c`）的补丁。

## 使用

```powershell
powershell -File scripts/build-goose.ps1
```

脚本会：

1. 确保 `.build/goose` 存在并重置到 tag；
2. 按文件名顺序应用本目录的 `*.patch`；
3. 用 `RUSTUP_TOOLCHAIN=stable` 构建 `goose-cli`；
4. 原子替换桌面端 sidecar。

只应用补丁、不构建：

```powershell
powershell -File scripts/build-goose.ps1 -SkipBuild -SkipCopy
```

## 添加补丁

1. 在 `.build/goose` 中修改代码；
2. `git -C .build/goose diff > patches/goose/000N-name.patch`；
3. 在干净 tag 上验证脚本可重复应用；
4. 提交补丁文件，不要提交 `.build/goose`。

补丁必须保持上游 Apache-2.0 许可与版权声明；不要引入与发行版品牌相关的内容。
