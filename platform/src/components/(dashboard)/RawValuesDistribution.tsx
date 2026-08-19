"use client";
import { Alert } from "antd";

export default function RawValuesDistribution({ factorName }: { factorName: string }) {
  return (
    <Alert
      type="info"
      showIcon
      message={`Distribution of ${factorName}`}
      description="Per-day zscore distribution histogram requires a per-day per-stock API (Phase 7b). v1 shows IC series + deciles + coverage above."
    />
  );
}