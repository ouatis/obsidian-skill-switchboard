# Security Policy

## Supported versions

Security fixes are targeted at the latest tagged release and `main`.

## Reporting a vulnerability

Please report suspected vulnerabilities privately through GitHub:

https://github.com/ouatis/obsidian-skill-switchboard/security/advisories/new

Include the affected version, a minimal reproduction, the expected impact, and the operating system and runtime adapters involved. Do not open a public issue for an unpatched vulnerability.

## Scope

Skill Switchboard reads and writes local directories, so reports are especially important for path traversal, symlink or junction escapes, overwrites or deletions outside configured targets, snapshot or rollback failures, consent bypasses, and accidental persistence of machine-local paths through Obsidian Sync.
