# ImageStride 开发约定

- 主仓库为 [handsomer89/ImageStride](https://github.com/handsomer89/ImageStride)，默认分支为 `main`。开始工作时核对 `origin`、当前分支和本地改动，获取远端更新，保留已有工作。
- 以 [README](README.md) 区分已实现功能和规划。涉及编辑行为时同步更新[交互设计](docs/product.md)和[技术方案](docs/architecture.md)中受影响的部分。
- AI 推理在本机执行，原片保持只读。不要提交私人样片、用户项目、缓存、导出成片、凭据或未经核对的模型权重。
- 每个小阶段先在本地完成相应验收。检查暂存差异，只提交本阶段的代码、文档和必要资源，随后推送到主仓库并核对远端提交。若远端已有新提交，先同步并复验，避免强制覆盖。
