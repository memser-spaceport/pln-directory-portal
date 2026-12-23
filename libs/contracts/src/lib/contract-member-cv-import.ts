import { initContract } from '@ts-rest/core';
import { getAPIVersionAsPath } from '../utils/versioned-path';
import {
  ApplyMemberCvImportSchema,
  ApplyMemberCvImportResponseSchema,
  MemberCvImportAcceptedSchema,
  MemberCvImportLatestSchema,
} from '../schema/member-cv-import';
import { CvReparseRequestSchema, CvReparseResponseSchema } from '../schema/member-cv-reparse';

const contract = initContract();

export const apiMemberCvImports = contract.router({
  uploadMemberCvImport: {
    method: 'POST',
    path: `${getAPIVersionAsPath('1')}/members/:uid/cv-imports`,
    body: contract.body<unknown>(),
    responses: {
      202: MemberCvImportAcceptedSchema,
    },
    summary: 'Upload a CV PDF and start an asynchronous parse',
  },
  getLatestMemberCvImport: {
    method: 'GET',
    path: `${getAPIVersionAsPath('1')}/members/:uid/cv-imports/latest`,
    responses: {
      200: MemberCvImportLatestSchema,
    },
    summary: 'Get the latest CV upload/parse status and stored file for a member',
  },
  applyMemberCvImport: {
    method: 'POST',
    path: `${getAPIVersionAsPath('1')}/members/:uid/cv-imports/apply`,
    body: ApplyMemberCvImportSchema,
    responses: {
      200: ApplyMemberCvImportResponseSchema,
    },
    summary: 'Apply the reviewed CV parse subset to the member profile',
  },
  deleteMemberCvImport: {
    method: 'DELETE',
    path: `${getAPIVersionAsPath('1')}/members/:uid/cv-imports`,
    body: contract.body<Record<string, never>>(),
    responses: {
      204: contract.response<null>(),
    },
    summary: "Remove the member's stored CV file and import row",
  },
  reparseStoredCvs: {
    method: 'POST',
    path: `${getAPIVersionAsPath('1')}/admin/cv-imports/reparse`,
    body: CvReparseRequestSchema,
    responses: {
      200: CvReparseResponseSchema,
    },
    summary: 'Directory Admins: read stored CVs again that gave nothing or failed, one small batch per call',
  },
});
