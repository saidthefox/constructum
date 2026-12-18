#!/usr/bin/env bash
# Structural half of the cross-repository release-manifest contract. The Docker release validator
# additionally proves each clean Git candidate, image/environment binding, distribution, and ops
# file hash before an operator presents these exact bytes to install-release.sh.

systema_stack_error() {
  printf 'BLOCKED: %s\n' "$*" >&2
  return 1
}

systema_validate_stack_manifest() {
  local manifest=${1:?stack release manifest is required}
  [ -f "$manifest" ] && [ ! -L "$manifest" ] && [ -r "$manifest" ] \
    || systema_stack_error "stack release manifest is absent, unreadable, or linked" || return 1

  jq -se 'length == 1' "$manifest" >/dev/null \
    || systema_stack_error "stack release manifest must contain exactly one JSON document" || return 1

  jq -e '
    def exact_keys($wanted): (keys | sort) == ($wanted | sort);
    def sha256: type == "string" and test("^[0-9a-f]{64}$");
    def git_commit: type == "string" and test("^[0-9a-f]{40}$");
    def safe_nonnegative_integer:
      type == "number" and floor == . and . >= 0 and . <= 9007199254740991;
    def safe_positive_integer: safe_nonnegative_integer and . >= 1;
    def repository:
      type == "string" and
      test("^[a-z0-9]+([._-][a-z0-9]+)*(:[0-9]{1,5})?(/[a-z0-9]+([._-][a-z0-9]+)*)+$");
    def image:
      exact_keys(["repository", "digest"]) and (.repository | repository) and
      (.digest | type == "string" and test("^sha256:[0-9a-f]{64}$"));
    def image_tiers($scope):
      if $scope == "production" then
        exact_keys(["production"]) and (.production | image)
      else
        exact_keys(["production", "staging"]) and
        (.production | image) and (.staging | image)
      end;
    def component($scope):
      exact_keys(["gitCommit", "images"]) and (.gitCommit | git_commit) and
      (.images | image_tiers($scope));
    def constructum_component($scope):
      exact_keys(["gitCommit", "release", "images"]) and
      (.gitCommit | git_commit) and
      (.release | exact_keys(["releaseId", "imageSourceManifestSha256"])) and
      (.release.releaseId | sha256) and
      (.release.imageSourceManifestSha256 | sha256) and
      (.images | image_tiers($scope));
    def https_origin: type == "string" and test("^https://[^/@[:space:]]+$");
    def record_cut:
      exact_keys(["genesisHash", "head", "stateHashV", "stateHash"]) and
      (.genesisHash | sha256) and
      (.head | exact_keys(["seq", "hash"])) and
      (.head.seq | safe_nonnegative_integer) and
      (.head.hash | sha256) and
      .stateHashV == 2 and
      (.stateHash | sha256);
    def ruleset_authorization:
      exact_keys([
        "evidenceSha256", "recordCut", "profile", "legacyFallbackSha256",
        "legacyUnboundDecisions", "firstPolicySeq", "nextCommand"
      ]) and
      (.evidenceSha256 | sha256) and
      (.recordCut | record_cut) and
      .profile == "systema.protocol-v2-ruleset-authorization.v1" and
      (.legacyFallbackSha256 | sha256) and
      (.legacyUnboundDecisions | safe_nonnegative_integer) and
      .legacyUnboundDecisions <= (.recordCut.head.seq + 1) and
      (.nextCommand | exact_keys(["rulesetSha256", "source"])) and
      (.nextCommand.rulesetSha256 | sha256) and
      (.nextCommand.source == "legacy-fallback" or
        .nextCommand.source == "recorded-dial") and
      (if .nextCommand.source == "legacy-fallback" then
         .firstPolicySeq == null and
         .nextCommand.rulesetSha256 == .legacyFallbackSha256
       else
         (.firstPolicySeq | safe_positive_integer) and
         .firstPolicySeq <= .recordCut.head.seq
       end);

    . as $root |
    exact_keys(["schema", "scope", "components", "verifier", "lawbook", "rulesets", "ops", "tiers"]) and
    (.schema == "systema.stack-release.v2") and
    (.scope == "production" or .scope == "both") and
    .scope as $scope |
    (.components | exact_keys(["constructum", "postgres", "window", "mcp", "chain"])) and
    ($root.components.constructum | constructum_component($scope)) and
    all(["postgres", "window", "mcp", "chain"][]; $root.components[.] | component($scope)) and
    (.verifier | exact_keys(["distributionManifestSha256", "installPath"])) and
    (.verifier.distributionManifestSha256 | sha256) and
    (.verifier.installPath == ("/opt/systema/verifiers/" + .verifier.distributionManifestSha256)) and
    (.lawbook | exact_keys(["filesManifestSha256", "installPath"])) and
    (.lawbook.filesManifestSha256 | sha256) and
    (.lawbook.installPath == ("/opt/systema/lawbooks/" + .lawbook.filesManifestSha256)) and
    (.rulesets | exact_keys(["packagedCandidateSha256", "requiredRetainedSha256"])) and
    (.rulesets.packagedCandidateSha256 | sha256) and
    (.rulesets.requiredRetainedSha256 | type == "array") and
    (.rulesets.requiredRetainedSha256 | length >= 1 and length <= 128) and
    all(.rulesets.requiredRetainedSha256[]; sha256) and
    (.rulesets.requiredRetainedSha256 ==
      (.rulesets.requiredRetainedSha256 | sort | unique)) and
    (.ops | exact_keys(["gitCommit", "topology", "fileHashes"])) and
    (.ops.gitCommit | git_commit) and
    (.components.postgres.gitCommit == .ops.gitCommit) and
    (.ops.topology | exact_keys([
      "contract", "releaseRoot", "lawbookRoot", "verifierRoot", "stateRoot",
      "recoveryRoot", "configurationRoot"
    ])) and
    (.ops.topology == {
      contract:"systema.host-paths.v2", releaseRoot:"/opt/systema/releases",
      lawbookRoot:"/opt/systema/lawbooks", verifierRoot:"/opt/systema/verifiers",
      stateRoot:"/var/lib/systema", recoveryRoot:"/var/backups/systema/recovery",
      configurationRoot:"/etc/systema"
    }) and
    (.ops.fileHashes |
      (if $scope == "production" then
        exact_keys([
          "productionComposeSha256", "productionEnvironmentTemplateSha256",
          "productionComposeRunnerSha256", "manifestSchemaSha256",
          "manifestValidatorSha256", "manifestGeneratorSha256",
          "hostPathMigrationSha256"
        ])
      else
        exact_keys([
          "productionComposeSha256", "productionEnvironmentTemplateSha256",
          "productionComposeRunnerSha256", "composeSha256", "environmentTemplateSha256",
          "standaloneValidatorSha256", "manifestSchemaSha256",
          "manifestValidatorSha256", "manifestGeneratorSha256",
          "hostPathMigrationSha256"
        ])
      end) and all(.[]; sha256)) and
    (.tiers | exact_keys(if $scope == "production" then ["production"] else ["production", "staging"] end)) and
    (.tiers.production | exact_keys([
      "environment", "profile", "issuer", "publicOrigin", "recordRoot",
      "publicSelector", "witnessSelector", "rulesetAuthorization"
    ])) and
    (.tiers.production.environment == "production") and
    (.tiers.production.profile == "production") and
    (.tiers.production.issuer == "systema") and
    (.tiers.production.publicOrigin | https_origin) and
    (.tiers.production.recordRoot == "/var/lib/systema/records/prod") and
    (.tiers.production.publicSelector == "/var/lib/systema/public/prod") and
    (.tiers.production.witnessSelector == "/var/lib/systema/witness/prod") and
    (.tiers.production.rulesetAuthorization | ruleset_authorization) and
    (if $scope == "both" then
      (.tiers.staging | exact_keys([
        "environment", "profile", "issuer", "publicOrigin", "recordRoot",
        "publicSelector", "witnessSelector", "rulesetAuthorization"
      ])) and
      (.tiers.staging.environment == "staging") and
      (.tiers.staging.profile == "staging") and
      (.tiers.staging.issuer == "systema-test") and
      (.tiers.staging.publicOrigin | https_origin) and
      (.tiers.staging.recordRoot == "/var/lib/systema/records/staging") and
      (.tiers.staging.publicSelector == "/var/lib/systema/public/staging") and
      (.tiers.staging.witnessSelector == "/var/lib/systema/witness/staging") and
      (.tiers.staging.rulesetAuthorization | ruleset_authorization) and
      (.tiers.production.publicOrigin != .tiers.staging.publicOrigin)
    else true end) and
    (.rulesets.requiredRetainedSha256 == ([
      .rulesets.packagedCandidateSha256,
      .tiers.production.rulesetAuthorization.legacyFallbackSha256,
      .tiers.production.rulesetAuthorization.nextCommand.rulesetSha256
    ] + (if $scope == "both" then [
      .tiers.staging.rulesetAuthorization.legacyFallbackSha256,
      .tiers.staging.rulesetAuthorization.nextCommand.rulesetSha256
    ] else [] end) | unique | sort))
  ' "$manifest" >/dev/null \
    || systema_stack_error "stack release manifest violates the v2 schema, scope, or fixed topology" || return 1

  if jq -e '[.. | strings | select(
      contains("REPLACE_") or contains("example.invalid") or
      test("(^|[^0-9a-f])0{40}([^0-9a-f]|$)") or
      test("(^|[^0-9a-f])0{64}([^0-9a-f]|$)"))] | length > 0' \
      "$manifest" >/dev/null; then
    systema_stack_error "stack release manifest contains an example, placeholder, or zero identity"
    return 1
  fi
}

