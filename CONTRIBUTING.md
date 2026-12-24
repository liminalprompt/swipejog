# Contributing

Bug reports and small fixes are welcome. For anything bigger, open an issue first so we can agree on the approach.

## Never share personal files

Do not attach or commit clips, export zips, `memories_history.json`, or screenshots that show a private library. This goes for issues and pull requests too. Made-up test files are fine. The tests build their own.

If an export will not import, these details help and are safe to share:

- your browser and its version
- the message shown on `/admin`
- the video's width, height and format, but not the video

## Make a change

You need Node 22 or newer. Copy `.dev.vars.example` to `.dev.vars` and set a password of 12 or more characters. Then run the site on your computer:

```bash
npm install
```

```bash
npm run dev
```

It uses local storage, so it does not touch your Cloudflare account. Before you open a pull request, run:

```bash
npm test
```

Please keep these as they are:

- No runtime dependencies, and nothing loaded from other sites.
- Libraries start private. If a setting is missing or damaged, the library stays private.
- Location tags are blanked before upload.

## Report a security problem

Do not open a public issue. Use **Report a vulnerability** on the repository's **Security** tab.
