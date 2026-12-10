"use client";

import { useEffect, useState } from "react";

/**
 * The theme chosen in the header (Light, Dark or System), for parts that pick between a light
 * and a dark picture. Light is the default, whatever the computer is set to, and what the page
 * is built with.
 */
export type ThemeChoice = "system" | "light" | "dark";
export const THEME_KEY = "paddock-site-theme";
export const THEME_EVENT = "paddock-theme";

export function readThemeChoice(): ThemeChoice {
  try {
    const value = localStorage.getItem(THEME_KEY);
    return value === "dark" || value === "system" ? value : "light";
  } catch {
    return "light";
  }
}

export function useThemeChoice(): ThemeChoice {
  const [choice, setChoice] = useState<ThemeChoice>("light");
  useEffect(() => {
    setChoice(readThemeChoice());
    const onChange = () => setChoice(readThemeChoice());
    addEventListener(THEME_EVENT, onChange);
    addEventListener("storage", onChange);
    return () => {
      removeEventListener(THEME_EVENT, onChange);
      removeEventListener("storage", onChange);
    };
  }, []);
  return choice;
}

/** A dark picture's `media`: always, never, or as the computer says. */
export const darkMedia = (choice: ThemeChoice) =>
  choice === "dark" ? "all" : choice === "light" ? "not all" : "(prefers-color-scheme: dark)";
