"use client";

import Link from "next/link";

// Keep ordinary section jumps on the current history entry. A native hash
// jump can lose router state, and a routed hash pulls Back to the section
// even after the shopper has scrolled far past it. Keep the href for new
// tabs and for browsers without JavaScript.
export function SectionLink({
  href,
  className,
  children,
}: {
  href: `#${string}`;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <Link
      href={href}
      className={className}
      prefetch={false}
      onNavigate={(event) => {
        const target = document.getElementById(href.slice(1));
        if (!target) return;
        event.preventDefault();
        if (window.location.hash) {
          const { pathname, search } = window.location;
          window.history.replaceState(null, "", pathname + search);
        }
        target.focus({ preventScroll: true });
        target.scrollIntoView();
      }}
    >
      {children}
    </Link>
  );
}
