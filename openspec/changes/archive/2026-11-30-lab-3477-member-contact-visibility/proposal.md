## Why

AI search (and the LabOS agent, which uses the same tools) listed every social handle of a member to any signed-in caller, even when the member's privacy settings hide them and the member page does not show them to that viewer (LAB-3477). Its search also matched on email and every handle, so a caller could check whether an email or handle belongs to a member. MCP `get_member` returned every contact field the same way.

## What Changes

- One backend rule for which contact fields a viewer may see, copied from the member page: self sees all, no `member.contacts.read` sees none, a directory admin sees all, anyone else sees a field unless its `show*` setting is `false`.
- The `getMembers` AI search tool lists only those handles, and matches a search on an email or handle only where the viewer may see it.
- MCP `get_member` sets hidden contact fields to `null`.

## Capabilities

### Modified Capabilities

- `ai-search`: `getMembers` contact output and search matching.
- `mcp-scopes`: `get_member` contact fields.

## Impact

- `apps/web-api/src/members/member-contact-visibility.ts` (new), `husky/tools/members.tool.ts`, `mcp/mcp-directory-viewer.ts`, `mcp/mcp-directory-tools.ts`.
- No API contract or schema change. Each `getMembers` call reads the caller's effective permissions once.
