"use client";

import { useEffect } from "react";
import { loadAvatar, type CardData } from "./share-card";

/**
 * Only for the build (scripts/render-cards.mjs, through /card-render/, which it then removes):
 * draws a person's link preview, the 3D card at rest beside its heading, 1200×630, and hands it
 * back as base64 JPEG. One canvas serves every card, so the build never piles up WebGL contexts.
 */
export type CardJob = Omit<CardData, "avatar">;

declare global {
  interface Window {
    renderCard?: (job: CardJob) => Promise<string>;
  }
}

export default function CardRender() {
  useEffect(() => {
    const canvas = document.createElement("canvas");
    window.renderCard = async (job) => {
      // Loaded as the share dialog loads it, so the build keeps one copy of three.js.
      const { createCardScene } = await import("./card-3d");
      const scene = await createCardScene(canvas, { ...job, avatar: await loadAvatar(job.login) }, true);
      try {
        const blob = await scene.exportPicture("link", "image/jpeg", 0.9);
        const bytes = new Uint8Array(await blob.arrayBuffer());
        let text = "";
        for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        return btoa(text);
      } finally {
        scene.dispose();
      }
    };
    document.documentElement.dataset.ready = "yes";
  }, []);
  return null;
}
