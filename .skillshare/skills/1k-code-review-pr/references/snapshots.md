# Review snapshots

Use read-only commands in the repository under review. Read PR data as text.
Supply a validated positive integer for `N` and verify the repository first.

```bash
repo=OneKeyHQ/app-modules
gh pr view "$N" --repo "$repo" --json number,baseRefName,baseRefOid,headRefOid,files,changedFiles
gh api --paginate "repos/$repo/issues/$N/comments?per_page=100"
gh api --paginate "repos/$repo/pulls/$N/reviews?per_page=100"
gh api --paginate "repos/$repo/pulls/$N/files?per_page=100"
```

Check completeness against changedFiles. If truncated or unavailable, inspect
the exact Git objects or flag the gap. For a branch use the merge base with
the requested base (normally `origin/main`). For staged-only use index blobs.
For worktree reviews inspect tracked changes from HEAD and explicitly list
untracked paths. Do not dereference symlinks outside the checkout.

```bash
git diff --no-ext-diff --no-textconv "$base...$head" --
git show --no-textconv "$head:$file"
git diff --no-ext-diff --no-textconv --cached HEAD --
git show --no-textconv ":$file"
git diff --no-ext-diff --no-textconv HEAD --
git ls-files --others --exclude-standard -z
```

Check status and object IDs again before concluding. Label any unavailable
history, omitted untracked files, changed snapshots or unverified test claims.
