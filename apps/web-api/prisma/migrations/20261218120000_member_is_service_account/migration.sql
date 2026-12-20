-- LAB-3669: service accounts are regular members hidden from people lists.
-- Adding a NOT NULL boolean with a constant default does not rewrite existing rows.

-- AlterTable
ALTER TABLE "Member" ADD COLUMN "isServiceAccount" BOOLEAN NOT NULL DEFAULT false;
