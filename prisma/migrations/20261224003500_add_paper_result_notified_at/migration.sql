-- Track when selection result emails were sent to prevent duplicate notifications.
ALTER TABLE "PaperSubmission"
  ADD COLUMN IF NOT EXISTS "resultNotifiedAt" TIMESTAMP(3);
