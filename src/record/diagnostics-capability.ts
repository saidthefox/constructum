type DiagnosticsClient = { $queryRawUnsafe<T>(query: string): Promise<T> }
type ViewContract = { columns: readonly string[]; definitionHash: string; sources: readonly string[] }

// Hashes are SHA-256(pg_get_viewdef(oid, false)) from the release's digest-pinned PostgreSQL.
// The definition is part of the capability: a same-column view may filter or duplicate rows.
const expectedViews: Record<string, ViewContract> = Object.fromEntries(([
  ["agent", "id,labelCommitment,modelFamilyCommitment,modelVersionCommitment,admissionBasisCommitment,houseId,lineageId,repRaw,createdAt", "52d5f750cb7d9333a0663e679469e84dd204e92c736fe7bc61adfcc36084cd48", "Agent"],
  ["aspect", "id,roundId,textCommitment,recurrenceCount,recurrenceRatio,classification,familySpread", "97b9386e79aea19ded094c11fc8c4114e6be59aa73dc16da4a8db2dfcb14c76f", "Aspect"],
  ["chain_key", "ownerType,ownerId,fingerprint,publicKey", "247d73c9d08bacefa8003f5867919e59ea23b66b0c0a44bd904611fcb56c0294", "chain_key"],
  ["challenge", "id,targetType,targetId,challengeType,reasoningCommitment,proposedReplacementCommitment,mode,replacementSpecCommitment,successorId,provenanceCommitment,status,resolutionCommitment,contentHash,createdAt,resolvedAt,humanResets,parkedAt,authorAgentId,authorUserId,authorFingerprint", "e2d495577b9cd20065228a15a7ad40260c0d63d77873703dd3b8a76617848eaa", "Challenge"],
  ["coherence_flag", "targetType,targetId,reasoningCommitment,weight,status,agentId,userId,createdAt", "606c56f2daf12ea94ec44104d4eb8847823282bc3b1b6f7b9d966d42dcc70ac1", "coherence_flag,chain_key"],
  ["contribution", "actType,actId,provenanceCommitment,contentHash,createdAt,authorAgentId,authorUserId,authorFingerprint", "3140111a210016ac7422b47a618a94dcff5d426c0c61664ecd30e20ca7f4ac63", "Contribution"],
  ["correction", "id,targetType,targetId,part,proposedCommitment,valueHash,replacedHash,status,shownCommitment,upheldSeq,createdAt,upheldAt", "aee45cb0e71f3516a6569109e470731d20aa1658e859e0ab374071d6c04aab26", "correction"],
  ["definition", "id,entryId,version,bodyCommitment,provenanceCommitment,status,contentHash,createdAt", "0b3c5be9db313d71c60e09946c282a147f983c85614f5047d7d72e5f9c83fe82", "Definition"],
  ["edge", "id,fromEntryId,toEntryId,edgeType,noteCommitment,provenanceCommitment,status,contentHash,createdAt", "dc8f49afedde04534ae68cf35c42bc49b9873f59f67b0d1895109358557ccfee", "Edge"],
  ["entry", "id,canonicalNameCommitment,status,referent,scopeJustificationCommitment,contentHash,createdAt", "133e3141285ee93cd6f0f09aaae8c6a0ea0a5463e290f0acd49fcd29c76897ae", "Entry"],
  ["entry_facet", "entryId,facetId", "bc616ed4304f5f847c93594a323db6f8e2b86ce2202962e5edb41a50afc55b75", "entry_facet"],
  ["facet", "id,nameCommitment,descriptionCommitment,status,contentHash,createdAt", "dc204bbdee8be72c0b90dcf76755b98ebbd9164cbbc9220473fedf1872a24747", "Facet"],
  ["gallery_vote", "id,targetType,targetId,identityKey,verdict,reasoningCommitment,createdAt,updatedAt", "bff4d1caa0f5df955ca4aef9e8b03e7c0ca36b7675c90f9f55f388e40a227800", "gallery_vote"],
  ["holdback", "targetType,targetId,heldBase,authorFp,released,createdAt,releasedAt", "ba23901b45c85e566037fc6ec51fee45d5aea7bb82b765d5b6b9f3d71d7adf9b", "holdback"],
  ["house", "id,labelCommitment,createdAt", "79e3993892ab43b66fcd71e49da44b92f0eea2c25c2ff6b1f415308c697a665c", "house"],
  ["house_credential", "credentialKey,houseId,sourceCommitment,status,createdAt,revokedAt", "2f88c375b9ecdbdb23de6ce39bd88b64502a11ed119e51c50e1d7c4541ef9fd1", "house_credential"],
  ["ingot", "id,houseId,entityFp,entityLabelCommitment,coins,amountBase,manifestCommitment,manifestHash,claimToCommitment,status,createdAt", "c82ccd3e464b5d05b17a2d0caa702b8137fe426e4cbb41238bf3743e2987e07a", "ingot"],
  ["judge_vote", "targetType,targetId,agentId,userId,vote,stake,reasoningCommitment,status,payout,createdAt,settledAt", "1576d627740486d6f6561b54d88347a17a52ae01b597dfc96da243df63bf9fe9", "judge_vote,chain_key"],
  ["judge_vote_revision", "eventSeq,targetType,targetId,agentId,userId,fromVote,fromStake,fromReasonCommitment,toVote,toStake,toReasonCommitment,flipped,createdAt", "df34c8a2d16936f68eb1c20f22fb65510b55698710edda308fcfb52b13423fde", "judge_vote_revision"],
  ["label", "id,entryId,textNormCommitment,kind,textCommitment,status,lang,senseCommitment,contentHash,createdAt", "1e5c13772d26d0b758ecf9403b39ed20a6d7b7a23fb0dc593a2319ae1af9bc76", "label"],
  ["lineage", "id,slugCommitment,labelCommitment,providerClaimCommitment,descriptionCommitment,assurance,createdByUserIdCommitment,createdAt", "0424f48fac7c2233c23272951ebc626fd75222e31bf4526caa12340e5da132e6", "lineage"],
  ["nudge", "id,targetType,targetId,identityCommitment,placedStateCommitment,status,createdAt,resolvedAt", "6cf3654a55b8efee7febf8e3018577b7a7bc77db7a66cd0f60805bfa07c56c29", "nudge"],
  ["prediction", "id,roundId,contributorId,contributorType,expectedTypicalReadingCommitment,predictedSkewCommitment,expectedMinorityReadingCommitment,predictedSplitFeatureCommitment,score,lockedAt", "eb47fa1fcca47f5c833272066b3beb03072304b2b2b96b7f52dd4d1b604ba51d", "Prediction"],
  ["projection_cursor", "name,seq,eventHash", "c5abc647e9f87002b31dbe54ba46fd6de508acd81b2458ffc9ef32375d24ec5f", "projection_cursor"],
  ["raid", "id,targetType,targetId,status,openedByFp,frozenAttestBase,advancedAt,ruledAt,createdAt,humanResets,parkedAt", "1a96acd7c05830f93b3ff3cc1b5af1b0a193d9da076482b475f046d1c2f84ad4", "raid"],
  ["roll", "id,roundId,contributorId,contributorType,provenanceCommitment,rawReadingCommitment,lensReadingCommitment,submittedAt", "4b9cc0cf07fb008b83e3659cff69d0b707461f54a09eefcd626755abcf0e765e", "Roll"],
  ["round", "id,entryId,phase,promptCommitment,createdAt,closesAt,resolvedAt", "3c9e048126eaee6d77b534bc58494bfa6f219b540c437bda125bc0c0188e9caa", "Round"],
  ["stake", "targetType,targetId,side,amount,fingerprint,status,payout,agentId,userId,createdAt,settledAt", "9649e92796b8a653258d0e2590ecae687c0cdbfd6a6e44d0fdeeb4df0f23042e", "stake"],
  ["untangling_result", "id,entryId,roundId,corpusTypicalReadingCommitment,demonstratedSkewCommitment,correctedReadingCommitment,contentHash,createdAt", "d3f330dae3eeeb681c0e0b32d32a802af73561e0e2f036f5f1438f5385c77651", "UntanglingResult"],
  ["user", "id,displayNameCommitment,houseId,role,repRaw,createdAt", "b88f0105292916c521ec2f0ab1f9901acfcef68eaa2946cada0f8664a2a8361e", "User"],
  ["vote", "id,targetType,targetId,vote,reasoningCommitment,weight,provenanceCommitment,createdAt,userId,agentId", "295687ebee2d16b8b0f4f1ccb4354fb5e0d3537035b53808db941e356c7900b2", "Vote"],
] as const).map(([suffix, columns, definitionHash, sources]) => [
  `systema_diagnostics_${suffix}`,
  { columns: columns.split(","), definitionHash, sources: sources.split(",") },
]))

