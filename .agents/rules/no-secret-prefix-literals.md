---
description: Never embed contiguous provider secret prefixes as string literals in safety guards or unit tests — GitHub Push Protection (GH013) rejects the push.
---

# No Contiguous Secret-Prefix Literals in Code or Tests

When writing safety guards, redactors, or unit tests that check for provider credentials (`sb_secret_`, `sbp_`, `sk_live_`, `sk_test_`, `re_`, `ghp_`, `github_pat_`, `AIza`, or realistic 3-segment JWTs):

- **Never write the full prefix + token shape as a single contiguous string literal.** GitHub Push Protection (`GH013`) blocks `git push` on any commit containing a matching literal, even in unit tests, forcing a history rewrite.
- **Construct test fixtures and pattern prefixes dynamically** at runtime (for example, `['sb', 'secret', 'fixture'].join('_')` or `const PREFIX = 'sb_' + 'secret_'`), keeping runtime behavior identical without matching static secret scanners.
