# Application image compliance bundle

This directory describes the third-party material added by Systema Constructum to its pinned
Node/Debian base image. The image build generates `THIRD_PARTY_COMPLIANCE/npm-packages.json` from
the final, pruned `node_modules` tree. It recursively retains every publisher-supplied license,
notice, copying, and copyright artifact inside each installed package (nested `node_modules` trees
are inventoried as packages in their own right), inventories every embedded `package.json` and its
declared SPDX expression, retains reviewed fallbacks by content digest, and writes `FILES.sha256`.
The generated `.prisma` client is handled separately: every generated file is hash-bound, its
package manifest is included in the embedded-manifest inventory, and its native query engine must
be byte-identical to the engine in the reviewed `@prisma/engines` package. The build fails if the
exact package, publisher-legal-file, embedded-manifest, generated-artifact, declared-license,
lockfile-integrity, required-base-notice, or fallback roster changes.

The application does not import `next/image`, expose an intentional image-optimizer integration, or
import Sharp directly. Next nevertheless installs Sharp as an optional package. The build removes
that exact reviewed optional package set after compilation and refuses any remaining `sharp` or
`@img/sharp*` runtime package. `next.config.ts` also fixes `images.unoptimized` to `true`. This is
behavior-neutral for the reviewed application while avoiding redistribution of unused prebuilt
libvips objects whose npm archives omit their LGPL text and upstream third-party notices. Adding an
image-optimization call site requires a new dependency, functionality, and redistribution review;
the source-level feature gate makes that review fail closed during the image build.

Next 16.3.3 also embeds an `@vercel/og` 0.11.1 renderer, including executable JavaScript and WASM,
under MPL-2.0. The reviewed application has no `next/og`, `ImageResponse`, Open Graph image route,
or Twitter image route, and its built file traces do not select that renderer. The build verifies
the exact 12-file payload and its owning Next archive, then removes it before constructing the
runtime inventory. A source-level feature gate and final-image absence check prevent this deliberate
prune from silently becoming a broken application feature. Adding dynamic social-card generation
requires restoring the renderer with an exact corresponding-source distribution boundary.

The root `LICENSE` grants MIT rights only in Systema's first-party software. It does not relicense
dependencies or the base image. Node, npm, and Yarn notices are copied into the generated bundle;
Debian package copyright files remain available under `/usr/share/doc/*/copyright` in the image.
The package inventory records each npm integrity and repository where the publisher supplied one.
Because the complete image contains several license families, it deliberately carries no standard
OCI whole-image `org.opencontainers.image.licenses` claim. The scoped first-party-license and
third-party-compliance labels point to the exact in-image boundaries instead. This is compliance
evidence, not a warranty about third-party rights.
