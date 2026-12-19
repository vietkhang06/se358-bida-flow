import * as React from "react";
import { cn } from "@/lib/utils";

export function BidaFlowMark({
  className,
}: {
  variant?: "light" | "dark" | "print";
  className?: string;
}) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 64 64"
      aria-hidden="true"
      className={cn("size-10 shrink-0", className)}
    >
      <image href="/brand-logo.webp" width="64" height="64" />
    </svg>
  );
}

export function BidaFlowWordmark({
  variant = "light",
  subtitle,
  className,
}: {
  variant?: "light" | "dark" | "print";
  subtitle?: string;
  className?: string;
}) {
  const titleClass =
    variant === "light"
      ? "text-white"
      : "text-slate-900";
  const subClass =
    variant === "light"
      ? "text-emerald-100/65"
      : "text-slate-500";

  return (
    <div className={cn("flex items-center gap-3", className)}>
      <BidaFlowMark variant={variant} />
      <div className="min-w-0">
        <p className={cn("truncate font-semibold tracking-tight", titleClass)}>
          BidaFlow
        </p>
        {subtitle && (
          <p className={cn("truncate text-xs", subClass)}>{subtitle}</p>
        )}
      </div>
    </div>
  );
}
