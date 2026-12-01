-- CreateEnum
CREATE TYPE "AssistanceMode" AS ENUM ('unknown', 'permitted', 'limited', 'prohibited');

-- CreateEnum
CREATE TYPE "SourceKind" AS ENUM ('google_task', 'canvas_assignment', 'manual_context', 'assistance_policy', 'student_text');

-- CreateEnum
CREATE TYPE "ProposalAction" AS ENUM ('assignment.explain', 'assignment.outline', 'assignment.draft', 'assignment.review');

-- CreateEnum
CREATE TYPE "ProposalStatus" AS ENUM ('draft', 'pending', 'approved', 'executing', 'succeeded', 'failed', 'unknown_outcome', 'expired', 'cancelled', 'invalidated', 'rejected');

-- CreateEnum
CREATE TYPE "ApprovalDecision" AS ENUM ('approved', 'rejected');

-- CreateEnum
CREATE TYPE "ExecutionStatus" AS ENUM ('queued', 'running', 'succeeded', 'failed', 'unknown_outcome', 'cancelled', 'invalidated', 'expired');

-- CreateEnum
CREATE TYPE "ArtifactKind" AS ENUM ('explanation', 'outline', 'draft', 'review');

-- CreateEnum
CREATE TYPE "ArtifactOrigin" AS ENUM ('ai', 'student_edit');

-- CreateEnum
CREATE TYPE "ArtifactReviewStatus" AS ENUM ('unreviewed', 'reviewed');

-- CreateEnum
CREATE TYPE "AiUsageState" AS ENUM ('reserved', 'settled', 'released');

-- CreateTable
CREATE TABLE "assistance_policies" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "task_id" UUID NOT NULL,
    "mode" "AssistanceMode" NOT NULL DEFAULT 'unknown',
    "policy_note" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "version_hash" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "assistance_policies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "source_snapshots" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "kind" "SourceKind" NOT NULL,
    "source_id" UUID NOT NULL,
    "content_hash" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "canonical_url" TEXT,
    "captured_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "source_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "proposals" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "task_id" UUID NOT NULL,
    "lineage_id" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "action" "ProposalAction" NOT NULL,
    "status" "ProposalStatus" NOT NULL DEFAULT 'pending',
    "payload" JSONB NOT NULL,
    "payload_hash" TEXT NOT NULL,
    "cost_ceiling_usd" DECIMAL(10,4) NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "prompt_version" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "status_reason" TEXT,
    "status_changed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "proposals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "proposal_sources" (
    "user_id" UUID NOT NULL,
    "proposal_id" UUID NOT NULL,
    "snapshot_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,

    CONSTRAINT "proposal_sources_pkey" PRIMARY KEY ("proposal_id","snapshot_id")
);

-- CreateTable
CREATE TABLE "approvals" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "proposal_id" UUID NOT NULL,
    "payload_hash" TEXT NOT NULL,
    "decision" "ApprovalDecision" NOT NULL,
    "actor" TEXT NOT NULL,
    "session_id" TEXT NOT NULL,
    "decided_at" TIMESTAMPTZ(3) NOT NULL,
    "expires_at" TIMESTAMPTZ(3),
    "consumed_at" TIMESTAMPTZ(3),
    "request_id" TEXT,

    CONSTRAINT "approvals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "executions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "proposal_id" UUID NOT NULL,
    "approval_id" UUID NOT NULL,
    "execution_key" TEXT NOT NULL,
    "job_id" UUID,
    "status" "ExecutionStatus" NOT NULL DEFAULT 'queued',
    "payload_hash" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "cancel_requested" BOOLEAN NOT NULL DEFAULT false,
    "model_call_started_at" TIMESTAMPTZ(3),
    "model_call_finished_at" TIMESTAMPTZ(3),
    "started_at" TIMESTAMPTZ(3),
    "finished_at" TIMESTAMPTZ(3),
    "safe_error_code" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "executions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "artifacts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "task_id" UUID NOT NULL,
    "kind" "ArtifactKind" NOT NULL,
    "version" INTEGER NOT NULL,
    "origin" "ArtifactOrigin" NOT NULL,
    "title" TEXT NOT NULL,
    "content_markdown" TEXT NOT NULL,
    "details" JSONB NOT NULL,
    "execution_id" UUID,
    "parent_artifact_id" UUID,
    "model" TEXT,
    "prompt_version" TEXT,
    "review_status" "ArtifactReviewStatus" NOT NULL DEFAULT 'unreviewed',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "artifacts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_usage" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "execution_id" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "state" "AiUsageState" NOT NULL DEFAULT 'reserved',
    "reserved_usd" DECIMAL(10,4) NOT NULL,
    "actual_usd" DECIMAL(10,4),
    "input_tokens" INTEGER,
    "output_tokens" INTEGER,
    "calls" INTEGER NOT NULL DEFAULT 0,
    "reserved_at" TIMESTAMPTZ(3) NOT NULL,
    "settled_at" TIMESTAMPTZ(3),

    CONSTRAINT "ai_usage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "idempotency_keys" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "route" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "request_hash" TEXT NOT NULL,
    "response_status" INTEGER NOT NULL,
    "response_body" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "idempotency_keys_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "assistance_policies_task_id_key" ON "assistance_policies"("task_id");

