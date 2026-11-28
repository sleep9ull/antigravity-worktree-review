When working with multiple Git repositories or custom Git worktree paths in a session:

- When the user asks to inspect multi-repo or custom worktree git status, diffs, or GitHub PR status for the current session, call `open_worktree_review` and pass the active `conversation_id` (if known, e.g. from `$ANTIGRAVITY_CONVERSATION_ID` or session context) along with any custom `worktrees` paths created or modified in this conversation.
- When you create or switch to a Git worktree located outside the standard project workspace directories (for example via `git worktree add`), call `register_worktrees` with the new worktree directory path and `conversation_id` so the Worktree Review side panel tracks it immediately.
