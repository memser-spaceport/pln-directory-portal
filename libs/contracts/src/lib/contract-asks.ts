import { initContract } from '@ts-rest/core';
import { ResponseAskSchemaWithRelationsSchema } from '../schema/ask';
import { getAPIVersionAsPath } from '../utils/versioned-path';

const contract = initContract();

export const apiAsks = contract.router({
  getAsk: {
    method: 'GET',
    path: `${getAPIVersionAsPath('1')}/asks/:uid`,
    responses: {
      200: ResponseAskSchemaWithRelationsSchema,
    },
    summary: 'Get an ask by uid',
  },
});
