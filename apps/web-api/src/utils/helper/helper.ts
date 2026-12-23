import crypto from 'crypto';

export const getRandomId = () => {
  return crypto.randomUUID({ disableEntropyCache: true });
};

export const generateOAuth2State = () => {
  return crypto.randomBytes(16).toString('hex');
};

export const generateProfileURL = (value, type='uid') => {
  let profileURL;
  if (type === 'uid') {
    profileURL = `${process.env.WEB_UI_BASE_URL}/members/${value}`
  }
  return profileURL;
}

export const isEmails = (emails: string[]) => {
  const re = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  let isValid = true;
  for (const email of emails) {
    if (!re.test(email)) {
      isValid = false;
    }
  }
  return isValid;
}

export const slugify = (name: string) => {
  return name.toLowerCase()                   // Convert the name to lowercase
    .replace(/\s+/g, '-')            // Replace spaces with hyphens
    .replace(/[^\w-]+/g, '')         // Remove non-word characters
    .replace(/--+/g, '-')            // Replace multiple hyphens with single hyphen
    .replace(/^-+/, '')              // Trim hyphens from start of string
    .replace(/-+$/, '');             // Trim hyphens from end of string
}

/**
   * Copies specific fields from the source JSON to the destination object
   * @param srcJson - Source JSON
   * @param destJson - Destination object
   * @param directFields - List of fields to copy
   */
export const copyObj = (srcJson: any, destJson: any, directFields: string[]) => {
  directFields.forEach(field => {
    destJson[field] = srcJson[field];
  });
}

/**
 * Utility function to map single relational data
 * 
 * @param field - The field name to map
 * @param rawData - The raw data input
 * @returns - Relation object for Prisma query
 */
export const buildRelationMapping = (field: string, rawData: any) => {
  return rawData[field]?.uid
    ? { connect: { uid: rawData[field].uid } }
    : undefined;
}

/**
 * Utility function to map multiple relational data
 * 
 * @param field - The field name to map
 * @param rawData - The raw data input
 * @param type - Operation type ('create' or 'update')
 * @returns - Multi-relation object for Prisma query
 */
export const buildMultiRelationMapping = (field: string, rawData: any, type: string) => {
  const dataExists = rawData[field]?.length > 0;

  if (!dataExists) {
    return type === 'Update' ? { set: [] } : undefined;
  }

  const refs = rawData[field]
    .map((item: any) => {
      if (typeof item === 'string') {
        return { uid: item };
      }

      if (item?.uid) {
        return { uid: item.uid };
      }

      return null;
    })
    .filter(Boolean);

  return {
    [type === 'Create' ? 'connect' : 'set']: refs,
  };
};

/**
 * Keeps only a model's own columns of `data`.
 *
 * @param data - The raw data input
 * @param columns - The model's Prisma scalar field enum, e.g. `Prisma.ProjectContributionScalarFieldEnum`
 */
export const pickColumns = <T extends object>(data: T, columns: Record<string, string>): Partial<T> =>
  Object.fromEntries(Object.entries(data).filter(([key]) => Object.values(columns).includes(key))) as Partial<T>;

/**
 * Extracts the filename from a given URL.
 * @param url - The URL of the image.
 * @returns The extracted filename.
 */
export const getFilenameFromUrl = (url: string): string => {
  return url?.substring(url?.lastIndexOf('/') + 1);
};

/**
 * Extracts the file extension from a given URL.
 * @param url - The URL of the image.
 * @returns The file extension (e.g., 'jpeg', 'png') or 'unknown' if not found.
 */
export const getFileTypeFromUrl = (url: string): string => {
  const extension = url?.split('.').pop();
  return extension ? extension.toLowerCase() : 'unknown';
};