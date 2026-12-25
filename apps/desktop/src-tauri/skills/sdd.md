---
name: sdd
description: 当执行多任务实现计划，或需要在上下文压缩后恢复任务状态时使用。
---

在项目根目录维护 `.zoder/sdd/ledger.json`，作为跨轮次、跨压缩的任务账本。

格式：

```json
{
  "version": 1,
  "plan": "计划名称",
  "updatedAt": "ISO 时间",
  "tasks": [
    {
      "id": "1",
      "title": "任务标题",
      "status": "pending|in_progress|done|blocked",
      "base": "起始 commit",
      "head": "结束 commit",
      "review": "pending|clean|issues",
      "brief": ".zoder/sdd/tasks/<id>.brief.md",
      "notes": "简短说明"
    }
  ]
}
```

规则：

- 开始计划时创建账本，按执行顺序列出任务。
- 每完成一个任务，更新 status、base/head commit、review 和 notes。
- 开始新一轮或上下文被压缩后，先读账本，跳过已完成任务，只继续未完成或阻塞任务。
- 一次只改一个任务的状态；账本只写 JSON，不要添加额外说明。

## 任务简报

开始一个任务前，把该任务写成 `.zoder/sdd/tasks/<id>.brief.md`：目标、涉及文件、
接口/类型、验收标准、验证命令。派发实现者时只给这个文件路径，不粘贴整份计划；
账本任务加上 `"brief": ".zoder/sdd/tasks/<id>.brief.md"`。

## 审查包

实现完成后，把 `base` / `head` commit 写进账本任务；在 Zoder 的任务账本里点
“生成审查包”，应用会写出 `.zoder/sdd/reviews/<id>.review.md`。审查者只读该文件，
不要把 diff 贴回主上下文。审查结论写入账本 `review` 字段。
