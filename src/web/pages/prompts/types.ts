import type { Component, ProtectedSpan, SnippetKind, Variable } from '../../../shared/prompts.js';

export interface Prompt {
  id: string;
  title: string;
  category: string | null;
  favourite: boolean;
  isTemplate: boolean;
  currentVersion: number;
  createdAt: string;
  updatedAt: string;
  tags: string[];
}
export interface Version {
  version: number;
  body: string;
  protectedSpans: ProtectedSpan[];
  variables: Variable[];
  parentVersion: number | null;
  changeSummary: string | null;
  createdAt: string;
  components: Component[];
}
export interface Detail {
  prompt: Prompt;
  version: Version;
}
export interface Snippet {
  id: string;
  kind: SnippetKind;
  title: string;
  body: string;
  parameters: Variable[];
  version: number;
}
export interface Group {
  id: string;
  title: string;
  components: Component[];
}
