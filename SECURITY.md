# Security Policy

## Supported versions

Security fixes are applied to the latest released minor version of `wordpress-org-mcp-server`.

## Reporting a vulnerability

Please report vulnerabilities privately through GitHub Security Advisories:

https://github.com/juanma-wp/wordpress-org-mcp/security/advisories/new

If that page is unavailable, open a private report with the repository maintainers. Do not file a public issue for an unpatched vulnerability.

Include:

- Affected version or commit
- Reproduction steps
- Impact
- Any suggested fix

You should receive an acknowledgement within 7 days.

## Security baseline

This project follows the rules in [AGENTS.md](AGENTS.md), including input validation, path confinement, WordPress.org download allowlisting, timeouts, size limits, and untrusted-content wrapping for third-party plugin text.

References:

- [MCP Security Best Practices](https://modelcontextprotocol.io/docs/2026-07-28/tutorials/security/security_best_practices)
- [OWASP MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html)
