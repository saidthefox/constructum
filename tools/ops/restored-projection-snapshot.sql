\set ON_ERROR_STOP on

-- Export one exact, commitment-only view of the restored read model. The migration-owned views
-- hash arbitrary prose/JSON inside the isolated restored database. This temporary picker is an
-- independent output allowlist: even a restored view with extra columns cannot carry them across
-- container-exec, and a missing named column aborts instead of becoming a silent JSON null.
-- The helper lives only for this psql session and cannot persist in or escape the drill database.
CREATE FUNCTION pg_temp.systema_projection_pick(value jsonb, keys text[])
RETURNS jsonb
LANGUAGE plpgsql
IMMUTABLE
STRICT
PARALLEL SAFE
SET search_path = pg_catalog
AS $pick$
DECLARE
  key text;
  result jsonb := '{}'::jsonb;
BEGIN
  FOREACH key IN ARRAY keys LOOP
    IF NOT value ? key THEN
      RAISE EXCEPTION 'restored diagnostics row is missing required field %', key;
    END IF;
    result := result || pg_catalog.jsonb_build_object(key, value -> key);
  END LOOP;
  RETURN result;
END
$pick$;

BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog;
SET LOCAL timezone = 'UTC';

SELECT pg_catalog.jsonb_build_object(
  'schema', 'systema.restored-projection-snapshot.v4',
  'cursor', (
    SELECT pg_temp.systema_projection_pick(pg_catalog.to_jsonb(v), ARRAY['seq','eventHash'])
    FROM public.systema_diagnostics_projection_cursor v WHERE v.name = 'canonical'
  ),
  'entries', (
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_temp.systema_projection_pick(pg_catalog.to_jsonb(v),
      ARRAY['id','canonicalNameCommitment','status','referent','scopeJustificationCommitment','contentHash','createdAt'])), '[]'::jsonb)
    FROM public.systema_diagnostics_entry v
  ),
  'definitions', (
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_temp.systema_projection_pick(pg_catalog.to_jsonb(v),
      ARRAY['id','entryId','version','bodyCommitment','provenanceCommitment','status','contentHash','createdAt'])), '[]'::jsonb)
    FROM public.systema_diagnostics_definition v
  ),
  'edges', (
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_temp.systema_projection_pick(pg_catalog.to_jsonb(v),
      ARRAY['id','fromEntryId','toEntryId','edgeType','noteCommitment','provenanceCommitment','status','contentHash','createdAt'])), '[]'::jsonb)
    FROM public.systema_diagnostics_edge v
  ),
  'labels', (
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_temp.systema_projection_pick(pg_catalog.to_jsonb(v),
      ARRAY['id','entryId','textNormCommitment','kind','textCommitment','status','lang','senseCommitment','contentHash','createdAt'])), '[]'::jsonb)
    FROM public.systema_diagnostics_label v
  ),
  'chainKeys', (
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_temp.systema_projection_pick(pg_catalog.to_jsonb(v),
      ARRAY['ownerType','ownerId','fingerprint','publicKey'])), '[]'::jsonb)
    FROM public.systema_diagnostics_chain_key v
  ),
  'agents', (
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_temp.systema_projection_pick(pg_catalog.to_jsonb(v),
      ARRAY['id','labelCommitment','modelFamilyCommitment','modelVersionCommitment','admissionBasisCommitment','houseId','lineageId','repRaw','createdAt'])), '[]'::jsonb)
    FROM public.systema_diagnostics_agent v
  ),
  'users', (
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_temp.systema_projection_pick(pg_catalog.to_jsonb(v),
      ARRAY['id','displayNameCommitment','houseId','role','repRaw','createdAt'])), '[]'::jsonb)
    FROM public.systema_diagnostics_user v
  ),
  'houses', (
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_temp.systema_projection_pick(pg_catalog.to_jsonb(v),
      ARRAY['id','labelCommitment','createdAt'])), '[]'::jsonb)
    FROM public.systema_diagnostics_house v
  ),
  'lineages', (
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_temp.systema_projection_pick(pg_catalog.to_jsonb(v),
      ARRAY['id','slugCommitment','labelCommitment','providerClaimCommitment','descriptionCommitment','assurance','createdByUserIdCommitment','createdAt'])), '[]'::jsonb)
    FROM public.systema_diagnostics_lineage v
  ),
  'judgeVotes', (
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_temp.systema_projection_pick(pg_catalog.to_jsonb(v),
      ARRAY['targetType','targetId','agentId','userId','vote','stake','reasoningCommitment','status','payout','createdAt','settledAt'])), '[]'::jsonb)
    FROM public.systema_diagnostics_judge_vote v
  ),
  'stakes', (
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_temp.systema_projection_pick(pg_catalog.to_jsonb(v),
      ARRAY['targetType','targetId','side','amount','fingerprint','status','payout','agentId','userId','createdAt','settledAt'])), '[]'::jsonb)
    FROM public.systema_diagnostics_stake v
  ),
  'galleryVotes', (
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_temp.systema_projection_pick(pg_catalog.to_jsonb(v),
      ARRAY['id','targetType','targetId','identityKey','verdict','reasoningCommitment','createdAt','updatedAt'])), '[]'::jsonb)
    FROM public.systema_diagnostics_gallery_vote v
  ),
  'challenges', (
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_temp.systema_projection_pick(pg_catalog.to_jsonb(v),
      ARRAY['id','targetType','targetId','challengeType','reasoningCommitment','proposedReplacementCommitment','mode','replacementSpecCommitment','successorId','provenanceCommitment','status','resolutionCommitment','contentHash','createdAt','resolvedAt','humanResets','parkedAt','authorAgentId','authorUserId','authorFingerprint'])), '[]'::jsonb)
    FROM public.systema_diagnostics_challenge v
  ),
  'raids', (
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_temp.systema_projection_pick(pg_catalog.to_jsonb(v),
      ARRAY['id','targetType','targetId','status','openedByFp','frozenAttestBase','advancedAt','ruledAt','createdAt','humanResets','parkedAt'])), '[]'::jsonb)
    FROM public.systema_diagnostics_raid v
  ),
  'holdbacks', (
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_temp.systema_projection_pick(pg_catalog.to_jsonb(v),
      ARRAY['targetType','targetId','heldBase','authorFp','released','createdAt','releasedAt'])), '[]'::jsonb)
    FROM public.systema_diagnostics_holdback v
  ),
  'nudges', (
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_temp.systema_projection_pick(pg_catalog.to_jsonb(v),
      ARRAY['id','targetType','targetId','identityCommitment','placedStateCommitment','status','createdAt','resolvedAt'])), '[]'::jsonb)
    FROM public.systema_diagnostics_nudge v
  ),
  'coherenceFlags', (
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_temp.systema_projection_pick(pg_catalog.to_jsonb(v),
      ARRAY['targetType','targetId','reasoningCommitment','weight','status','agentId','userId','createdAt'])), '[]'::jsonb)
    FROM public.systema_diagnostics_coherence_flag v
  ),
  'judgeVoteRevisions', (
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_temp.systema_projection_pick(pg_catalog.to_jsonb(v),
      ARRAY['eventSeq','targetType','targetId','agentId','userId','fromVote','fromStake','fromReasonCommitment','toVote','toStake','toReasonCommitment','flipped','createdAt'])), '[]'::jsonb)
    FROM public.systema_diagnostics_judge_vote_revision v
  ),
  'contributions', (
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_temp.systema_projection_pick(pg_catalog.to_jsonb(v),
      ARRAY['actType','actId','provenanceCommitment','contentHash','createdAt','authorAgentId','authorUserId','authorFingerprint'])), '[]'::jsonb)
    FROM public.systema_diagnostics_contribution v
  ),
  'ingots', (
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_temp.systema_projection_pick(pg_catalog.to_jsonb(v),
      ARRAY['id','houseId','entityFp','entityLabelCommitment','coins','amountBase','manifestCommitment','manifestHash','claimToCommitment','status','createdAt'])), '[]'::jsonb)
    FROM public.systema_diagnostics_ingot v
  ),
  'houseCredentials', (
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_temp.systema_projection_pick(pg_catalog.to_jsonb(v),
      ARRAY['credentialKey','houseId','sourceCommitment','status','createdAt','revokedAt'])), '[]'::jsonb)
    FROM public.systema_diagnostics_house_credential v
  ),
  -- v4: the corrections' table (Amendment 17 Part O item 2.5). A dump taken before its view's migration has no such
  -- view, so the export fails closed on it: drill a dump taken after the migration.
  'corrections', (
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_temp.systema_projection_pick(pg_catalog.to_jsonb(v),
      ARRAY['id','targetType','targetId','part','proposedCommitment','valueHash','replacedHash','status','shownCommitment','upheldSeq','createdAt','upheldAt'])), '[]'::jsonb)
    FROM public.systema_diagnostics_correction v
  ),
  'facet', (
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_temp.systema_projection_pick(pg_catalog.to_jsonb(v),
      ARRAY['id','nameCommitment','descriptionCommitment','status','contentHash','createdAt'])), '[]'::jsonb)
    FROM public.systema_diagnostics_facet v
  ),
  'entryFacet', (
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_temp.systema_projection_pick(pg_catalog.to_jsonb(v),
      ARRAY['entryId','facetId'])), '[]'::jsonb)
    FROM public.systema_diagnostics_entry_facet v
  ),
  'legacyVote', (
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_temp.systema_projection_pick(pg_catalog.to_jsonb(v),
      ARRAY['id','targetType','targetId','vote','reasoningCommitment','weight','provenanceCommitment','createdAt','userId','agentId'])), '[]'::jsonb)
    FROM public.systema_diagnostics_vote v
  ),
  'round', (
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_temp.systema_projection_pick(pg_catalog.to_jsonb(v),
      ARRAY['id','entryId','phase','promptCommitment','createdAt','closesAt','resolvedAt'])), '[]'::jsonb)
    FROM public.systema_diagnostics_round v
  ),
  'roll', (
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_temp.systema_projection_pick(pg_catalog.to_jsonb(v),
      ARRAY['id','roundId','contributorId','contributorType','provenanceCommitment','rawReadingCommitment','lensReadingCommitment','submittedAt'])), '[]'::jsonb)
    FROM public.systema_diagnostics_roll v
  ),
  'prediction', (
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_temp.systema_projection_pick(pg_catalog.to_jsonb(v),
      ARRAY['id','roundId','contributorId','contributorType','expectedTypicalReadingCommitment','predictedSkewCommitment','expectedMinorityReadingCommitment','predictedSplitFeatureCommitment','score','lockedAt'])), '[]'::jsonb)
    FROM public.systema_diagnostics_prediction v
  ),
  'aspect', (
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_temp.systema_projection_pick(pg_catalog.to_jsonb(v),
      ARRAY['id','roundId','textCommitment','recurrenceCount','recurrenceRatio','classification','familySpread'])), '[]'::jsonb)
    FROM public.systema_diagnostics_aspect v
  ),
  'untanglingResult', (
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_temp.systema_projection_pick(pg_catalog.to_jsonb(v),
      ARRAY['id','entryId','roundId','corpusTypicalReadingCommitment','demonstratedSkewCommitment','correctedReadingCommitment','contentHash','createdAt'])), '[]'::jsonb)
    FROM public.systema_diagnostics_untangling_result v
  )
);

COMMIT;
