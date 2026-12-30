-- LAB-3815: an open request is closed for good when its member leaves the team, their role ends or they become a lead.
-- Many paths write these rows, so the database does it, and joining again does not open the request.
CREATE FUNCTION close_team_admin_requests_of_role() RETURNS TRIGGER AS $$
BEGIN
  -- The back office deletes the role rows of a member and writes them again in one transaction: they did not leave.
  IF TG_OP = 'DELETE' AND EXISTS (
    SELECT 1 FROM "TeamMemberRole" WHERE "memberUid" = OLD."memberUid" AND "teamUid" = OLD."teamUid"
  ) THEN
    RETURN NULL;
  END IF;
  UPDATE "TeamAdminRequest" SET "status" = 'CLOSED', "decidedAt" = now() AT TIME ZONE 'UTC'
  WHERE "memberUid" = OLD."memberUid" AND "teamUid" = OLD."teamUid" AND "status" = 'OPEN';
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

-- At the end of the transaction, when it is known whether the row was written again.
CREATE CONSTRAINT TRIGGER close_team_admin_requests_on_leave
AFTER DELETE ON "TeamMemberRole"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION close_team_admin_requests_of_role();

-- LEAST ignores NULL: an end date that has passed is set, or taken away again.
CREATE TRIGGER close_team_admin_requests_on_role_change
AFTER UPDATE OF "endDate", "teamLead" ON "TeamMemberRole"
FOR EACH ROW
WHEN (
  (NEW."teamLead" AND NOT OLD."teamLead")
  OR (OLD."endDate" IS DISTINCT FROM NEW."endDate" AND LEAST(OLD."endDate", NEW."endDate") <= now() AT TIME ZONE 'UTC')
)
EXECUTE FUNCTION close_team_admin_requests_of_role();