systema_stack_manifest_scope() {
  local manifest=${1:?stack release manifest is required}
  jq -er '.scope | select(. == "production" or . == "both")' "$manifest" \
    || systema_stack_error "stack release manifest has no supported scope"
}

systema_stack_expected_install_roster() {
  local manifest=${1:?stack release manifest is required}
  local scope
  scope=$(systema_stack_manifest_scope "$manifest") || return 1
  case "$scope" in
    production)
      printf '%s\n' production-ruleset-authorization-evidence.json stack-release-manifest.json
      ;;
    both)
      printf '%s\n' production-ruleset-authorization-evidence.json \
        stack-release-manifest.json staging-ruleset-authorization-evidence.json
      ;;
    *)
      systema_stack_error "stack release manifest has no supported install roster"
      return 1
      ;;
  esac
}

systema_validate_stack_constructum_release() {
  local manifest=${1:?stack release manifest is required}
  local release_id=${2:?Constructum release id is required}
  local image_source_sha256=${3:?Constructum image-source digest is required}
  local git_commit=${4:?Constructum Git commit is required}
  [[ "$release_id" =~ ^[0-9a-f]{64}$ && "$image_source_sha256" =~ ^[0-9a-f]{64}$ &&
     "$git_commit" =~ ^[0-9a-f]{40}$ ]] \
    || systema_stack_error "Constructum source release identity is malformed" || return 1
  jq -e --arg releaseId "$release_id" --arg imageSource "$image_source_sha256" \
    --arg gitCommit "$git_commit" '
    .components.constructum.gitCommit == $gitCommit and
    .components.constructum.release == {
      releaseId: $releaseId,
      imageSourceManifestSha256: $imageSource
    }
  ' "$manifest" >/dev/null \
    || systema_stack_error "stack manifest does not bind the supplied sealed Constructum release" || return 1
}

