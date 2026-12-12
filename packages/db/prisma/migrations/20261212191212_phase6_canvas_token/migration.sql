-- CreateTable
CREATE TABLE "course_pages" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "integration_id" UUID NOT NULL,
    "course_id" UUID NOT NULL,
    "external_id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body_text" TEXT,
    "body_links" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "html_url" TEXT,
    "provider_updated_at" TIMESTAMPTZ(3),
    "available" BOOLEAN NOT NULL DEFAULT true,
    "version_hash" TEXT NOT NULL,
    "synced_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "course_pages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "calendar_items" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "integration_id" UUID NOT NULL,
    "course_id" UUID NOT NULL,
    "external_id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description_text" TEXT,
    "start_at" TIMESTAMPTZ(3),
    "end_at" TIMESTAMPTZ(3),
    "all_day" BOOLEAN NOT NULL DEFAULT false,
    "all_day_date" DATE,
    "html_url" TEXT,
    "available" BOOLEAN NOT NULL DEFAULT true,
    "version_hash" TEXT NOT NULL,
    "synced_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "calendar_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "course_pages_user_id_course_id_idx" ON "course_pages"("user_id", "course_id");

-- CreateIndex
CREATE UNIQUE INDEX "course_pages_integration_id_external_id_key" ON "course_pages"("integration_id", "external_id");

-- CreateIndex
CREATE UNIQUE INDEX "course_pages_user_id_id_key" ON "course_pages"("user_id", "id");

-- CreateIndex
CREATE INDEX "calendar_items_user_id_start_at_idx" ON "calendar_items"("user_id", "start_at");

-- CreateIndex
CREATE UNIQUE INDEX "calendar_items_integration_id_external_id_key" ON "calendar_items"("integration_id", "external_id");

-- CreateIndex
CREATE UNIQUE INDEX "calendar_items_user_id_id_key" ON "calendar_items"("user_id", "id");

-- AddForeignKey
ALTER TABLE "course_pages" ADD CONSTRAINT "course_pages_user_id_integration_id_fkey" FOREIGN KEY ("user_id", "integration_id") REFERENCES "integrations"("user_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "course_pages" ADD CONSTRAINT "course_pages_user_id_course_id_fkey" FOREIGN KEY ("user_id", "course_id") REFERENCES "courses"("user_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "calendar_items" ADD CONSTRAINT "calendar_items_user_id_integration_id_fkey" FOREIGN KEY ("user_id", "integration_id") REFERENCES "integrations"("user_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "calendar_items" ADD CONSTRAINT "calendar_items_user_id_course_id_fkey" FOREIGN KEY ("user_id", "course_id") REFERENCES "courses"("user_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
