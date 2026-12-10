"use client";

import { useEffect, useRef, useState } from "react";
import { RiCheckLine, RiFileCopyLine } from "@remixicon/react";
import { Button } from "@/components/base/buttons/button";
import { cx } from "@/utils/cx";

/**
 * An install line with its Copy button. Where there's no clipboard, the line is selected
 * instead, so it can be copied by hand; without JavaScript it can always be selected.
 */
export function CopyLine({ code, className }: { code: string; className?: string }) {
  const ref = useRef<HTMLElement>(null);
  const [done, setDone] = useState<"" | "Copied" | "Selected">("");
  const timer = useRef(0);
  useEffect(() => () => clearTimeout(timer.current), []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setDone("Copied");
    } catch {
      if (ref.current) getSelection()?.selectAllChildren(ref.current);
      setDone("Selected");
    }
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setDone(""), 2000);
  }

  return (
    <div className={cx("flex items-center gap-2 rounded-2xl border border-border-button-default bg-background-secondary-default p-1.5 ps-4", className)}>
      <code ref={ref} className="min-w-0 flex-1 overflow-x-auto py-1.5 font-mono text-[13.5px] whitespace-nowrap text-text-primary [scrollbar-width:thin]">
        {code}
      </code>
      <Button size="small" variant="secondary" leadingIcon={done ? RiCheckLine : RiFileCopyLine} onClick={copy} className="shrink-0">
        <span aria-live="polite">{done || "Copy"}</span>
      </Button>
    </div>
  );
}