-- CreateIndex
CREATE UNIQUE INDEX "assistance_policies_user_id_task_id_key" ON "assistance_policies"("user_id", "task_id");

-- CreateIndex
CREATE UNIQUE INDEX "source_snapshots_user_id_id_key" ON "source_snapshots"("user_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "source_snapshots_user_id_kind_source_id_content_hash_key" ON "source_snapshots"("user_id", "kind", "source_id", "content_hash");

-- CreateIndex
CREATE INDEX "proposals_user_id_task_id_created_at_idx" ON "proposals"("user_id", "task_id", "created_at");

-- CreateIndex
CREATE INDEX "proposals_status_expires_at_idx" ON "proposals"("status", "expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "proposals_user_id_id_key" ON "proposals"("user_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "proposals_lineage_id_revision_key" ON "proposals"("lineage_id", "revision");

-- CreateIndex
CREATE UNIQUE INDEX "approvals_proposal_id_key" ON "approvals"("proposal_id");

-- CreateIndex
CREATE UNIQUE INDEX "approvals_user_id_id_key" ON "approvals"("user_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "approvals_user_id_proposal_id_key" ON "approvals"("user_id", "proposal_id");

-- CreateIndex
CREATE UNIQUE INDEX "executions_proposal_id_key" ON "executions"("proposal_id");

-- CreateIndex
CREATE UNIQUE INDEX "executions_approval_id_key" ON "executions"("approval_id");

-- CreateIndex
CREATE UNIQUE INDEX "executions_user_id_id_key" ON "executions"("user_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "executions_user_id_execution_key_key" ON "executions"("user_id", "execution_key");

-- CreateIndex
CREATE UNIQUE INDEX "executions_user_id_proposal_id_key" ON "executions"("user_id", "proposal_id");

-- CreateIndex
CREATE UNIQUE INDEX "executions_user_id_approval_id_key" ON "executions"("user_id", "approval_id");

-- CreateIndex
CREATE INDEX "artifacts_user_id_task_id_created_at_idx" ON "artifacts"("user_id", "task_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "artifacts_user_id_id_key" ON "artifacts"("user_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "artifacts_task_id_kind_version_key" ON "artifacts"("task_id", "kind", "version");

-- CreateIndex
CREATE UNIQUE INDEX "ai_usage_execution_id_key" ON "ai_usage"("execution_id");

-- CreateIndex
CREATE INDEX "ai_usage_reserved_at_idx" ON "ai_usage"("reserved_at");

-- CreateIndex
CREATE INDEX "ai_usage_user_id_reserved_at_idx" ON "ai_usage"("user_id", "reserved_at");

-- CreateIndex
CREATE UNIQUE INDEX "ai_usage_user_id_execution_id_key" ON "ai_usage"("user_id", "execution_id");

-- CreateIndex
CREATE INDEX "idempotency_keys_expires_at_idx" ON "idempotency_keys"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "idempotency_keys_user_id_route_key_key" ON "idempotency_keys"("user_id", "route", "key");

-- AddForeignKey
ALTER TABLE "assistance_policies" ADD CONSTRAINT "assistance_policies_user_id_task_id_fkey" FOREIGN KEY ("user_id", "task_id") REFERENCES "tasks"("user_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "source_snapshots" ADD CONSTRAINT "source_snapshots_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_user_id_task_id_fkey" FOREIGN KEY ("user_id", "task_id") REFERENCES "tasks"("user_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "proposal_sources" ADD CONSTRAINT "proposal_sources_user_id_proposal_id_fkey" FOREIGN KEY ("user_id", "proposal_id") REFERENCES "proposals"("user_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "proposal_sources" ADD CONSTRAINT "proposal_sources_user_id_snapshot_id_fkey" FOREIGN KEY ("user_id", "snapshot_id") REFERENCES "source_snapshots"("user_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_user_id_proposal_id_fkey" FOREIGN KEY ("user_id", "proposal_id") REFERENCES "proposals"("user_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "executions" ADD CONSTRAINT "executions_user_id_proposal_id_fkey" FOREIGN KEY ("user_id", "proposal_id") REFERENCES "proposals"("user_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "executions" ADD CONSTRAINT "executions_user_id_approval_id_fkey" FOREIGN KEY ("user_id", "approval_id") REFERENCES "approvals"("user_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "artifacts" ADD CONSTRAINT "artifacts_user_id_task_id_fkey" FOREIGN KEY ("user_id", "task_id") REFERENCES "tasks"("user_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "artifacts" ADD CONSTRAINT "artifacts_user_id_execution_id_fkey" FOREIGN KEY ("user_id", "execution_id") REFERENCES "executions"("user_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_user_id_execution_id_fkey" FOREIGN KEY ("user_id", "execution_id") REFERENCES "executions"("user_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
