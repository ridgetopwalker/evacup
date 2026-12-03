# Contributing

Use Node and npm as described in the [README](README.md). Before submitting a change, run `npm run typecheck`, `npm test`, and `npm run build`. Keep shared core code compatible with both Node and browsers, and keep tests offline. Use synthetic fixtures and avoid including private locations or personal data in issues or pull requests.

For each rule-table change, provide an official source and link it through a citation ID in [RULES.md](docs/RULES.md). Add or update at least one [golden vector](fixtures/README.md) per affected row and cover any changed precedence or failure behavior in tests. Describe the safety effect in the pull request so reviewers can replay it.

Sign off each contribution under the Developer Certificate of Origin. Use `git commit -s` to add the `Signed-off-by` trailer when you commit. [Developer Certificate of Origin](https://developercertificate.org/)

Report safety-rule errors and vulnerabilities privately using the [security policy](SECURITY.md).
