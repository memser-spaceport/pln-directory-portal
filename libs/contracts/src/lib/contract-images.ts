import { initContract } from '@ts-rest/core';
import { ResponseCreateImageSchema } from '../schema';
import { getAPIVersionAsPath } from '../utils/versioned-path';

const contract = initContract();

export const apiImages = contract.router({
  uploadImage: {
    method: 'POST',
    path: `${getAPIVersionAsPath('1')}/images`,
    contentType: 'multipart/form-data', // <- Only difference
    body: contract.body<{ image: File }>(), // <- Use File type in here
    responses: {
      200: ResponseCreateImageSchema,
    },
    summary: 'Upload an image',
  },
});
