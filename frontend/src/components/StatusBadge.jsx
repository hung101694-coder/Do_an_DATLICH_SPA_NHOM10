import React from 'react';
import { STATUS_META } from '../lib/format.js';

export default function StatusBadge({ status }) {
  const meta = STATUS_META[status] || { label: status, bg: 'bg-gray-100 text-gray-800 border-gray-300' };
  return (
    <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium border ${meta.bg}`}>
      {meta.label}
    </span>
  );
}
