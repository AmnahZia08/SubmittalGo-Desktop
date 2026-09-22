/**
 * Submittal Go brand mark used across auth and app shells.
 */
import Link from "next/link";

export function BrandMark({ href }: { href?: string | null }) {
  const inner = (
    <>
      <span aria-hidden>SG</span>
      Submittal Go
    </>
  );

  if (href) {
    return (
      <Link href={href} className="sg-brand-mark">
        {inner}
      </Link>
    );
  }

  return <div className="sg-brand-mark">{inner}</div>;
}
