-- LAB-3784: marks a stored CV that an admin's re-read has taken. A new column without a default; no stored value changes.

-- AlterTable
ALTER TABLE "MemberCvImport" ADD COLUMN     "reparsedAt" TIMESTAMP(3);
