"use client";

import { useEffect, useState } from "react";
import { RiComputerLine, RiMoonLine, RiSunLine } from "@remixicon/react";
import { IconButton } from "@/components/base/buttons/icon-button";
import { readThemeChoice, THEME_EVENT, THEME_KEY as KEY, type ThemeChoice as Choice } from "./use-theme-choice";

/**
 * The header's theme button: Light (the default, whatever the computer is set to), Dark, or
 * System (follow the computer), kept in this browser. BoardUI's dark mode is the `.dark` class on
 * <html>; the layout sets it before the first paint, and this keeps it in step afterwards.
 */
const CHOICES: readonly Choice[] = ["light", "dark", "system"];
const NAMES: Record<Choice, string> = { light: "Light", dark: "Dark", system: "System" };
const ICONS = { light: RiSunLine, dark: RiMoonLine, system: RiComputerLine };

const systemDark = () => matchMedia("(prefers-color-scheme: dark)");

function write(choice: Choice) {
  try {
    // Light is what no choice means, so it needs nothing kept.
    if (choice === "light") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, choice);
  } catch {
    // It just isn't remembered.
  }
  // The screenshots follow it too (useThemeChoice).
  dispatchEvent(new Event(THEME_EVENT));
}

function apply(choice: Choice) {
  const dark = choice === "dark" || (choice === "system" && systemDark().matches);
  document.documentElement.classList.toggle("dark", dark);
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (meta) meta.content = dark ? "#121212" : "#ffffff";
}

export default function ThemeButton() {
  // Unknown until this browser is read, so the page and the button never disagree.
  const [choice, setChoice] = useState<Choice | null>(null);

  useEffect(() => setChoice(readThemeChoice()), []);

  useEffect(() => {
    if (!choice) return;
    apply(choice);
    if (choice !== "system") return;
    const media = systemDark();
    const follow = () => apply("system");
    media.addEventListener("change", follow);
    return () => media.removeEventListener("change", follow);
  }, [choice]);

  // Another tab changed it.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === KEY) setChoice(readThemeChoice());
    };
    addEventListener("storage", onStorage);
    return () => removeEventListener("storage", onStorage);
  }, []);

  const shown = choice ?? "light";
  const next = CHOICES[(CHOICES.indexOf(shown) + 1) % CHOICES.length];
  return (
    <IconButton
      icon={ICONS[shown]}
      aria-label={`Theme: ${NAMES[shown]}. Switch to ${NAMES[next]}.`}
      title={`Theme: ${NAMES[shown]}`}
      className="shrink-0"
      onClick={() => {
        write(next);
        setChoice(next);
      }}
    />
  );
}
