# Shallot project

Pre-land check: `bun check && bun run test && bunx playwright test`.

Explore this project's entry, plugins and checks first; reuse its setup.

- Learn the API from the installed package, not memory. `bunx shallot create --help` lists the examples in `node_modules/@dylanebert/shallot/examples/`; start from the nearest one, its implementation and its checks, then the JSDoc in `node_modules/@dylanebert/shallot/src/` for the APIs it uses.
- Check your work as that example's checks do, with the cheapest evidence that answers: state, then a captured frame, then the browser.
- While you iterate, run only the check that answers your change: `bun test ./<file>` or `bunx playwright test <file>`. Before you finish, run the pre-land check once; CI, `.github/workflows/test.yml`, runs the same tiers on Ubuntu.
- Every Bun check here is a `*.node.ts` file, which plain `bun test` does not find; `bun run test` passes them by path
- Do not run `shallot publish` here: it would make a second page and server. The page at https://dylanebert.com/shallot/multiplayer/ is built by [shallot-site](https://github.com/dylanebert/shallot-site) from a pinned commit, and its server is the Fly app `shallot-cubes`, which costs money while it runs. Deploying, resizing or deleting it is the maintainer's word
- Tests and checks never connect to `shallot-cubes.fly.dev`
