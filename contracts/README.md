# Forge proof library

The Solidity contracts, Foundry project, deployment scripts and ceremony documents moved to
their own repository, `constructum-contracts` (developed privately as `systema-contracts`), split from this directory with its history on 2026-09-25. Deployment addresses and the
V3 ceremony are documented there.

This directory keeps only `tools/forge-v3-proof.mjs` and its test: the keyless, deterministic
proof library the application witness imports, which the release image (`Dockerfile`), the
release seal and the Mac witness install copy from this exact path. It is application code
under the repository [MIT License](../LICENSE).
