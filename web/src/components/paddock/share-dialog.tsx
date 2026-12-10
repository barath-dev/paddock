"use client";

import { useEffect, useRef, useState } from "react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { RiCloseLine, RiDownloadLine, RiFileCopyLine, RiShareLine } from "@remixicon/react";
import { Button } from "@/components/base/buttons/button";
import { IconButton } from "@/components/base/buttons/icon-button";
import { SegmentedControl, SegmentedControlItem } from "@/components/base/segmented-control/segmented-control";
import { Skeleton } from "@/components/base/skeleton/skeleton";
import { cx } from "@/utils/cx";
import type { Index, Measure, Person } from "./data";
import { loadAvatar, renderCard, type Layout } from "./share-card";

/**
 * "Share your place": your card in either size, to save, copy, or send with the phone's share
 * sheet (only where it takes files). The same three ways out as Wrapped's cards.
 */
const LAYOUTS: { id: Layout; name: string }[] = [
  { id: "square", name: "Square" },
  { id: "story", name: "Story" },
];

export function ShareDialog({
  open,
  onOpenChange,
  me,
  data,
  by,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  me: Person;
  data: Index;
  by: Measure;
}) {
  const [layout, setLayout] = useState<Layout>("square");
  const [urls, setUrls] = useState<Partial<Record<Layout, string>>>({});
  const [note, setNote] = useState("");
  const [canShareFiles, setCanShareFiles] = useState(false);
  const blobs = useRef<Partial<Record<Layout, Blob>>>({});

  useEffect(() => {
    try {
      setCanShareFiles(Boolean(navigator.canShare?.({ files: [new File([new Blob()], "x.png", { type: "image/png" })] })));
    } catch {
      setCanShareFiles(false);
    }
  }, []);

  // Another measure or person: the cards drawn so far are out of date.
  const key = `${me.login}:${me.place}:${by}:${data.people}:${data.year}`;
  useEffect(() => {
    blobs.current = {};
    setUrls((old) => {
      Object.values(old).forEach((u) => u && URL.revokeObjectURL(u));
      return {};
    });
  }, [key]);
  useEffect(() => () => Object.values(urls).forEach((u) => u && URL.revokeObjectURL(u)), []); // eslint-disable-line react-hooks/exhaustive-deps

  // Draw the size on show, once.
  useEffect(() => {
    if (!open || blobs.current[layout]) return;
    let stale = false;
    setNote("");
    (async () => {
      try {
        const avatar = await loadAvatar(me.login);
        const blob = await renderCard(layout, {
          login: me.login,
          avatar,
          place: me.place,
          by,
          people: data.people,
          year: data.year,
          values: { tokens: me.tokens, days: me.days, streak: me.streak, claudeCommits: me.claudeCommits },
        });
        if (stale) return;
        blobs.current[layout] = blob;
        setUrls((u) => ({ ...u, [layout]: URL.createObjectURL(blob) }));
      } catch (err) {
        if (!stale) setNote(err instanceof Error ? err.message : "The card couldn’t be drawn.");
      }
    })();
    return () => {
      stale = true;
    };
  }, [open, layout, key]); // eslint-disable-line react-hooks/exhaustive-deps

  const name = `paddock-${data.year}-leaderboard-${me.login}-${layout}.png`;
  const blob = () => blobs.current[layout];

  async function act(kind: "save" | "copy" | "share") {
    const b = blob();
    if (!b) return;
    try {
      if (kind === "save") {
        const a = document.createElement("a");
        a.href = URL.createObjectURL(b);
        a.download = name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 10000);
        setNote(`Saved ${name}.`);
      } else if (kind === "copy") {
        await navigator.clipboard.write([new ClipboardItem({ "image/png": b })]);
        setNote("Copied. Paste it into a post or a chat.");
      } else {
        await navigator.share({ files: [new File([b], name, { type: "image/png" })], title: `My place on the ${data.year} AI leaderboard` });
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      setNote(kind === "copy" ? "This browser won’t copy an image here; use Save image." : `Couldn’t share it: ${err instanceof Error ? err.message : err}`);
    }
  }

  const url = urls[layout];
  return (
    <ModalOverlay
      isOpen={open}
      onOpenChange={onOpenChange}
      isDismissable
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-sm"
    >
      <Modal className="max-h-[calc(100dvh-2rem)] w-full max-w-md overflow-auto rounded-3xl border border-border-button-default bg-background-primary-default shadow-dropdown outline-none">
        <Dialog className="flex flex-col gap-4 p-5 outline-none">
          {({ close }) => (
            <>
              <div className="flex items-center justify-between gap-3">
                <Heading slot="title" className="text-title-3-semibold text-text-primary">
                  Share your place
                </Heading>
                <IconButton icon={RiCloseLine} size="small" aria-label="Close" onClick={close} />
              </div>

              <SegmentedControl
                aria-label="Card size"
                selectedKeys={[layout]}
                onSelectionChange={(keys) => {
                  const next = [...keys][0] as Layout | undefined;
                  if (next) setLayout(next);
                }}
                className="self-start"
              >
                {LAYOUTS.map((l) => (
                  <SegmentedControlItem key={l.id} id={l.id}>
                    {l.name}
                  </SegmentedControlItem>
                ))}
              </SegmentedControl>

              <div className="flex justify-center rounded-2xl bg-background-secondary-default p-3">
                <div className={cx("relative max-h-[52dvh]", layout === "square" ? "aspect-square w-full" : "aspect-[9/16] h-[52dvh]")}>
                  {url ? (
                    <img
                      src={url}
                      alt={`Your ${layout === "square" ? "square" : "story"} card: #${me.place} on the ${data.year} leaderboard`}
                      className="size-full rounded-xl border border-separator-border object-contain shadow-card"
                    />
                  ) : (
                    <Skeleton className="size-full" />
                  )}
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                <Button variant="primary" size="small" leadingIcon={RiDownloadLine} onClick={() => act("save")} disabled={!url}>
                  Save image
                </Button>
                <Button variant="secondary" size="small" leadingIcon={RiFileCopyLine} onClick={() => act("copy")} disabled={!url}>
                  Copy image
                </Button>
                {canShareFiles && (
                  <Button variant="secondary" size="small" leadingIcon={RiShareLine} onClick={() => act("share")} disabled={!url}>
                    Share…
                  </Button>
                )}
              </div>
              <p aria-live="polite" className="min-h-5 text-caption-1-regular text-text-secondary">
                {note}
              </p>
            </>
          )}
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