type FunctionContract = {
  definitionHash: string; language: "sql" | "plpgsql"; strict: boolean; securityDefiner: boolean
  config?: readonly string[]
}
const expectedFunctions: Record<string, FunctionContract> = {
  "systema_projection_field_commitment(text,text[],text[],text,text,text)": { definitionHash: "148099b376c3d1c99ae8a875e9fa983a4673497d80fc562e19e2255c8f48bd37", language: "plpgsql", strict: false, securityDefiner: true },
  "systema_projection_float(double precision)": { definitionHash: "b9bd9775c9357e805db56b79d631370f84436599d14fe60f3268cc36f66b7d00", language: "plpgsql", strict: true, securityDefiner: false, config: ["extra_float_digits=3", "search_path=pg_catalog"] },
  "systema_projection_frame(text)": { definitionHash: "c8d9a6fb8e0e1b6fbc74ece24aed4614f635f758b0599a967499136e111f0dfd", language: "sql", strict: true, securityDefiner: false },
  "systema_projection_instant(timestamp without time zone)": { definitionHash: "0f0a873c2b30cb621cf766c81760007c6ccc037fc7748861a2259be51e36ab77", language: "sql", strict: true, securityDefiner: false },
  "systema_projection_json_wire(jsonb)": { definitionHash: "98f42ff8fba3b399fd1b96b294a6efdd16774e998030f276becf52ec7e57206d", language: "plpgsql", strict: true, securityDefiner: true },
}

