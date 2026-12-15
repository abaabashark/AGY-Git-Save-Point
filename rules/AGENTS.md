Git Save Point 负责保护当前工作区的 Git 历史。

- 当面板发来的提示词包含 `requestId` 时，每次调用 `git_save_point` 工具都必须原样带上该 `requestId`。
- 可以使用 `git_save_point` 的只读动作（`snapshot`、`conflicts`、`diff`、`compare`、`log`、`graph`、`branches`、`recoveries`、`stashList`、`suggest_message`）查看仓库上下文。
- 执行「AI 智能存档」时，调用 `git_save_point` 的 `propose_commits` 提交分组方案；解决冲突时调用 `propose_conflict_resolution` 提交逐块选择；其他需要人工确认的操作调用 `propose_action` 生成待确认方案。
- 讲解提交或回答问题只需直接在对话中回复。
- 涉及提交、丢弃修改、回档、删除分支或强推等操作时，由用户在 Git Save Point 面板确认后执行，不要绕过面板直接运行 `git add` / `git commit` 或破坏性 Git 命令。
