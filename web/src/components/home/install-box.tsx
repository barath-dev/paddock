"use client";

import { useEffect, useState } from "react";
import { SegmentedControl, SegmentedControlItem } from "@/components/base/segmented-control/segmented-control";
import { CopyLine } from "./copy-line";

/** The hero's install line, for this computer's system: Windows gets PowerShell's. */
export const LINES = {
  unix: { name: "macOS and Linux", code: "curl -fsSL https://raw.githubusercontent.com/barath-dev/paddock/main/install.sh | sh" },
  win: { name: "Windows", code: "irm https://raw.githubusercontent.com/barath-dev/paddock/main/install.ps1 | iex" },
} as const;
type System = keyof typeof LINES;

export default function InstallBox() {
  const [system, setSystem] = useState<System>("unix");
  useEffect(() => {
    const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
    if (/Windows/i.test(nav.userAgentData?.platform || navigator.platform || navigator.userAgent)) setSystem("win");
  }, []);

  return (
    <div className="flex w-full max-w-2xl flex-col gap-3">
      <SegmentedControl
        aria-label="Your system"
        selectedKeys={[system]}
        onSelectionChange={(keys) => {
          const next = [...keys][0] as System | undefined;
          if (next) setSystem(next);
        }}
        className="self-start"
      >
        {(Object.keys(LINES) as System[]).map((id) => (
          <SegmentedControlItem key={id} id={id}>
            {LINES[id].name}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
      <CopyLine code={LINES[system].code} />
    </div>
  );
}

/** Both lines, labelled, for the Install section's first step. */
export function BothLines() {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <span className="text-caption-1-medium text-text-secondary">macOS and Linux</span>
        <CopyLine code={LINES.unix.code} />
      </div>
      <div className="flex flex-col gap-1.5">
        <span className="text-caption-1-medium text-text-secondary">Windows, in PowerShell</span>
        <CopyLine code={LINES.win.code} />
      </div>
    </div>
  );
}
