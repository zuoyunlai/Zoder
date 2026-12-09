# 图片预览性能基准（2026-12-09）

- 目的：验证 20 MB 级图片的预览管线不阻塞窗口，首屏预算可接受。
- 变更：`image_preview.rs` 新增 release 基准；`workspace.rs` 增加全局单解码槽位。
- 范围：Rust 侧解码 + 缩放 + 编码 + base64；不含磁盘读取与 WebView 绘制。

## 结果

命令：

```powershell
cargo test --release --manifest-path apps/desktop/src-tauri/Cargo.toml image_preview::tests::benchmark_20mb -- --ignored --nocapture
```

输入：5472×3648（约 20 MP）噪声 JPEG，**36.5 MB**（刻意大于 20 MB 验收值），缩放最长边 1600。

本机 release 结果：

- 管线耗时 **493 ms**（`benchmark_20mb_image_pipeline` 断言 < 1 s）
- 输出 data URL 1,008,571 字符（约 1 MB）
- 原始输出：`jpeg_bytes=36513574`，`pipeline=492.6671ms`

## 快速切换与内存

- UI 每次预览带 `requestId`，切换文件时调用 `cancel_workspace_read`；读取按 64 KB 分块检查取消。
- 解码在独立线程执行；新增全局单解码槽位，排队中的已取消请求在开始解码前退出，峰值内存接近一张解码图而不是 N 张。
- 结果缓存 32 MB LRU，按字节淘汰。
- 相关测试：`cancelled_image_read_stops_before_rendering`、`preview_cancel_registry_sets_the_flag_and_cleans_up`、`image_cache` 的 LRU 用例。

## 未覆盖

- WebView 首帧绘制时间与进程内存未自动测量。建议在应用中连续切换 10 张 20 MB 图片，观察任务管理器内存是否回落到基线。
- `image` crate 的解码本身不可中断：取消只保证调用方立即返回、不写缓存；后台线程会跑完当前解码。单槽位保证同一时刻最多一个解码。

## 结论

后端预算满足 20 MB 首屏 < 1 s；快速切换的峰值内存被单槽位与缓存上限约束。真实窗口绘制与内存回落待手动复核。
