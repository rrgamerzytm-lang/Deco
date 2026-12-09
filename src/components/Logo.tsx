export function Logo({ className = "" }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-2 font-display text-lg font-bold tracking-tight ${className}`}>
      <svg viewBox="0 0 64 64" className="size-8" aria-hidden="true">
        <defs>
          <linearGradient id="logo-g" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="var(--primary)" />
            <stop offset="1" stopColor="var(--primary-glow)" />
          </linearGradient>
        </defs>
        <circle
          cx="32"
          cy="32"
          r="20"
          fill="none"
          stroke="url(#logo-g)"
          strokeWidth="7"
          strokeDasharray="84 42"
          strokeLinecap="round"
          transform="rotate(-40 32 32)"
        />
        <circle cx="32" cy="32" r="7" fill="url(#logo-g)" />
      </svg>
      Decors
    </span>
  );
}
