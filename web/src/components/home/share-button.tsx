"use client";

import { useEffect, useRef, useState } from "react";
import { RiLinkM, RiShareLine } from "@remixicon/react";
import { Button } from "@/components/base/buttons/button";

/**
 * On a phone or tablet, where the install lines give way to a note: send this page on to the
 * computer, with the phone's own share sheet where there is one, or copy the link where there
 * isn't. Hidden until it knows which.
 */
const HOME = "https://paddockcli.com/";

export default function ShareButton() {
  const [canShare, setCanShare] = useState<boolean | null>(null);
  const [said, setSaid] = useState("");
  const timer = useRef(0);
  useEffect(() => {
    setCanShare(typeof navigator.share === "function");
    return () => clearTimeout(timer.current);
  }, []);
  if (canShare === null) return null;

  async function send() {
    if (canShare) {
      try {
        await navigator.share({ title: "Paddock", text: "Every Claude Code and Codex session on your machine, in one place.", url: HOME });
      } catch {
        // The sheet was closed.
      }
      return;
    }
    try {
      await navigator.clipboard.writeText(HOME);
      setSaid("Link copied");
    } catch {
      setSaid("paddockcli.com");
    }
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setSaid(""), 2500);
  }

  return (
    <Button size="small" variant="secondary" leadingIcon={canShare ? RiShareLine : RiLinkM} onClick={send}>
      <span aria-live="polite">{said || (canShare ? "Share this page" : "Copy the link")}</span>
    </Button>
  );
}
