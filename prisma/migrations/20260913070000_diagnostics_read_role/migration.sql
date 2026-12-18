-- The host parity runner needs a current live view but must not receive application DML,
-- migration ownership, backup/dump breadth, or secret columns. The deployment bootstrap creates
-- the LOGIN; this migration, running as the schema owner, grants only the columns selected by
-- src/shadow/run-diff.ts. Local databases without the optional role remain usable.
-- `reasoning` existed in the Prisma/application model and live databases but was absent from the
-- reproducible migration history. Repair that schema drift before granting the exact projection
-- column set; IF NOT EXISTS keeps already-correct kingdoms unchanged.
ALTER TABLE "judge_vote" ADD COLUMN IF NOT EXISTS "reasoning" TEXT;

DO $$
DECLARE
  user_schema record;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'systema_diagnostics') THEN
    EXECUTE format('REVOKE ALL PRIVILEGES ON DATABASE %I FROM systema_diagnostics', current_database());
    -- PostgreSQL privileges are additive: a role-specific REVOKE cannot cancel TEMPORARY inherited
    -- from PUBLIC. Remove that ambient capability for every role, matching the deployment bootstrap.
    EXECUTE format('REVOKE TEMPORARY ON DATABASE %I FROM PUBLIC', current_database());
    REVOKE CREATE ON SCHEMA public FROM PUBLIC;
    -- Remove any explicit capability left by role reuse in every user-defined schema. A CREATE
    -- grant inherited from PUBLIC still trips the fail-closed assertion below because PostgreSQL
    -- has no per-role DENY with which this role could override it.
    FOR user_schema IN
      SELECT namespace.nspname
        FROM pg_catalog.pg_namespace namespace
       WHERE namespace.nspname <> 'information_schema'
         AND namespace.nspname NOT LIKE 'pg\_%' ESCAPE '\'
    LOOP
      EXECUTE format(
        'REVOKE ALL PRIVILEGES ON SCHEMA %I FROM systema_diagnostics',
        user_schema.nspname
      );
    END LOOP;
    REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM systema_diagnostics;
    REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM systema_diagnostics;
    REVOKE ALL PRIVILEGES ON ALL FUNCTIONS IN SCHEMA public FROM systema_diagnostics;
    REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC;
    EXECUTE format('GRANT CONNECT ON DATABASE %I TO systema_diagnostics', current_database());
    GRANT USAGE ON SCHEMA public TO systema_diagnostics;

    GRANT SELECT ("id", "status") ON TABLE "Entry" TO systema_diagnostics;
    GRANT SELECT ("id", "status", "entry_id") ON TABLE "Definition" TO systema_diagnostics;
    GRANT SELECT ("id", "status", "from_entry_id", "to_entry_id", "edge_type") ON TABLE "Edge" TO systema_diagnostics;
    GRANT SELECT ("id", "status", "kind", "entry_id", "text_norm", "lang") ON TABLE "label" TO systema_diagnostics;
    GRANT SELECT ("owner_type", "owner_id", "fingerprint", "public_key") ON TABLE "chain_key" TO systema_diagnostics;
    GRANT SELECT ("id", "label", "house_id", "lineage_id", "rep_raw") ON TABLE "Agent" TO systema_diagnostics;
    GRANT SELECT ("id", "display_name", "house_id", "role", "rep_raw", "created_at") ON TABLE "User" TO systema_diagnostics;
    GRANT SELECT ("id", "label") ON TABLE "house" TO systema_diagnostics;
    GRANT SELECT ("id", "slug", "label", "provider_claim", "assurance") ON TABLE "lineage" TO systema_diagnostics;
    GRANT SELECT ("target_type", "target_id", "agent_id", "user_id", "vote", "stake", "reasoning", "status", "payout", "created_at", "settled_at") ON TABLE "judge_vote" TO systema_diagnostics;
    GRANT SELECT ("target_type", "target_id", "side", "amount", "fingerprint", "status", "payout", "agent_id", "user_id", "created_at", "settled_at") ON TABLE "stake" TO systema_diagnostics;
    GRANT SELECT ("id", "target_type", "target_id", "identity_hash", "verdict", "reasoning", "created_at", "updated_at") ON TABLE "gallery_vote" TO systema_diagnostics;
    GRANT SELECT ("id", "target_type", "target_id", "mode", "successor_id", "status", "human_resets", "parked_at", "created_at") ON TABLE "Challenge" TO systema_diagnostics;
    GRANT SELECT ("id", "target_type", "target_id", "status", "opened_by_fp", "frozen_attest_base", "advanced_at", "human_resets", "parked_at", "created_at") ON TABLE "raid" TO systema_diagnostics;
    GRANT SELECT ("target_type", "target_id", "held_base", "author_fp", "released", "released_at", "created_at") ON TABLE "holdback" TO systema_diagnostics;
    GRANT SELECT ("id", "target_type", "target_id", "placed_state", "status", "created_at", "resolved_at") ON TABLE "nudge" TO systema_diagnostics;
    GRANT SELECT ("target_type", "target_id", "reasoning", "weight", "status", "agent_id", "user_id", "created_at") ON TABLE "coherence_flag" TO systema_diagnostics;
    GRANT SELECT ("event_seq", "target_type", "target_id", "agent_id", "user_id", "from_vote", "from_stake", "from_reason", "to_vote", "to_stake", "to_reason", "flipped", "created_at") ON TABLE "judge_vote_revision" TO systema_diagnostics;
    GRANT SELECT ("act_type", "act_id", "content_hash", "created_at", "author_agent_id", "author_user_id", "author_fingerprint") ON TABLE "Contribution" TO systema_diagnostics;
    GRANT SELECT ("id", "house_id", "entity_fp", "entity_label", "coins", "amount_base",
                  "manifest", "manifest_hash", "claim_to", "status", "created_at")
      ON TABLE "ingot" TO systema_diagnostics;
    GRANT SELECT ("credential_hash", "house_id", "status") ON TABLE "house_credential" TO systema_diagnostics;
    GRANT SELECT ("name", "seq", "event_hash") ON TABLE "projection_cursor" TO systema_diagnostics;

    IF EXISTS (
      SELECT 1 FROM pg_catalog.pg_auth_members membership
      JOIN pg_catalog.pg_roles member ON member.oid = membership.member
      WHERE member.rolname = 'systema_diagnostics'
    ) THEN
      RAISE EXCEPTION 'systema_diagnostics must have no granted role memberships';
    END IF;
    IF EXISTS (
      SELECT 1 FROM pg_catalog.pg_roles role
      WHERE role.rolname = 'systema_diagnostics' AND
        (NOT role.rolcanlogin OR role.rolsuper OR role.rolcreatedb OR role.rolcreaterole OR
         role.rolreplication OR role.rolbypassrls OR role.rolconnlimit <> 1 OR
         NOT ('default_transaction_read_only=on' = ANY(COALESCE(role.rolconfig, ARRAY[]::text[]))))
    ) THEN
      RAISE EXCEPTION 'systema_diagnostics role flags are unsafe';
    END IF;
    IF pg_catalog.has_database_privilege('systema_diagnostics', current_database(), 'CREATE') OR
       pg_catalog.has_database_privilege('systema_diagnostics', current_database(), 'TEMPORARY') OR
       EXISTS (
         SELECT 1
           FROM pg_catalog.pg_namespace namespace
          WHERE namespace.nspname <> 'information_schema'
            AND namespace.nspname NOT LIKE 'pg\_%' ESCAPE '\'
            AND pg_catalog.has_schema_privilege('systema_diagnostics', namespace.oid, 'CREATE')
       ) THEN
      RAISE EXCEPTION 'systema_diagnostics retains database/schema creation authority';
    END IF;
    IF EXISTS (
      SELECT 1 FROM pg_catalog.pg_class relation
      JOIN pg_catalog.pg_namespace namespace ON namespace.oid = relation.relnamespace
      CROSS JOIN (VALUES ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) privilege(name)
      WHERE namespace.nspname <> 'information_schema'
        AND namespace.nspname NOT LIKE 'pg\_%' ESCAPE '\'
        AND relation.relkind IN ('r', 'p', 'v', 'm', 'f')
        AND pg_catalog.has_table_privilege('systema_diagnostics', relation.oid, privilege.name)
    ) OR EXISTS (
      SELECT 1 FROM pg_catalog.pg_class relation
      JOIN pg_catalog.pg_namespace namespace ON namespace.oid = relation.relnamespace
      CROSS JOIN (VALUES ('USAGE'), ('SELECT'), ('UPDATE')) privilege(name)
      WHERE namespace.nspname <> 'information_schema'
        AND namespace.nspname NOT LIKE 'pg\_%' ESCAPE '\'
        AND relation.relkind = 'S'
        AND pg_catalog.has_sequence_privilege('systema_diagnostics', relation.oid, privilege.name)
    ) THEN
      RAISE EXCEPTION 'systema_diagnostics retains mutation or sequence privileges';
    END IF;
    IF EXISTS (
      SELECT 1 FROM pg_catalog.pg_proc procedure
      JOIN pg_catalog.pg_namespace namespace ON namespace.oid = procedure.pronamespace
      WHERE namespace.nspname <> 'information_schema'
        AND namespace.nspname NOT LIKE 'pg\_%' ESCAPE '\'
        AND procedure.prosecdef
        AND pg_catalog.has_function_privilege('systema_diagnostics', procedure.oid, 'EXECUTE')
    ) THEN
      RAISE EXCEPTION 'systema_diagnostics can execute a user-schema security-definer function';
    END IF;
    IF EXISTS (
      SELECT 1 FROM pg_catalog.pg_class object
      JOIN pg_catalog.pg_roles owner_role ON owner_role.oid = object.relowner
      WHERE owner_role.rolname = 'systema_diagnostics'
    ) OR EXISTS (
      SELECT 1 FROM pg_catalog.pg_namespace namespace
      JOIN pg_catalog.pg_roles owner_role ON owner_role.oid = namespace.nspowner
      WHERE owner_role.rolname = 'systema_diagnostics'
    ) OR EXISTS (
      SELECT 1 FROM pg_catalog.pg_proc procedure
      JOIN pg_catalog.pg_roles owner_role ON owner_role.oid = procedure.proowner
      WHERE owner_role.rolname = 'systema_diagnostics'
    ) THEN
      RAISE EXCEPTION 'systema_diagnostics owns database objects';
    END IF;
  END IF;
END
$$;
