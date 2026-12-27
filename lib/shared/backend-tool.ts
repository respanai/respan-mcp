// lib/shared/backend-tool.ts
//
// Shared argument and text helpers used across the MCP v2 tool surface.

import { z } from "zod";
import type { AuthenticatedClient } from "./client.js";
import { isSignInSession } from "./client.js";

/** The argument that runs one call in another project (signed-in sessions only). */
export const PROJECT_ARGUMENT = 'in_project';
export const PROJECT_ARGUMENT_DESCRIPTION =
  'Project UUID (project_id from project_list) to run this call in. Default: the active project.';

const PROJECT_ARGUMENT_FIELD = {
  [PROJECT_ARGUMENT]: z.string().optional().describe(PROJECT_ARGUMENT_DESCRIPTION),
};

/** Adds `in_project` at runtime only for signed-in sessions, preserving Zod arg inference. */
export function withProjectArgument<T extends z.ZodRawShape>(
  client: AuthenticatedClient | null,
  shape: T,
): T & typeof PROJECT_ARGUMENT_FIELD {
  return (client && isSignInSession(client)
    ? { ...shape, ...PROJECT_ARGUMENT_FIELD }
    : shape) as T & typeof PROJECT_ARGUMENT_FIELD;
}

/** The first paragraph of `text`, cut at a sentence end within `maxChars`. */
export function compactText(text: string, maxChars: number): string {
  const paragraph = text.trim().split(/\n\s*\n/)[0].replace(/\s+/g, ' ');
  if (paragraph.length <= maxChars) return paragraph;
  const cut = paragraph.slice(0, maxChars);
  const sentenceEnd = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('; '));
  return sentenceEnd > maxChars / 2 ? cut.slice(0, sentenceEnd + 1) : `${cut.trimEnd()}…`;
}

/** A display title from the tool name: `prompts_list` → "Prompts list". */
export function toolTitle(name: string): string {
  const words = name.split('_').join(' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}
