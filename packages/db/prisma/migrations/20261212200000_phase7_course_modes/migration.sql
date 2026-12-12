-- Phase 7 (plan v2): per-course AI modes replace per-task assistance policies.

-- CreateEnum
CREATE TYPE "CourseMode" AS ENUM ('off', 'outline_only', 'drafts_on');

-- AlterEnum
ALTER TYPE "SourceKind" ADD VALUE 'course_page';

-- AlterEnum
ALTER TYPE "ProposalAction" ADD VALUE 'assignment.sources';

-- AlterEnum
ALTER TYPE "ArtifactKind" ADD VALUE 'sources';

-- AlterTable
ALTER TABLE "preferences" ADD COLUMN     "no_course_mode" "CourseMode" NOT NULL DEFAULT 'outline_only';

-- CreateTable
CREATE TABLE "course_ai_modes" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "course_id" UUID NOT NULL,
    "mode" "CourseMode" NOT NULL DEFAULT 'outline_only',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "course_ai_modes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "course_ai_modes_course_id_key" ON "course_ai_modes"("course_id");

-- CreateIndex
CREATE UNIQUE INDEX "course_ai_modes_user_id_course_id_key" ON "course_ai_modes"("user_id", "course_id");

-- AddForeignKey
ALTER TABLE "course_ai_modes" ADD CONSTRAINT "course_ai_modes_user_id_course_id_fkey" FOREIGN KEY ("user_id", "course_id") REFERENCES "courses"("user_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Data migration. A course becomes "off" when the owner marked any task linked to one of its
-- assignments as "prohibited". Nothing is upgraded: "permitted" does not become "drafts on",
-- because turning drafts on is the owner's own statement about the course. Every other course
-- keeps the default, "outline only".
INSERT INTO "course_ai_modes" ("user_id", "course_id", "mode")
SELECT DISTINCT a."user_id", a."course_id", 'off'::"CourseMode"
FROM "assistance_policies" p
JOIN "task_links" l ON l."user_id" = p."user_id" AND l."task_id" = p."task_id"
JOIN "assignments" a ON a."user_id" = l."user_id" AND a."id" = l."assignment_id"
WHERE p."mode" = 'prohibited';

-- Tasks not linked to any assignment use the "No course" mode: it becomes "off" when any such
-- task was marked "prohibited".
UPDATE "preferences" SET "no_course_mode" = 'off'
WHERE "user_id" IN (
  SELECT p."user_id"
  FROM "assistance_policies" p
  LEFT JOIN "task_links" l ON l."user_id" = p."user_id" AND l."task_id" = p."task_id"
  WHERE l."task_id" IS NULL AND p."mode" = 'prohibited'
);

-- DropForeignKey
ALTER TABLE "assistance_policies" DROP CONSTRAINT "assistance_policies_user_id_task_id_fkey";

-- DropTable
DROP TABLE "assistance_policies";

-- DropEnum
DROP TYPE "AssistanceMode";
