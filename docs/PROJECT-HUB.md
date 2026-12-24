# EvacUp Project Hub (draft)

This is draft hub content. It is not deployed. The live `evacup.app` Coming Soon site is unchanged.

The hub is the public front door for the project. The web app stays at [https://app.evacup.app](https://app.evacup.app).

## Five hub links

1. **Open-source repository** — [https://github.com/ridgetopwalker/evacup](https://github.com/ridgetopwalker/evacup)
2. **Set up a public mirror** — run `evacup-mirror sync --upstream https://app.evacup.app/ --out ./public --root-pin <fingerprint>`. The command verifies the root chain, Trust Directory, revocations, and catalog, then copies signed packs. It needs no signing key. Draft page: [project-hub/mirror.html](project-hub/mirror.html)
3. **Apply for official peer / publisher status** — publishers prove domain control (`/.well-known/evacup-publisher.json`) and ask stewards to list a geo-scoped key. Draft page: [project-hub/publisher.html](project-hub/publisher.html)
4. **Web app** — [https://app.evacup.app](https://app.evacup.app)
5. **Submit evacuation points** — later intake for review. Submissions never publish themselves. Draft page: [project-hub/submit.html](project-hub/submit.html)

Draft static pages live under `docs/project-hub/` and are not part of the deployed web app.
