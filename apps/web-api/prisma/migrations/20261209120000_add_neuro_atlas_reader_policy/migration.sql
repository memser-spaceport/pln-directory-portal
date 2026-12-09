-- Neuro Atlas reader (LAB-3563). Atlas signs readers in through LabOS and reads their permissions
-- from the sign-in redeem response. The policy is assigned on sign-up from Atlas, also to members
-- who are not approved yet, and gives nothing in the directory.
-- Idempotent: safe if the permission, the policy or the grant already exists.

BEGIN;

INSERT INTO "Permission" ("uid", "code", "description", "module", "createdAt", "updatedAt")
SELECT 'neuro_atlas.comment', 'neuro_atlas.comment', 'Comment on Neuro Atlas charts', 'Neuro Atlas', NOW(), NOW()
WHERE NOT EXISTS (SELECT 1 FROM "Permission" WHERE "code" = 'neuro_atlas.comment');

INSERT INTO "Policy" ("uid", "code", "name", "description", "role", "group", "isSystem", "hidden", "createdAt", "updatedAt")
VALUES (
  'policy_neuro_atlas_reader',
  'neuro_atlas_reader',
  'Neuro Atlas Reader',
  'Readers who signed up from Neuro Atlas. They can comment on Atlas charts; no directory access.',
  'Neuro Atlas Reader',
  'Neuro Atlas',
  true,
  false,
  NOW(),
  NOW()
)
ON CONFLICT ("code") DO NOTHING;

INSERT INTO "PolicyPermission" ("uid", "policyUid", "permissionUid", "createdAt")
SELECT
  'pp_neuro_atlas_reader_comment',
  p."uid",
  perm."uid",
  NOW()
FROM "Policy" p
JOIN "Permission" perm ON perm."code" = 'neuro_atlas.comment'
WHERE p."code" = 'neuro_atlas_reader'
ON CONFLICT ("policyUid", "permissionUid") DO NOTHING;

COMMIT;
