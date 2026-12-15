export interface MemberSearchFilters {
  hasOfficeHours?: boolean;
  topics?: string[];
  roles?: string[];
  search?: string;
  sort?: 'name:asc' | 'name:desc' | 'priority:asc';
  page?: number;
  limit?: number;
  isInvestor?: boolean;
  investorType?: ('ANGEL' | 'FUND' | 'ANGEL_AND_FUND')[];
  minTypicalCheckSize?: number;
  maxTypicalCheckSize?: number;
  investmentFocus?: string[];
  isPortCoFounder?: boolean;
  isRecent?: boolean;
  collection?: 'founders' | 'researchers' | 'investors' | 'plStaff';
  /** Teams collection whose current members this list shows. */
  teamCollection?: string;
  /** Top-level focus area titles of the member's current Research teams. */
  researchFocusAreas?: string[];
}
