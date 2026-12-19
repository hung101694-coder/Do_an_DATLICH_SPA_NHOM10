import React from 'react';

export default function LotusLogo({ className = 'w-9 h-9' }) {
  return (
    <svg viewBox="0 0 64 64" fill="none" className={className} aria-hidden="true">
      <circle cx="32" cy="32" r="30" fill="#1B4332" stroke="#C59B5F" strokeWidth="2" />
      <path
        d="M32 14C27 22 25 30 32 42C39 30 37 22 32 14Z"
        fill="#FAF6F0"
        stroke="#C59B5F"
        strokeWidth="1.2"
      />
      <path
        d="M32 42C22 38 17 29 19 21C24 25 28 31 32 42Z"
        fill="#E6DCCD"
        stroke="#C59B5F"
        strokeWidth="1.2"
      />
      <path
        d="M32 42C42 38 47 29 45 21C40 25 36 31 32 42Z"
        fill="#E6DCCD"
        stroke="#C59B5F"
        strokeWidth="1.2"
      />
      <path
        d="M15 39C21 43 27 44 32 44C37 44 43 43 49 39C44 47 38 50 32 50C26 50 20 47 15 39Z"
        fill="#C59B5F"
      />
    </svg>
  );
}
