-- Phase 8 (plan v2 §4.5): confirmed tests, study packs, schedules and local practice attempts.

-- CreateEnum
CREATE TYPE "TestSource" AS ENUM ('canvas_quiz', 'calendar_event', 'google_task', 'manual');

-- CreateEnum
CREATE TYPE "StudyScheduleStatus" AS ENUM ('scheduled', 'unscheduled', 'no_time');

-- CreateEnum
CREATE TYPE "StudyItemKind" AS ENUM ('explanation', 'flashcard', 'practice_question');

-- AlterEnum
ALTER TYPE "ProposalAction" ADD VALUE 'study.generate';

-- AlterTable
ALTER TABLE "proposals" ADD COLUMN     "test_id" UUID,
ALTER COLUMN "task_id" DROP NOT NULL;

-- CreateTable
CREATE TABLE "tests" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "course_id" UUID,
    "title" TEXT NOT NULL,
    "source" "TestSource" NOT NULL,
    "source_id" UUID,
    "starts_at" TIMESTAMPTZ(3),
    "test_date" DATE,
    "topics" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "study_plans" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "test_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "topics" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "limitations" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "schedule_status" "StudyScheduleStatus" NOT NULL,
    "schedule_note" TEXT,
    "schedule_limit" TIMESTAMPTZ(3),
    "scheduled_at" TIMESTAMPTZ(3) NOT NULL,
    "simulated" BOOLEAN NOT NULL,
    "model" TEXT NOT NULL,
    "prompt_version" TEXT NOT NULL,
    "details" JSONB NOT NULL DEFAULT '{}',
    "execution_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "study_plans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "study_items" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "plan_id" UUID NOT NULL,
    "kind" "StudyItemKind" NOT NULL,
    "position" INTEGER NOT NULL,
    "topic" TEXT,
    "content" JSONB NOT NULL,
    "source_refs" JSONB NOT NULL DEFAULT '[]',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "study_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "study_sessions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "plan_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "starts_at" TIMESTAMPTZ(3) NOT NULL,
    "ends_at" TIMESTAMPTZ(3) NOT NULL,
    "focus" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "study_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "study_attempts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "plan_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "answer" TEXT NOT NULL,
    "correct" BOOLEAN NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "study_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "tests_user_id_created_at_idx" ON "tests"("user_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "tests_user_id_id_key" ON "tests"("user_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "tests_user_id_source_source_id_key" ON "tests"("user_id", "source", "source_id");

-- CreateIndex
CREATE INDEX "study_plans_user_id_test_id_created_at_idx" ON "study_plans"("user_id", "test_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "study_plans_user_id_id_key" ON "study_plans"("user_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "study_plans_test_id_version_key" ON "study_plans"("test_id", "version");

-- CreateIndex
CREATE UNIQUE INDEX "study_plans_user_id_execution_id_key" ON "study_plans"("user_id", "execution_id");

-- CreateIndex
CREATE UNIQUE INDEX "study_items_user_id_id_key" ON "study_items"("user_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "study_items_plan_id_kind_position_key" ON "study_items"("plan_id", "kind", "position");

-- CreateIndex
CREATE UNIQUE INDEX "study_sessions_user_id_id_key" ON "study_sessions"("user_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "study_sessions_plan_id_position_key" ON "study_sessions"("plan_id", "position");

-- CreateIndex
CREATE INDEX "study_attempts_user_id_plan_id_created_at_idx" ON "study_attempts"("user_id", "plan_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "study_attempts_user_id_id_key" ON "study_attempts"("user_id", "id");

-- CreateIndex
CREATE INDEX "proposals_user_id_test_id_created_at_idx" ON "proposals"("user_id", "test_id", "created_at");

-- AddForeignKey
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_user_id_test_id_fkey" FOREIGN KEY ("user_id", "test_id") REFERENCES "tests"("user_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tests" ADD CONSTRAINT "tests_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tests" ADD CONSTRAINT "tests_user_id_course_id_fkey" FOREIGN KEY ("user_id", "course_id") REFERENCES "courses"("user_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "study_plans" ADD CONSTRAINT "study_plans_user_id_test_id_fkey" FOREIGN KEY ("user_id", "test_id") REFERENCES "tests"("user_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "study_plans" ADD CONSTRAINT "study_plans_user_id_execution_id_fkey" FOREIGN KEY ("user_id", "execution_id") REFERENCES "executions"("user_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "study_items" ADD CONSTRAINT "study_items_user_id_plan_id_fkey" FOREIGN KEY ("user_id", "plan_id") REFERENCES "study_plans"("user_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "study_sessions" ADD CONSTRAINT "study_sessions_user_id_plan_id_fkey" FOREIGN KEY ("user_id", "plan_id") REFERENCES "study_plans"("user_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "study_attempts" ADD CONSTRAINT "study_attempts_user_id_plan_id_fkey" FOREIGN KEY ("user_id", "plan_id") REFERENCES "study_plans"("user_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "study_attempts" ADD CONSTRAINT "study_attempts_user_id_item_id_fkey" FOREIGN KEY ("user_id", "item_id") REFERENCES "study_items"("user_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;


-- A proposal is for exactly one subject: a task (assignment help) or a test (test prep).
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_one_subject_check"
  CHECK (("task_id" IS NULL) <> ("test_id" IS NULL));

-- A known test is either an exact time or a date, never both.
ALTER TABLE "tests" ADD CONSTRAINT "tests_one_date_kind_check"
  CHECK ("starts_at" IS NULL OR "test_date" IS NULL);

-- Study blocks have a positive length.
ALTER TABLE "study_sessions" ADD CONSTRAINT "study_sessions_positive_check"
  CHECK ("ends_at" > "starts_at");
