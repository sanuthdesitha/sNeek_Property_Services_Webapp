-- Cleaning focus applies to chosen job types (2026-12-18). Existing focus
-- periods become short-stay turnover only, the new default.
ALTER TABLE "CleaningFocus" ADD COLUMN "jobTypes" "JobType"[] NOT NULL DEFAULT ARRAY['AIRBNB_TURNOVER']::"JobType"[];
