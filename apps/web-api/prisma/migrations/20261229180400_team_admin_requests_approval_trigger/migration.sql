-- LAB-3815: an open request is closed for good when its member loses approval. Not every path that changes the state
-- writes a MemberApprovalEvent, so the database does it.
CREATE FUNCTION close_team_admin_requests_of_approval() RETURNS TRIGGER AS $$
BEGIN
  UPDATE "TeamAdminRequest" SET "status" = 'CLOSED', "decidedAt" = now() AT TIME ZONE 'UTC'
  WHERE "memberUid" = OLD."memberUid" AND "status" = 'OPEN';
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER close_team_admin_requests_on_approval_change
AFTER UPDATE OF "state" ON "MemberApproval"
FOR EACH ROW
WHEN (OLD."state" IN ('APPROVED', 'VERIFIED') AND NEW."state" NOT IN ('APPROVED', 'VERIFIED'))
EXECUTE FUNCTION close_team_admin_requests_of_approval();
