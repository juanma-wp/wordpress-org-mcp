# Protect `main`

Live branch protection is not changed by this repository. A maintainer with admin rights can apply the policy below.

Required status checks match the job names in `.github/workflows/test.yml` and `.github/workflows/semgrep.yml`:

- `test (18.x)`
- `test (20.x)`
- `test (22.x)`
- `gitleaks`
- `audit`
- `Semgrep security scan`

```bash
gh api \
  --method PUT \
  -H "Accept: application/vnd.github+json" \
  /repos/juanma-wp/wordpress-org-mcp/branches/main/protection \
  --input - <<'EOF'
{
  "required_status_checks": {
    "strict": true,
    "contexts": [
      "test (18.x)",
      "test (20.x)",
      "test (22.x)",
      "gitleaks",
      "audit",
      "Semgrep security scan"
    ]
  },
  "enforce_admins": true,
  "required_pull_request_reviews": {
    "dismiss_stale_reviews": true,
    "require_code_owner_reviews": false,
    "required_approving_review_count": 1
  },
  "restrictions": null,
  "allow_force_pushes": false,
  "allow_deletions": false,
  "block_creations": false,
  "required_conversation_resolution": true
}
EOF
```

Do not run this command from CI. Apply it only when a maintainer intends to change live protection on `main`.