systema_validate_stack_ruleset_evidence() (
  local manifest=${1:?stack release manifest is required}
  local tier=${2:?tier is required}
  local evidence=${3:?ruleset evidence is required}
  [ "$tier" = production ] || [ "$tier" = staging ] \
    || systema_stack_error "ruleset evidence tier must be production or staging" || return 1
  local scope
  scope=$(systema_stack_manifest_scope "$manifest") || return 1
  [ "$tier" = production ] || [ "$scope" = both ] \
    || systema_stack_error "staging ruleset evidence is not authorized by a production-scope manifest" || return 1
  [ -f "$evidence" ] && [ ! -L "$evidence" ] && [ -r "$evidence" ] \
    || systema_stack_error "$tier ruleset evidence is absent, unreadable, or linked" || return 1
  local size expected actual verifier_digest candidate copied
  size=$(stat -c '%s' -- "$evidence") || return 1
  [ "$size" -gt 0 ] && [ "$size" -le 1048576 ] \
    || systema_stack_error "$tier ruleset evidence is empty or exceeds 1 MiB" || return 1
  copied=$(mktemp) || systema_stack_error "cannot create ruleset evidence verification workspace" || return 1
  trap 'rm -f -- "$copied"' EXIT
  chmod 0600 "$copied"
  cp --reflink=auto -- "$evidence" "$copied" || return 1
  evidence=$copied
  jq -se 'length == 1' "$evidence" >/dev/null \
    || systema_stack_error "$tier ruleset evidence must contain exactly one JSON document" || return 1
  expected=$(jq -er --arg tier "$tier" '.tiers[$tier].rulesetAuthorization.evidenceSha256' "$manifest") \
    || return 1
  actual=$(sha256sum -- "$evidence" | awk '{print $1}') || return 1
  [ "$actual" = "$expected" ] \
    || systema_stack_error "$tier ruleset evidence bytes differ from the stack manifest" || return 1
  verifier_digest=$(jq -er '.verifier.distributionManifestSha256' "$manifest") || return 1
  candidate=$(jq -er '.rulesets.packagedCandidateSha256' "$manifest") || return 1

  jq -e \
    --slurpfile release "$manifest" \
    --arg tier "$tier" \
    --arg verifierDigest "$verifier_digest" \
    --arg candidate "$candidate" '
    def exact_keys($wanted): (keys | sort) == ($wanted | sort);
    def sha256: type == "string" and test("^[0-9a-f]{64}$");
    def safe_nonnegative_integer:
      type == "number" and floor == . and . >= 0 and . <= 9007199254740991;
    def safe_positive_integer: safe_nonnegative_integer and . >= 1;
    $release[0] as $manifest |
    $manifest.tiers[$tier].rulesetAuthorization as $declared |
    exact_keys([
      "schema", "generatedBy", "environment", "verifier", "recordCut",
      "rulesetAuthorization", "verification"
    ]) and
    .schema == "systema.ruleset-authorization-evidence.v1" and
    .generatedBy == "tools/systema-verify.ts" and
    .environment == $tier and
    (.verifier | exact_keys([
      "distributionManifestSha256", "packagedCandidateSha256"
    ])) and
    .verifier.distributionManifestSha256 == $verifierDigest and
    .verifier.packagedCandidateSha256 == $candidate and
    (.recordCut | exact_keys(["genesisHash", "head", "stateHashV", "stateHash"])) and
    (.recordCut.genesisHash | sha256) and
    (.recordCut.head | exact_keys(["seq", "hash"])) and
    (.recordCut.head.seq | safe_nonnegative_integer) and
    (.recordCut.head.hash | sha256) and
    .recordCut.stateHashV == 2 and
    (.recordCut.stateHash | sha256) and
    (.rulesetAuthorization | exact_keys([
      "profile", "legacyFallback", "legacyUnboundDecisions", "firstPolicySeq", "active"
    ])) and
    .rulesetAuthorization.profile == "systema.protocol-v2-ruleset-authorization.v1" and
    (.rulesetAuthorization.legacyFallback | sha256) and
    (.rulesetAuthorization.legacyUnboundDecisions | safe_nonnegative_integer) and
    (.rulesetAuthorization.active | exact_keys(["rulesetHash", "source"])) and
    (.rulesetAuthorization.active.rulesetHash | sha256) and
    (.rulesetAuthorization.active.source == "legacy-fallback" or
      .rulesetAuthorization.active.source == "recorded-dial") and
    (if .rulesetAuthorization.active.source == "legacy-fallback" then
       .rulesetAuthorization.firstPolicySeq == null and
       .rulesetAuthorization.active.rulesetHash == .rulesetAuthorization.legacyFallback
     else
       (.rulesetAuthorization.firstPolicySeq | safe_positive_integer) and
       .rulesetAuthorization.firstPolicySeq <= .recordCut.head.seq
     end) and
    (.verification | exact_keys(["verdict", "eventCount"])) and
    .verification.verdict == "VERIFIED" and
    (.verification.eventCount | safe_positive_integer) and
    .verification.eventCount == (.recordCut.head.seq + 1) and
    .rulesetAuthorization.legacyUnboundDecisions <= .verification.eventCount and
    ({
      evidenceSha256: $declared.evidenceSha256,
      recordCut: .recordCut,
      profile: .rulesetAuthorization.profile,
      legacyFallbackSha256: .rulesetAuthorization.legacyFallback,
      legacyUnboundDecisions: .rulesetAuthorization.legacyUnboundDecisions,
      firstPolicySeq: .rulesetAuthorization.firstPolicySeq,
      nextCommand: {
        rulesetSha256: .rulesetAuthorization.active.rulesetHash,
        source: .rulesetAuthorization.active.source
      }
    } == $declared)
  ' "$evidence" >/dev/null \
    || systema_stack_error "$tier ruleset evidence is malformed or differs from its declared record cut and authorization" || return 1
)
