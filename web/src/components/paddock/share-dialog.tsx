"use client";

import { useEffect, useRef, useState, type PointerEvent } from "react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { RiCloseLine, RiDownloadLine, RiFileCopyLine, RiLinkM, RiShareLine } from "@remixicon/react";
import { Button } from "@/components/base/buttons/button";
import { IconButton } from "@/components/base/buttons/icon-button";
import { SegmentedControl, SegmentedControlItem } from "@/components/base/segmented-control/segmented-control";
import { Skeleton } from "@/components/base/skeleton/skeleton";
import { cx } from "@/utils/cx";
import type { CardScene } from "./card-3d";
import type { Index, Measure, Person } from "./data";
import { loadAvatar, renderCard, type CardData, type Layout } from "./share-card";

/**
 * "Share your place": your leaderboard card as a 3D card on a plain backdrop, square or story,
 * to save, copy, or send with the phone's share sheet (only where it takes files). The preview
 * is the live scene: it turns toward the pointer, or with a drag on a touch screen, and eases
 * back; the picture you share shows it at rest. Without WebGL it's the flat card instead.
 * "Copy link" gives your personal link, paddockcli.com/u/<login>/, whose preview is this card
 * (src/pages/u/[login].astro; rebuilt every few hours).
 */
const LAYOUTS: { id: Layout; name: string }[] = [
  { id: "square", name: "Square" },
  { id: "story", name: "Story" },
];

