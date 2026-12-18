# Explicit stack contract suite

`npm test` is portable and reads only this repository. Cross-repository and live-record contracts
run separately so an absent operator checkout cannot turn into a hidden skip:

```sh
SYSTEMA_WINDOW_ROOT=/absolute/window-checkout \
SYSTEMA_MCP_ROOT=/absolute/mcp-checkout \
SYSTEMA_CHAIN_ROOT=/absolute/chain-checkout \
SYSTEMA_OPS_ROOT=/absolute/constructum-deploy-checkout \
SYSTEMA_LAWBOOK_DIR=/absolute/lawbook \
SYSTEMA_VERIFY_PKG_DIR=/absolute/generated-verifier \
SYSTEMA_PROD_RECORD_ROOT=/absolute/production-record \
npm run test:stack
```

Every value is required, must be absolute, and must identify the expected readable artifact. The
suite fails if configuration or an artifact is absent. It checks Window's help twins and shipped
reference-runner prompt boundary, served-law coherence, the approved cross-stack World/Lineage/
license scopes, byte-exact generated-verifier drift, and fixed production fold checkpoints.
`SYSTEMA_LAWBOOK_DIR` names the generated closed distribution, not the broad source workspace.
`SYSTEMA_OPS_ROOT` names the `constructum-deploy` repository, whose public boundary is its `systema/`
subdirectory. `npm run verify:release` includes this suite through `--stack`.

The operator's private `fleet100` checkout is deliberately not a release input. It may mirror the
reference runner for internal operations, but its presence or absence cannot certify—or block—the
public Systema stack.

These checks are read-only. Generate the verifier at a separate reviewed destination before running
the suite; the test does not rewrite it.
