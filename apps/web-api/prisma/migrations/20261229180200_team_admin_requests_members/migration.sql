-- LAB-3815. Apart from the table: see 20261229180000_team_member_role_joined_at.
-- AddForeignKey
ALTER TABLE "TeamAdminRequest" ADD CONSTRAINT "TeamAdminRequest_memberUid_fkey" FOREIGN KEY ("memberUid") REFERENCES "Member"("uid") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamAdminRequest" ADD CONSTRAINT "TeamAdminRequest_decidedByUid_fkey" FOREIGN KEY ("decidedByUid") REFERENCES "Member"("uid") ON DELETE SET NULL ON UPDATE CASCADE;
