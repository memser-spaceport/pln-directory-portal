/** The seniority values of the job board, as stored on a role, with the short label that people see. */
export const SENIORITY_DISPLAY: Record<string, string> = {
  'Junior (L1-L2)': 'Junior',
  'Mid (L3)': 'Mid',
  'Senior (L4)': 'Senior',
  'Lead (L5)': 'Lead',
  'Principal+ (L6-L7)': 'Principal+',
};

const BY_SHORT_LABEL = new Map(Object.entries(SENIORITY_DISPLAY).map(([value, label]) => [label, value]));

export const seniorityLabel = (raw: string): string => SENIORITY_DISPLAY[raw] ?? raw;

/**
 * The board's value for a short label: "Senior" is "Senior (L4)". A short one comes from an address such as
 * `/jobs?seniority=Senior`, from an alert saved there, or from a role that was sent with it (LAB-3838).
 */
export const seniorityValue = (raw: string): string => BY_SHORT_LABEL.get(raw) ?? raw;

/** Every stored form of the levels, for a filter: a role with either form is a role of that level. */
export const seniorityForms = (values: string[]): string[] => [
  ...new Set(values.map(seniorityValue).flatMap((value) => [value, seniorityLabel(value)])),
];
