-- Candidates page view permission (LAB-3812).
-- Granted through the Directory Admin policy and the founder policies.
-- Idempotent: safe if the permission or a policy grant already exists.

BEGIN;

INSERT INTO "Permission" ("uid", "code", "module", "description", "createdAt", "updatedAt")
SELECT
  'candidates.view',
  'candidates.view',
  'Job Board',
  'View the Candidates page',
  NOW(),
  NOW()
WHERE NOT EXISTS (
  SELECT 1
  FROM "Permission"
  WHERE "code" = 'candidates.view'
);

INSERT INTO "PolicyPermission" ("uid", "policyUid", "permissionUid", "createdAt")
SELECT
  'pp_' || md5(p."uid" || ':' || perm."uid"),
  p."uid",
  perm."uid",
  NOW()
FROM "Policy" p
JOIN "Permission" perm ON perm."code" = 'candidates.view'
WHERE p."code" IN (
  'directory_admin_pl_internal',
  'founder_plc_plvs',
  'founder_plc_crypto',
  'founder_plc_founder_forge',
  'founder_plc_neuro',
  'founder_pln_close_contributor',
  'founder_plc_other',
  'founder_pln_other'
)
ON CONFLICT ("policyUid", "permissionUid") DO NOTHING;

COMMIT;
