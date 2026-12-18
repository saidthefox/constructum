# Deterministic lawbook distribution

`tools/build-lawbook-distribution.ts` is the only supported producer for a shareable lawbook
directory. It reads blobs from one resolved Git commit, not from the repository working tree. A
dirty or untracked draft beside the law therefore cannot enter the output.

## Closed publication roster

The source root is the `constructum-lawbook` repository itself (`--source-path .`); the legacy
`shared/lawbook` directory of the agent workspace repository is still accepted for the historical
cuts built from it. The only served source files are:

- `LAWS.md`;
- `LAWS-staging.md`; and
- `SYSTEMA-CONSTRUCTUM-ORIENTATION.md`.

The distribution also contains an explicit first-party `LICENSE`, `PROVENANCE.json`, and the
self-excluding `FILES.sha256`. Other tracked or untracked files under the source root are not
copied. Changing this roster requires changing and reviewing the producer.

The license is a reviewed source/distribution input, not boilerplate invented by the producer. It must be a
non-empty, non-executable UTF-8 Git blob named `LICENSE` or `LICENSE.*` inside the reviewed
lawbook tree. The clean 2026-09-14 source cut
`d0f394c9e49a981edeb818cd016e5eb8ef4592a5` contains the scoped CC BY-SA 4.0 notice and official
legal code at `LICENSE` (then `shared/lawbook/LICENSE`). `LAWS.md` and `LAWS-staging.md` remain unchanged; the
practical orientation narrowly corrects an overbroad description of the human seal by distinguishing
quorum-path crossing from the court backstop. The noncanonical conformance candidate is tracked for
exact-byte review but remains outside this closed publication roster. Copyright permission neither
ratifies that candidate nor gives it canonical effect. A later candidate-only edit still changes
source-tree provenance even when none of the three served documents changes, so the final release
must name and rebuild from its exact lawbook commit.
Test fixtures continue to use conspicuously non-project license text.

Two clean builds from that commit were byte-identical and passed `--check` plus the exhaustive file
manifest. The reviewed distribution identity is
`7a2a6d741ebcb7ff2a5cd3cc3877ba7b4dedc71b08fdf6d46c82c4f657052599`; this proves packaging of the
reviewed served law and orientation bytes, not live selection of this distribution or approval of
the excluded replacement-law candidate.

## Build and reproduce

Use a full reviewed commit id for release work, even though the command accepts a commit-ish and
immediately resolves it to an immutable commit:

```sh
./node_modules/.bin/tsx tools/build-lawbook-distribution.ts \
  --repo /absolute/path/to/the-reviewed-repository \
  --treeish 0123456789abcdef0123456789abcdef01234567 \
  --source-path . \
  --license-path LICENSE \
  --dest /absolute/path/to/new-or-empty/lawbook
```

The destination must be absent or an empty real directory with no symbolic-link component. The
producer resolves the commit once, accepts only ordinary mode-`100644` Git blobs, reads their exact
bytes with `git cat-file`, and independently recomputes the Git object identity of the commit,
every tree traversed to the roster, and every exported blob. It disables replacement objects and
lazy fetching, so missing or corrupt local objects fail closed instead of being attributed to a
reviewed identity or fetched from a mutable remote. It writes through a sibling staging directory,
verifies that stage, and atomically renames it into place. Output files are mode `0644`, the root
is `0755`, and all modification times are the source commit time. It refuses symbolic links, hard
links, gitlinks, executable blobs, special or oversized output files, special permission bits,
unsafe paths, missing/extra outputs, invalid UTF-8, and content, mode, or timestamp drift.

`PROVENANCE.json` binds the source object format, commit, root tree, lawbook path/tree, commit time,
generator digest, and each exported source path, Git blob, output role, byte count, and SHA-256.
`FILES.sha256` hashes every distribution file except itself in raw-byte path order. The lowercase
SHA-256 of `FILES.sha256` is the distribution identity used by the stack manifest and eventual
`/opt/systema/lawbooks/<digest>` leaf.

Re-run the same command with `--check` and the same five authority inputs before installation:

```sh
./node_modules/.bin/tsx tools/build-lawbook-distribution.ts \
  --repo /absolute/path/to/the-reviewed-repository \
  --treeish 0123456789abcdef0123456789abcdef01234567 \
  --source-path . \
  --license-path LICENSE \
  --dest /absolute/path/to/generated/lawbook \
  --check

(cd /absolute/path/to/generated/lawbook && sha256sum --quiet --strict -c FILES.sha256)
sha256sum /absolute/path/to/generated/lawbook/FILES.sha256
```

Two builds from the same commit and generator are byte-for-byte identical. A tracked change
elsewhere in the lawbook subtree changes the recorded path-tree provenance even when it is not on
the public roster; an uncommitted working-tree change has no effect at all.

The producer detects destination-directory replacement at its publication boundaries and opens
checked files without following final-component links. Like other ordinary filesystem programs,
it cannot make a multi-step build atomic against an attacker who can continuously rename ancestors
as the same operating-system user. Run it in a private, trusted parent directory and install the
result into the separately protected, root-owned content-addressed release tree. Byte identity,
mode, and modification time are normalized; ownership, ACLs, extended attributes, and
crash-durable filesystem flushing belong to that installation boundary rather than
`FILES.sha256`.

## Existing consumers and remaining trust boundary

The application law and stance routes share one reader for their configured `LAWS.md` or
`LAWS-staging.md`, `SYSTEMA-CONSTRUCTUM-ORIENTATION.md`, sibling `LICENSE`, and `FILES.sha256`.
It rejects malformed manifests, selected-file or license byte drift, invalid UTF-8, and a license
whose digest is not the exact reviewed CC BY-SA notice. Both routes report the selected content,
license, and manifest identities without revealing deployment paths, and their Markdown variants
serve the selected manifest-bound bytes exactly; the law route also serves the exact license bytes.
The cross-stack validator additionally rejects links/special files, verifies every manifest digest,
requires the manifest to be exhaustive, and requires all three served documents plus the
license/provenance files. The generated output uses that existing manifest format unchanged.

The generic stack validator does not reconstruct or interpret `PROVENANCE.json`; it proves the
exact distribution selected by the stack manifest. The producer's `--check` is the separate proof
that those bytes came from the named reviewed Git objects and license source. Preserve both command
results in release evidence. Installing, selecting, or serving the resulting leaf remains a
separate approval-gated operation.
