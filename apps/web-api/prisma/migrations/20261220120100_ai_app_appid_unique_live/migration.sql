-- One live app per appId across all members (appId decides the host and release name). A DELETED row releases the claim.
-- Fails if two live rows already share an appId; resolve those first.
CREATE UNIQUE INDEX "AiApp_appId_live_key" ON "AiApp"("appId") WHERE "status" <> 'DELETED';
