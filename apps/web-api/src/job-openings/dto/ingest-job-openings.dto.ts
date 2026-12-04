export interface JobOpeningIngestItem {
  status: string;
  companyName: string;
  signalType: string;
  roleTitle: string;
  roleCategory?: string;
  department?: string;
  seniority?: string | null;
  urgency?: string;
  summary?: string;
  descriptionHtml?: string;
  locations?: string[];
  location?: string | string[];
  /** Stored vocabulary: `remote`, `hybrid` or `in-office`. `null` clears the stored value. */
  workMode?: string | null;
  ws4AskId?: string;
  detectionDate: string;
  sourceType?: string;
  sourceLink?: string;
  detectionMethod?: string;
  companyPriority?: string;
  focusAreas?: string;
  subFocusAreas?: string;
  teamNotified?: string;
  sourceDate?: string;
  /** `null` clears a stored date. Omit the field to leave it unchanged. */
  postedDate?: string | null;
  lastSeenLive?: string;
  closedAt?: string;
  signalId?: string;
  canonicalKey: string;
  dedupKey: string;
  teamUid?: string;
  needsReview?: string;
  notes?: string;
  portfolio?: string;
  /**
   * Structured pay from the source ATS, in whole currency units. Send all four or none.
   * A missing or invalid field clears all four on the row; the item still ingests.
   */
  payMin?: number | null;
  payMax?: number | null;
  /** Three-letter ISO 4217 code, uppercase. */
  payCurrency?: string | null;
  /** One of `year`, `month`, `hour`. */
  payPeriod?: string | null;
  /** Free text about equity. Independent of the pay fields. */
  equityNote?: string | null;
  /**
   * The name of a source board listed as its own board group under `teamUid` (e.g. "MetaMask" under
   * Consensys). Trimmed, 1 to 100 characters; anything else stores null. `null` puts the role back in
   * the team's own group. Omit the field to leave it unchanged.
   */
  boardGroup?: string | null;
  /** Ownership the caller claims for the row. This endpoint is the crawler's, so only 'ENRICHMENT' is accepted. */
  managedBy?: string;
}

export interface IngestJobOpeningsDto {
  jobs: JobOpeningIngestItem[];
  runId?: string;
  source?: string;
}

export interface IngestJobOpeningsResponse {
  received: number;
  created: number;
  updated: number;
  /** Items whose existing row is owned by another system (INTEGRATION or MANUAL). Never written. */
  skipped: number;
  failed: number;
  errors?: string[];
  /** One `<reason>: <dedupKey>` entry per skipped item. */
  skippedReasons: string[];
}