type Mode = "loading" | "3d" | "flat";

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
  const [mode, setMode] = useState<Mode>("loading");
  const [ready, setReady] = useState<Partial<Record<Layout, boolean>>>({});
  const [flatUrl, setFlatUrl] = useState<Partial<Record<Layout, string>>>({});
  const [note, setNote] = useState("");
  const [canShareFiles, setCanShareFiles] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const scene = useRef<CardScene | null>(null);
  const blobs = useRef<Partial<Record<Layout, Blob>>>({});
  const dragging = useRef(false);

  useEffect(() => {
    try {
      setCanShareFiles(Boolean(navigator.canShare?.({ files: [new File([new Blob()], "x.png", { type: "image/png" })] })));
    } catch {
      setCanShareFiles(false);
    }
  }, []);

  const key = `${me.login}:${me.place}:${by}:${data.people}:${data.year}`;
  const cardData = async (): Promise<CardData> => ({
    login: me.login,
    avatar: await loadAvatar(me.login),
    place: me.place,
    by,
    people: data.people,
    year: data.year,
    values: { tokens: me.tokens, days: me.days, streak: me.streak, claudeCommits: me.claudeCommits },
  });

  // The picture to share, made once per size: from the 3D scene, or the flat card without one.
  const picture = async (l: Layout): Promise<Blob> => {
    const made = blobs.current[l];
    if (made) return made;
    const blob = scene.current ? await scene.current.exportPicture(l) : await renderCard(l, await cardData());
    blobs.current[l] = blob;
    if (!scene.current) setFlatUrl((u) => ({ ...u, [l]: URL.createObjectURL(blob) }));
    setReady((r) => ({ ...r, [l]: true }));
    return blob;
  };

  // Open: build the scene (three.js arrives now, not with the page). Closed, or another measure
  // or person: let it go.
  useEffect(() => {
    if (!open) return;
    let gone = false;
    blobs.current = {};
    setReady({});
    setNote("");
    setMode("loading");
    (async () => {
      const card = await cardData();
      try {
        const { createCardScene } = await import("./card-3d");
        if (gone || !canvas.current) return;
        const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
        scene.current = await createCardScene(canvas.current, card, still);
        if (gone) {
          scene.current.dispose();
          scene.current = null;
          return;
        }
        setMode("3d");
      } catch {
        // No WebGL here: the flat card.
        scene.current = null;
        if (!gone) setMode("flat");
      }
    })();
    return () => {
      gone = true;
      scene.current?.dispose();
      scene.current = null;
      setFlatUrl((old) => {
        Object.values(old).forEach((u) => u && URL.revokeObjectURL(u));
        return {};
      });
    };
  }, [open, key]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keep the preview the size of its box, framed for the chosen picture; make that picture ahead
  // of the click, so Copy and Share run while the click still counts.
  useEffect(() => {
    if (mode === "loading") return;
    const el = box.current;
    const fit = () => {
      if (el && scene.current) scene.current.resize(el.clientWidth, el.clientHeight, layout);
    };
    fit();
    const ro = new ResizeObserver(fit);
    if (el) ro.observe(el);
    picture(layout).catch((err) => setNote(err instanceof Error ? err.message : "The card couldn’t be drawn."));
    return () => ro.disconnect();
  }, [mode, layout]); // eslint-disable-line react-hooks/exhaustive-deps

  // Turning toward the pointer (or a dragging finger), and back when it leaves.
  const aim = (e: PointerEvent<HTMLCanvasElement>) => {
    if (e.pointerType !== "mouse" && !dragging.current) return;
    const r = e.currentTarget.getBoundingClientRect();
    const x = Math.max(-1, Math.min(1, ((e.clientX - r.left) / r.width) * 2 - 1));
    const y = Math.max(-1, Math.min(1, ((e.clientY - r.top) / r.height) * 2 - 1));
    scene.current?.point(x, y);
  };
  const letGo = () => {
    dragging.current = false;
    scene.current?.point(null, null);
  };

  const name = `paddock-${data.year}-leaderboard-${me.login}-${layout}.png`;
  const link = `https://paddockcli.com/u/${me.login.toLowerCase()}/`;

  async function act(kind: "save" | "copy" | "link" | "share") {
    try {
      if (kind === "link") {
        await navigator.clipboard.writeText(link);
        setNote("Link copied. Its preview shows your card, updated every few hours.");
      } else if (kind === "save") {
        const b = await picture(layout);
        const a = document.createElement("a");
        a.href = URL.createObjectURL(b);
        a.download = name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 10000);
        setNote(`Saved ${name}.`);
      } else if (kind === "copy") {
        // The promise form: the browser keeps the click's permission while the picture is made.
        await navigator.clipboard.write([new ClipboardItem({ "image/png": picture(layout) })]);
        setNote("Copied. Paste it into a post or a chat.");
      } else {
        const b = await picture(layout);
        await navigator.share({ files: [new File([b], name, { type: "image/png" })], title: `My place on the ${data.year} AI leaderboard`, url: link });
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      setNote(
        kind === "copy"
          ? "This browser won’t copy an image here; use Save image."
          : kind === "link"
            ? `This browser won’t copy here. Your link: ${link}`
            : `Couldn’t share it: ${err instanceof Error ? err.message : err}`,
      );
    }
  }

  const can = Boolean(ready[layout]);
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
                aria-label="Picture size"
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

              <div className="flex justify-center">
                <div
                  ref={box}
                  className={cx(
                    "relative overflow-hidden rounded-2xl bg-[#ececef] [container-type:inline-size]",
                    layout === "square" ? "aspect-square w-full" : "aspect-[9/16] h-[56dvh] max-w-full",
                  )}
                >
                  {mode !== "flat" && (
                    <canvas
                      ref={canvas}
                      className={cx("absolute inset-0 size-full touch-none transition-opacity duration-300", mode === "3d" ? "opacity-100" : "opacity-0")}
                      aria-label={`Your card, #${me.place} on the ${data.year} leaderboard. Move the pointer over it to turn it.`}
                      role="img"
                      onPointerMove={aim}
                      onPointerLeave={letGo}
                      onPointerDown={(e) => {
                        dragging.current = true;
                        e.currentTarget.setPointerCapture(e.pointerId);
                        aim(e);
                      }}
                      onPointerUp={letGo}
                      onPointerCancel={letGo}
                    />
                  )}
                  {mode === "3d" && layout === "story" && (
                    <p aria-hidden className="pointer-events-none absolute top-[7.6%] left-[7.4%] w-[85%] font-display text-[7.04cqw] leading-[1.13] font-[800] tracking-[-0.03em] text-[#0a0a0a]">
                      My place on the
                      <br />
                      global AI leaderboard
                    </p>
                  )}
                  {mode === "flat" && flatUrl[layout] && (
                    <img src={flatUrl[layout]} alt={`Your card: #${me.place} on the ${data.year} leaderboard`} className="absolute inset-0 size-full object-contain" />
                  )}
                  {(mode === "loading" || (mode === "flat" && !flatUrl[layout])) && <Skeleton className="absolute inset-0 size-full rounded-none" />}
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                <Button variant="primary" size="small" leadingIcon={RiDownloadLine} onClick={() => act("save")} disabled={!can}>
                  Save image
                </Button>
                <Button variant="secondary" size="small" leadingIcon={RiFileCopyLine} onClick={() => act("copy")} disabled={!can}>
                  Copy image
                </Button>
                <Button variant="secondary" size="small" leadingIcon={RiLinkM} onClick={() => act("link")}>
                  Copy link
                </Button>
                {canShareFiles && (
                  <Button variant="secondary" size="small" leadingIcon={RiShareLine} onClick={() => act("share")} disabled={!can}>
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
