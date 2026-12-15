export interface TeamSearchFilters {
  searchBy?: string;
  membershipSources?: string;
  communityAffiliations?: string;
  focusAreas?: string;
  fundingStage?: string;
  /** Startups collection: startup funding stages, or the Venture Investment membership source. */
  startups?: boolean | string;
  /** Members collection whose main teams this list shows. */
  memberCollection?: string;
  tags?: string;
  isFund?: boolean | string;
  minTypicalCheckSize?: number | string;
  maxTypicalCheckSize?: number | string;
  investmentFocus?: string[];
  sort?: 'name:asc' | 'name:desc';
  page?: number | string;
  limit?: number | string;
  tiers?: string | number[];
  priorities?: string | (number | string)[];
  plnFriend?: string;
  followingOnly?: boolean | string;
  isRecent?: boolean | string;
}

export interface TeamSearchOptions {
  restrictToTeamUids?: string[];
  followedTeamUids?: string[];
  /**
   * ACTIVE (default) excludes inactive teams; INACTIVE returns only inactive teams;
   * ALL applies no status filter. Callers must gate INACTIVE/ALL to Directory Admins
   * themselves — the search does not check the caller's role.
   */
  statusFilter?: 'ACTIVE' | 'INACTIVE' | 'ALL';
}
