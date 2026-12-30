# Security policy

Please report suspected vulnerabilities privately. Do not publish a security
issue, group link, encryption secret, database credential, or access token
before maintainers have had time to coordinate a fix.

## Reporting

Use GitHub's private vulnerability reporting or Security Advisories for this
repository. Include:

- the affected version or commit;
- a minimal reproduction;
- the security boundary or trust assumption involved;
- expected and actual behavior;
- any relevant logs with secrets and group links removed.

Do not test against real groups or third-party instances without authorization.
Use a local instance and synthetic data whenever possible.

## Security scope

Reports are especially relevant for:

- browser key derivation or event encryption;
- group-link leakage;
- server-side plaintext exposure;
- authorization and anti-enumeration behavior;
- conflict or lifecycle transitions;
- offline or storage corruption handling;
- request limits and denial of service;
- PWA caching and cross-origin behavior;
- logging or operator metadata exposure.

General feature requests and unavailable third-party services should use the
normal issue tracker.
