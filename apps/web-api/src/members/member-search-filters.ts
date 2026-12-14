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
}
