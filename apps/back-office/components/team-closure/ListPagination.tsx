import React from 'react';
import { getCoreRowModel, useReactTable } from '@tanstack/react-table';
import PaginationControls from '../../screens/members/components/PaginationControls/PaginationControls';
import s from '../../pages/teams/closure-review.module.scss';

/** Rows per page on the closure review lists. */
export const LIST_PAGE_SIZE = 20;

const NO_ROWS: never[] = [];

type Props = {
  /** Current page, starting at 1. */
  page: number;
  total: number;
  onPageChange: (page: number) => void;
};

/** Page controls for a list the API pages; `total` is the number of rows across all pages. */
export const ListPagination: React.FC<Props> = ({ page, total, onPageChange }) => {
  const pagination = { pageIndex: page - 1, pageSize: LIST_PAGE_SIZE };
  const table = useReactTable({
    data: NO_ROWS,
    columns: NO_ROWS,
    state: { pagination },
    manualPagination: true,
    pageCount: Math.ceil(total / LIST_PAGE_SIZE),
    onPaginationChange: (updater) => {
      const next = typeof updater === 'function' ? updater(pagination) : updater;
      if (next.pageIndex !== pagination.pageIndex) onPageChange(next.pageIndex + 1);
    },
    getCoreRowModel: getCoreRowModel(),
  });

  if (total <= LIST_PAGE_SIZE) return null;

  return (
    <div>
      <PaginationControls table={table} />
      <div className={s.muted}>
        {(page - 1) * LIST_PAGE_SIZE + 1}–{Math.min(page * LIST_PAGE_SIZE, total)} of {total}
      </div>
    </div>
  );
};
