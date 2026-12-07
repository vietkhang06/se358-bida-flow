import * as React from "react";
import { cn } from "@/lib/utils";

export function BidaFlowMark({
  variant = "light",
  className,
}: {
  variant?: "light" | "dark" | "print";
  className?: string;
}) {
  const bg =
    variant === "print"
      ? "#ffffff"
      : variant === "dark"
        ? "#0b2f27"
        : "#0e3b31";
  const border = variant === "print" ? "#0b2f27" : "none";
  const strokeColor = variant === "print" ? "#0b2f27" : "#ffffff";

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 64 64"
      aria-hidden="true"
      className={cn("size-10 shrink-0 rounded-2xl", className)}
    >
      <rect
        width="64"
        height="64"
        rx="16"
        fill={bg}
        stroke={border}
        strokeWidth={variant === "print" ? 3 : 0}
      />
      <circle cx="21" cy="32" r="10" fill="#d9941f" />
      <circle cx="43" cy="23" r="8" fill="#1b8e72" />
      <circle
        cx="43"
        cy="43"
        r="8"
        fill={variant === "print" ? "#0b2f27" : "#f5f8f6"}
      />
      <path
        d="M19 19 45 47"
        stroke={strokeColor}
        strokeWidth="4"
        strokeLinecap="round"
        opacity=".9"
      />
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
