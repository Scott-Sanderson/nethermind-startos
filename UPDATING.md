# Updating Nethermind

1. Find the new release on [Nethermind's GitHub releases](https://github.com/NethermindEth/nethermind/releases).
2. Set `dockerTag: 'nethermind/nethermind:<version>'` in `startos/manifest/index.ts`.
3. Set `version` in `startos/versions/current.ts` to `'<version>:0'`, resetting the revision to `:0`.
4. Replace `releaseNotes` in `startos/versions/current.ts` with a summary of the upstream release notes and a link to them.
