"use client";

import Link from "next/link";
import { BrandMark } from "./Brand";

type Props = {
  active: "submittals" | "custom";
  onLogout?: () => void;
};

export function AppHeader({ active, onLogout }: Props) {
  return (
    <header className="sg-app-header">
      <div className="sg-app-header-inner">
        <BrandMark href="/submittal-go" />
        <nav className="sg-app-nav" aria-label="Main">
          <Link
            href="/submittal-go"
            className={`sg-nav-item ${active === "submittals" ? "is-active" : ""}`}
          >
            Manual
          </Link>
          <Link
            href="/custom-submittal"
            className={`sg-nav-item ${active === "custom" ? "is-active" : ""}`}
          >
            Custom
          </Link>
          {onLogout ? (
            <button type="button" onClick={onLogout} className="sg-nav-item">
              Log out
            </button>
          ) : null}
        </nav>
      </div>
    </header>
  );
}
