-- Law 39 conformance: a separately filed label is a confirmed act and therefore belongs on
-- the same attestation/contest ladder as entries, definitions, and edges.
ALTER TYPE "TargetType" ADD VALUE IF NOT EXISTS 'LABEL';
