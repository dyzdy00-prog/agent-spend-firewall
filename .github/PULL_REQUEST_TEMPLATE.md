## What changed

<!-- One issue per pull request. Say it in the words of the person using the firewall. -->

## How it was checked

<!-- The test that was added, and how it fails when the product is broken on purpose. -->

## Not checked

<!-- What nobody looked at: a real phone, a real channel, a live seller. "Nothing" is an answer too. -->

- [ ] `npm run typecheck` and `npm test` pass
- [ ] `node scripts/build-site.mjs --check` passes if `src/console.html` changed
- [ ] No keys, tokens, `.env` or state files in the diff
- [ ] Anything the contracts do not say is written in `DECISIONS.md`

Closes #
