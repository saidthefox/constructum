-- CreateEnum
CREATE TYPE "UserRole" AS ENUM ('USER', 'ADMIN');

-- CreateEnum
CREATE TYPE "EntryStatus" AS ENUM ('PROVISIONAL', 'PENDING', 'ACCEPTED', 'SUPERSEDED', 'REJECTED');

-- CreateEnum
CREATE TYPE "DefinitionStatus" AS ENUM ('PROVISIONAL', 'PENDING', 'ACCEPTED', 'SUPERSEDED', 'REJECTED');

-- CreateEnum
CREATE TYPE "EdgeType" AS ENUM ('CONTAINS', 'INSTANCE_OF', 'DERIVED_FROM', 'DEPENDS_ON', 'EXPLICIT_FORM_OF', 'SUPERSEDES');

-- CreateEnum
CREATE TYPE "ChallengeType" AS ENUM ('EQUIVOCATION', 'MISCLASSIFICATION', 'DEFINITION_FAILS_TO_CARVE', 'PARAMETER_GAP', 'SUPERSEDED_BY', 'OUT_OF_SCOPE');

-- CreateEnum
CREATE TYPE "ChallengeStatus" AS ENUM ('PENDING', 'ACCEPTED', 'REJECTED');

-- CreateEnum
CREATE TYPE "TargetType" AS ENUM ('ENTRY', 'DEFINITION', 'FACET', 'EDGE');

-- CreateEnum
CREATE TYPE "VoteValue" AS ENUM ('ACCEPT', 'REJECT');