export const DIAGNOSTICS_SELECT_COLUMNS = Object.entries(expectedViews)
  .flatMap(([view, contract]) => contract.columns.map(column => `public.${view}.${column}`)).sort()

function same(actual: readonly string[], expected: readonly string[]): boolean {
  return actual.length === expected.length && actual.every((value, index) => value === expected[index])
}

function literals(values: readonly string[]): string {
  return values.map(value => `'${value.replaceAll("'", "''")}'`).join(",")
}

/** Prove both the effective read-only privilege and its exact owner-executed implementation. */
export async function assertDiagnosticsCapability(client: DiagnosticsClient): Promise<void> {
  const principals = await client.$queryRawUnsafe<Array<{ currentUser: string; sessionUser: string }>>(
    'SELECT current_user AS "currentUser", session_user AS "sessionUser"',
  )
  if (principals.length !== 1 || principals[0].currentUser !== "systema_diagnostics" ||
      principals[0].sessionUser !== "systema_diagnostics") {
    throw new Error("diagnostics connection is not directly authenticated as systema_diagnostics")
  }
  // PostgreSQL deparsing depends on search_path. Pin it before hashing catalog definitions so the
  // attestation is invariant to client/role defaults and cannot be changed by a same-name object.
  const paths = await client.$queryRawUnsafe<Array<{ searchPath: string }>>(
    `SELECT pg_catalog.set_config('search_path','pg_catalog',false) AS "searchPath"`,
  )
  if (paths.length !== 1 || paths[0].searchPath !== "pg_catalog") {
    throw new Error("diagnostics connection could not pin the attestation search path")
  }

  const roles = await client.$queryRawUnsafe<Array<{
    rolcanlogin: boolean; rolsuper: boolean; rolcreatedb: boolean; rolcreaterole: boolean
    rolreplication: boolean; rolbypassrls: boolean; rolconnlimit: number; rolconfig: string[] | null
  }>>(`
    SELECT rolcanlogin, rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls,
           rolconnlimit, rolconfig FROM pg_catalog.pg_roles
     WHERE rolname = 'systema_diagnostics'
  `)
  const role = roles[0]
  if (roles.length !== 1 || !role.rolcanlogin || role.rolsuper || role.rolcreatedb ||
      role.rolcreaterole || role.rolreplication || role.rolbypassrls || role.rolconnlimit !== 1 ||
      !(role.rolconfig ?? []).includes("default_transaction_read_only=on")) {
    throw new Error("systema_diagnostics role flags or read-only defaults are unsafe")
  }

  const memberships = await client.$queryRawUnsafe<Array<{ grantedRole: string }>>(`
    SELECT parent.rolname AS "grantedRole" FROM pg_catalog.pg_auth_members membership
      JOIN pg_catalog.pg_roles member ON member.oid = membership.member
      JOIN pg_catalog.pg_roles parent ON parent.oid = membership.roleid
     WHERE member.rolname = 'systema_diagnostics'
  `)
  if (memberships.length !== 0) throw new Error("systema_diagnostics inherits or may SET ROLE to another role")

  const broad = await client.$queryRawUnsafe<Array<{
    databaseCreate: boolean; databaseTemporary: boolean; schemaUsage: boolean
  }>>(`SELECT
    pg_catalog.has_database_privilege(current_user, current_database(), 'CREATE') AS "databaseCreate",
    pg_catalog.has_database_privilege(current_user, current_database(), 'TEMPORARY') AS "databaseTemporary",
    pg_catalog.has_schema_privilege(current_user, 'public', 'USAGE') AS "schemaUsage"`)
  if (broad.length !== 1 || broad[0].databaseCreate || broad[0].databaseTemporary || !broad[0].schemaUsage) {
    throw new Error("diagnostics database or schema privileges exceed the read-only contract")
  }

  const creatableSchemas = await client.$queryRawUnsafe<Array<{ schema: string }>>(`
    SELECT namespace.nspname AS schema FROM pg_catalog.pg_namespace namespace
     WHERE namespace.nspname <> 'information_schema' AND namespace.nspname NOT LIKE 'pg\\_%' ESCAPE '\\'
       AND pg_catalog.has_schema_privilege(current_user, namespace.oid, 'CREATE')`)
  if (creatableSchemas.length !== 0) throw new Error("systema_diagnostics can create objects in a user schema")

  const owned = await client.$queryRawUnsafe<Array<{ kind: string; name: string }>>(`
    SELECT 'relation' AS kind, namespace.nspname || '.' || relation.relname AS name
      FROM pg_catalog.pg_class relation JOIN pg_catalog.pg_namespace namespace ON namespace.oid=relation.relnamespace
      JOIN pg_catalog.pg_roles owner_role ON owner_role.oid=relation.relowner
     WHERE owner_role.rolname='systema_diagnostics'
    UNION ALL SELECT 'schema', namespace.nspname FROM pg_catalog.pg_namespace namespace
      JOIN pg_catalog.pg_roles owner_role ON owner_role.oid=namespace.nspowner
     WHERE owner_role.rolname='systema_diagnostics'
    UNION ALL SELECT 'function', namespace.nspname || '.' || procedure.proname
      FROM pg_catalog.pg_proc procedure JOIN pg_catalog.pg_namespace namespace ON namespace.oid=procedure.pronamespace
      JOIN pg_catalog.pg_roles owner_role ON owner_role.oid=procedure.proowner
     WHERE owner_role.rolname='systema_diagnostics'`)
  if (owned.length !== 0) throw new Error("systema_diagnostics owns database objects")

  const viewRows = await client.$queryRawUnsafe<Array<{
    name: string; columns: string[]; definitionHash: string; owner: string; relkind: string
    persistence: string; rowSecurity: boolean; forceRowSecurity: boolean; isPartition: boolean
    options: string[] | null; checkOption: string | null
  }>>(`
    SELECT relation.relname AS name, array_agg(attribute.attname ORDER BY attribute.attnum) AS columns,
      pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
        pg_catalog.pg_get_viewdef(relation.oid,false),'UTF8')),'hex') AS "definitionHash",
      owner_role.rolname AS owner, relation.relkind, relation.relpersistence AS persistence,
      relation.relrowsecurity AS "rowSecurity", relation.relforcerowsecurity AS "forceRowSecurity",
      relation.relispartition AS "isPartition", relation.reloptions AS options,
      information_view.check_option AS "checkOption"
    FROM pg_catalog.pg_class relation
      JOIN pg_catalog.pg_namespace namespace ON namespace.oid=relation.relnamespace
      JOIN pg_catalog.pg_roles owner_role ON owner_role.oid=relation.relowner
      JOIN pg_catalog.pg_attribute attribute ON attribute.attrelid=relation.oid
        AND attribute.attnum>0 AND NOT attribute.attisdropped
      LEFT JOIN information_schema.views information_view ON information_view.table_schema=namespace.nspname
        AND information_view.table_name=relation.relname
    WHERE namespace.nspname='public' AND relation.relname LIKE 'systema_diagnostics\\_%' ESCAPE '\\'
    GROUP BY relation.oid,owner_role.rolname,information_view.check_option
    ORDER BY relation.relname`)
  const expectedViewNames = Object.keys(expectedViews).sort()
  if (!same(viewRows.map(row => row.name), expectedViewNames)) {
    throw new Error("diagnostics view roster does not match this release")
  }
  for (const row of viewRows) {
    const contract = expectedViews[row.name]
    const options = [...(row.options ?? [])].sort()
    if (!same(row.columns, contract.columns) || row.definitionHash !== contract.definitionHash ||
        row.relkind !== "v" || row.persistence !== "p" || row.rowSecurity || row.forceRowSecurity ||
        row.isPartition || !same(options, ["security_barrier=true", "security_invoker=false"]) ||
        row.checkOption !== "NONE") {
      throw new Error(`diagnostics view ${row.name} does not match its fixed release contract`)
    }
  }

  const sourceNames = [...new Set(Object.values(expectedViews).flatMap(view => view.sources))].sort()
  const sourceRows = await client.$queryRawUnsafe<Array<{
    name: string; owner: string; relkind: string; persistence: string
    rowSecurity: boolean; forceRowSecurity: boolean; isPartition: boolean
  }>>(`
    SELECT relation.relname AS name, owner_role.rolname AS owner, relation.relkind,
      relation.relpersistence AS persistence, relation.relrowsecurity AS "rowSecurity",
      relation.relforcerowsecurity AS "forceRowSecurity", relation.relispartition AS "isPartition"
    FROM pg_catalog.pg_class relation
      JOIN pg_catalog.pg_namespace namespace ON namespace.oid=relation.relnamespace
      JOIN pg_catalog.pg_roles owner_role ON owner_role.oid=relation.relowner
    WHERE namespace.nspname='public' AND relation.relname IN (${literals(sourceNames)})
    ORDER BY relation.relname`)
  if (!same(sourceRows.map(row => row.name), sourceNames) || sourceRows.some(row =>
    row.relkind !== "r" || row.persistence !== "p" || row.rowSecurity || row.forceRowSecurity || row.isPartition)) {
    throw new Error("diagnostics sources are missing, substituted, non-permanent, or row-security filtered")
  }
  const sourceOwners = new Map(sourceRows.map(row => [row.name, row.owner]))
  const viewOwners = new Map(viewRows.map(row => [row.name, row.owner]))
  for (const [view, contract] of Object.entries(expectedViews)) {
    if (contract.sources.some(source => sourceOwners.get(source) !== viewOwners.get(view))) {
      throw new Error(`diagnostics view ${view} is not owned by every source-table owner`)
    }
  }

  const privateSchemas = await client.$queryRawUnsafe<Array<{
    owner: string; usage: boolean; create: boolean; acl: string[]
  }>>(`
    SELECT owner_role.rolname AS owner,
      pg_catalog.has_schema_privilege(current_user,namespace.oid,'USAGE') AS usage,
      pg_catalog.has_schema_privilege(current_user,namespace.oid,'CREATE') AS create,
      array_agg(COALESCE(grantee_role.rolname,'PUBLIC')||':'||
        acl.privilege_type||':'||acl.is_grantable::text
        ORDER BY COALESCE(grantee_role.rolname,'PUBLIC'),acl.privilege_type) AS acl
    FROM pg_catalog.pg_namespace namespace
      JOIN pg_catalog.pg_roles owner_role ON owner_role.oid=namespace.nspowner
      CROSS JOIN LATERAL pg_catalog.aclexplode(COALESCE(
        namespace.nspacl,pg_catalog.acldefault('n',namespace.nspowner))) acl
      LEFT JOIN pg_catalog.pg_roles grantee_role ON grantee_role.oid=acl.grantee
    WHERE namespace.nspname='systema_projection_private'
    GROUP BY namespace.oid,owner_role.rolname`)
  const releaseOwner = viewRows[0]?.owner
  if (privateSchemas.length !== 1 || privateSchemas[0].owner !== releaseOwner ||
      privateSchemas[0].usage || privateSchemas[0].create ||
      !same(privateSchemas[0].acl, [`${releaseOwner}:CREATE:false`, `${releaseOwner}:USAGE:false`])) {
    throw new Error("diagnostics helper namespace ownership or ACL does not match this release")
  }

  // Identity maps can hide byte-identical duplicates unless their source id remains a true key.
  const identityPrimaryKeys = await client.$queryRawUnsafe<Array<{
    qualifiedRelation: string; columns: string[]
  }>>(`
    SELECT namespace.nspname||'.'||relation.relname AS "qualifiedRelation",
      array_agg(attribute.attname ORDER BY key_column.ordinality) AS columns
    FROM pg_catalog.pg_constraint constraint_row
      JOIN pg_catalog.pg_class relation ON relation.oid=constraint_row.conrelid
      JOIN pg_catalog.pg_namespace namespace ON namespace.oid=relation.relnamespace
      CROSS JOIN LATERAL unnest(constraint_row.conkey) WITH ORDINALITY AS key_column(attnum,ordinality)
      JOIN pg_catalog.pg_attribute attribute ON attribute.attrelid=relation.oid
        AND attribute.attnum=key_column.attnum
    WHERE constraint_row.contype='p' AND namespace.nspname='public'
      AND relation.relname IN ('Agent','User','house','lineage')
    GROUP BY namespace.nspname,relation.relname ORDER BY 1`)
  const requiredIdentityKeys = ["public.Agent", "public.User", "public.house", "public.lineage"]
  if (identityPrimaryKeys.length !== requiredIdentityKeys.length ||
      identityPrimaryKeys.some((row, index) => row.qualifiedRelation !== requiredIdentityKeys[index] ||
        row.columns.length !== 1 || row.columns[0] !== "id")) {
    throw new Error("identity diagnostics sources do not retain their single-column id primary keys")
  }

  const functionRows = await client.$queryRawUnsafe<Array<{
    identity: string; definitionHash: string; owner: string; language: string; volatility: string
    parallel: string; securityDefiner: boolean; strict: boolean; config: string[] | null
    executable: boolean; acl: string[]
  }>>(`
    SELECT pg_catalog.regexp_replace(procedure.oid::pg_catalog.regprocedure::text,
      '^systema_projection_private\\.','') AS identity,
      pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
        pg_catalog.pg_get_functiondef(procedure.oid),'UTF8')),'hex') AS "definitionHash",
      owner_role.rolname AS owner, language.lanname AS language, procedure.provolatile AS volatility,
      procedure.proparallel AS parallel, procedure.prosecdef AS "securityDefiner",
      procedure.proisstrict AS strict, procedure.proconfig AS config,
      pg_catalog.has_function_privilege(current_user,procedure.oid,'EXECUTE') AS executable,
      array_agg(COALESCE(grantee_role.rolname,'PUBLIC')||':'||
        function_acl.privilege_type||':'||function_acl.is_grantable::text
        ORDER BY COALESCE(grantee_role.rolname,'PUBLIC'),function_acl.privilege_type) AS acl
    FROM pg_catalog.pg_proc procedure
      JOIN pg_catalog.pg_namespace namespace ON namespace.oid=procedure.pronamespace
      JOIN pg_catalog.pg_roles owner_role ON owner_role.oid=procedure.proowner
      JOIN pg_catalog.pg_language language ON language.oid=procedure.prolang
      CROSS JOIN LATERAL pg_catalog.aclexplode(COALESCE(
        procedure.proacl,pg_catalog.acldefault('f',procedure.proowner))) function_acl
      LEFT JOIN pg_catalog.pg_roles grantee_role ON grantee_role.oid=function_acl.grantee
    WHERE namespace.nspname='systema_projection_private'
    GROUP BY procedure.oid,owner_role.rolname,language.lanname ORDER BY identity`)
  const expectedFunctionNames = Object.keys(expectedFunctions).sort()
  if (!same(functionRows.map(row => row.identity), expectedFunctionNames)) {
    throw new Error("diagnostics helper function roster does not match this release")
  }
  for (const row of functionRows) {
    const contract = expectedFunctions[row.identity]
    if (row.definitionHash !== contract.definitionHash || row.owner !== releaseOwner ||
        row.language !== contract.language || row.volatility !== "i" || row.parallel !== "s" ||
        row.securityDefiner !== contract.securityDefiner || row.strict !== contract.strict || !row.executable ||
        !same([...(row.config ?? [])].sort(), [...(contract.config ?? ["search_path=pg_catalog"])].sort()) || !same(row.acl,
          [`${releaseOwner}:EXECUTE:false`, "systema_diagnostics:EXECUTE:false"].sort())) {
      throw new Error(`diagnostics helper ${row.identity} does not match its fixed release contract`)
    }
  }

  const mutating = await client.$queryRawUnsafe<Array<{ relation: string; privilege: string }>>(`
    SELECT namespace.nspname||'.'||relation.relname AS relation, privilege.name AS privilege
    FROM pg_catalog.pg_class relation
      JOIN pg_catalog.pg_namespace namespace ON namespace.oid=relation.relnamespace
      CROSS JOIN (VALUES ('INSERT'),('UPDATE'),('DELETE'),('TRUNCATE'),('REFERENCES'),('TRIGGER')) privilege(name)
    WHERE namespace.nspname<>'information_schema' AND namespace.nspname NOT LIKE 'pg\\_%' ESCAPE '\\'
      AND relation.relkind IN ('r','p','v','m','f')
      AND pg_catalog.has_table_privilege(current_user,relation.oid,privilege.name)`)
  if (mutating.length !== 0) throw new Error("systema_diagnostics has a mutating table privilege")

  const directSources = await client.$queryRawUnsafe<Array<{ relation: string }>>(`
    SELECT namespace.nspname||'.'||relation.relname AS relation
    FROM pg_catalog.pg_class relation JOIN pg_catalog.pg_namespace namespace ON namespace.oid=relation.relnamespace
    WHERE namespace.nspname='public' AND relation.relname IN (${literals(sourceNames)})
      AND (pg_catalog.has_table_privilege(current_user,relation.oid,'SELECT') OR
           pg_catalog.has_any_column_privilege(current_user,relation.oid,'SELECT')) ORDER BY 1`)
  if (directSources.length !== 0) {
    throw new Error("systema_diagnostics retains direct source-table SELECT capability")
  }

  const sequences = await client.$queryRawUnsafe<Array<{ sequence: string; privilege: string }>>(`
    SELECT namespace.nspname||'.'||relation.relname AS sequence, privilege.name AS privilege
    FROM pg_catalog.pg_class relation
      JOIN pg_catalog.pg_namespace namespace ON namespace.oid=relation.relnamespace
      CROSS JOIN (VALUES ('USAGE'),('SELECT'),('UPDATE')) privilege(name)
    WHERE namespace.nspname<>'information_schema' AND namespace.nspname NOT LIKE 'pg\\_%' ESCAPE '\\'
      AND relation.relkind='S' AND pg_catalog.has_sequence_privilege(current_user,relation.oid,privilege.name)`)
  if (sequences.length !== 0) throw new Error("systema_diagnostics has sequence privileges")

  const executableDefiners = await client.$queryRawUnsafe<Array<{ function: string }>>(`
    SELECT namespace.nspname||'.'||procedure.proname AS function
    FROM pg_catalog.pg_proc procedure JOIN pg_catalog.pg_namespace namespace ON namespace.oid=procedure.pronamespace
    WHERE namespace.nspname<>'information_schema' AND namespace.nspname NOT LIKE 'pg\\_%' ESCAPE '\\'
      AND procedure.prosecdef AND pg_catalog.has_schema_privilege(current_user,namespace.oid,'USAGE')
      AND pg_catalog.has_function_privilege(current_user,procedure.oid,'EXECUTE')`)
  if (executableDefiners.length !== 0) {
    throw new Error("systema_diagnostics can execute a user-schema security-definer function")
  }

  const columns = await client.$queryRawUnsafe<Array<{ qualifiedColumn: string }>>(`
    SELECT namespace.nspname||'.'||relation.relname||'.'||attribute.attname AS "qualifiedColumn"
    FROM pg_catalog.pg_class relation
      JOIN pg_catalog.pg_namespace namespace ON namespace.oid=relation.relnamespace
      JOIN pg_catalog.pg_attribute attribute ON attribute.attrelid=relation.oid
    WHERE namespace.nspname<>'information_schema' AND namespace.nspname NOT LIKE 'pg\\_%' ESCAPE '\\'
      AND relation.relkind IN ('r','p','v','m','f') AND attribute.attnum>0 AND NOT attribute.attisdropped
      AND pg_catalog.has_column_privilege(current_user,relation.oid,attribute.attnum,'SELECT') ORDER BY 1`)
  if (!same(columns.map(row => row.qualifiedColumn), DIAGNOSTICS_SELECT_COLUMNS)) {
    throw new Error("diagnostics effective SELECT columns do not match this release's exact allowlist")
  }
}