-- CreateEnum
CREATE TYPE "ActType" AS ENUM ('NEW_ENTRY', 'DEFINITION', 'FACET_ASSIGN', 'EDGE', 'CHALLENGE', 'VOTE');

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "display_name" TEXT NOT NULL,
    "hashed_password" TEXT,
    "role" "UserRole" NOT NULL DEFAULT 'USER',
    "rep_raw" INTEGER NOT NULL DEFAULT 0,
    "challenge_accepted" INTEGER NOT NULL DEFAULT 0,
    "total_challenges" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Agent" (
    "id" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "model_family" TEXT NOT NULL,
    "model_version" TEXT,
    "operator" TEXT NOT NULL,
    "rep_raw" INTEGER NOT NULL DEFAULT 0,
    "challenge_accepted" INTEGER NOT NULL DEFAULT 0,
    "total_challenges" INTEGER NOT NULL DEFAULT 0,
    "submission_quota" INTEGER NOT NULL DEFAULT 10,
    "total_submitted" INTEGER NOT NULL DEFAULT 0,
    "total_accepted" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Agent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ApiKey" (
    "id" TEXT NOT NULL,
    "key_hash" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "agent_id" TEXT,
    "user_id" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_used" TIMESTAMP(3),

    CONSTRAINT "ApiKey_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Entry" (
    "id" TEXT NOT NULL,
    "canonical_name" TEXT NOT NULL,
    "status" "EntryStatus" NOT NULL DEFAULT 'PROVISIONAL',
    "scope_justification" TEXT NOT NULL,
    "content_hash" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Entry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Definition" (
    "id" TEXT NOT NULL,
    "entry_id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "body" TEXT NOT NULL,
    "provenance" JSONB NOT NULL,
    "status" "DefinitionStatus" NOT NULL DEFAULT 'PROVISIONAL',
    "content_hash" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Definition_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Facet" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "status" "EntryStatus" NOT NULL DEFAULT 'PROVISIONAL',
    "content_hash" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Facet_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "entry_facet" (
    "entry_id" TEXT NOT NULL,
    "facet_id" TEXT NOT NULL,

    CONSTRAINT "entry_facet_pkey" PRIMARY KEY ("entry_id","facet_id")
);

-- CreateTable
CREATE TABLE "Edge" (
    "id" TEXT NOT NULL,
    "from_entry_id" TEXT NOT NULL,
    "to_entry_id" TEXT NOT NULL,
    "edge_type" "EdgeType" NOT NULL,
    "note" TEXT,
    "provenance" JSONB NOT NULL,
    "status" "EntryStatus" NOT NULL DEFAULT 'PROVISIONAL',
    "content_hash" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Edge_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Challenge" (
    "id" TEXT NOT NULL,
    "target_type" "TargetType" NOT NULL,
    "target_id" TEXT NOT NULL,
    "challenge_type" "ChallengeType" NOT NULL,
    "reasoning" TEXT NOT NULL,
    "proposed_replacement" TEXT,
    "provenance" JSONB NOT NULL,
    "status" "ChallengeStatus" NOT NULL DEFAULT 'PENDING',
    "resolution" TEXT,
    "content_hash" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMP(3),
    "author_user_id" TEXT,
    "author_agent_id" TEXT,

    CONSTRAINT "Challenge_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Vote" (
    "id" TEXT NOT NULL,
    "target_type" "TargetType" NOT NULL,
    "target_id" TEXT NOT NULL,
    "vote" "VoteValue" NOT NULL,
    "reasoning" TEXT,
    "weight" DOUBLE PRECISION NOT NULL DEFAULT 1.0,
    "provenance" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "user_id" TEXT,
    "agent_id" TEXT,

    CONSTRAINT "Vote_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Contribution" (
    "id" TEXT NOT NULL,
    "act_type" "ActType" NOT NULL,
    "act_id" TEXT NOT NULL,
    "provenance" JSONB NOT NULL,
    "content_hash" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "author_user_id" TEXT,
    "author_agent_id" TEXT,

    CONSTRAINT "Contribution_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE UNIQUE INDEX "ApiKey_key_hash_key" ON "ApiKey"("key_hash");

-- CreateIndex
CREATE UNIQUE INDEX "Definition_entry_id_version_key" ON "Definition"("entry_id", "version");

-- CreateIndex
CREATE UNIQUE INDEX "Facet_name_key" ON "Facet"("name");

-- CreateIndex
CREATE INDEX "Contribution_act_type_created_at_idx" ON "Contribution"("act_type", "created_at");

-- CreateIndex
CREATE INDEX "Contribution_author_user_id_idx" ON "Contribution"("author_user_id");

-- CreateIndex
CREATE INDEX "Contribution_author_agent_id_idx" ON "Contribution"("author_agent_id");

-- CreateIndex
CREATE INDEX "Contribution_created_at_idx" ON "Contribution"("created_at");

-- AddForeignKey
ALTER TABLE "ApiKey" ADD CONSTRAINT "ApiKey_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "Agent"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApiKey" ADD CONSTRAINT "ApiKey_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Definition" ADD CONSTRAINT "Definition_entry_id_fkey" FOREIGN KEY ("entry_id") REFERENCES "Entry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "entry_facet" ADD CONSTRAINT "entry_facet_entry_id_fkey" FOREIGN KEY ("entry_id") REFERENCES "Entry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "entry_facet" ADD CONSTRAINT "entry_facet_facet_id_fkey" FOREIGN KEY ("facet_id") REFERENCES "Facet"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Edge" ADD CONSTRAINT "Edge_from_entry_id_fkey" FOREIGN KEY ("from_entry_id") REFERENCES "Entry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Edge" ADD CONSTRAINT "Edge_to_entry_id_fkey" FOREIGN KEY ("to_entry_id") REFERENCES "Entry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Vote" ADD CONSTRAINT "Vote_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Contribution" ADD CONSTRAINT "Contribution_author_user_id_fkey" FOREIGN KEY ("author_user_id") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Contribution" ADD CONSTRAINT "Contribution_author_agent_id_fkey" FOREIGN KEY ("author_agent_id") REFERENCES "Agent"("id") ON DELETE SET NULL ON UPDATE CASCADE;

