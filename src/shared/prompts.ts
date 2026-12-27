// Types and constants shared by the Prompt Studio server and the web app. Browser-safe.

export const SNIPPET_KINDS = [
  'objective',
  'role',
  'instruction',
  'constraint',
  'quality_gate',
  'execution_flow',
  'loop_callback',
  'output_contract',
  'validation_rule',
  'reporting_requirement',
] as const;
export type SnippetKind = (typeof SNIPPET_KINDS)[number];

export const PRE_STEP_KINDS = [
  'inject_context',
  'apply_snippet',
  'resolve_variables',
  'retrieve_sessions',
  'retrieve_collection',
  'enforce_mandatory',
  'optimise_structure',
  'remove_redundant',
  'validate_completeness',
  'project_rules',
] as const;
export type PreStepKind = (typeof PRE_STEP_KINDS)[number];
/** Step kinds that may be switched to AI assistance. */
export const AI_STEP_KINDS: readonly PreStepKind[] = ['optimise_structure', 'remove_redundant', 'validate_completeness'];

export const COMPONENT_KINDS = ['snippet', 'text', 'group', 'template', 'conditional'] as const;
export type ComponentKind = (typeof COMPONENT_KINDS)[number];

export interface Component {
  id: string;
  kind: ComponentKind;
  /** Snippet id, group id, or nested prompt id. */
  refId?: string | null;
  /** Inline text of a text component. */
  text?: string | null;
  /** Expression of a conditional component, e.g. "lang == 'ro'". */
  condition?: string | null;
  /** Id of a component that must also be included. */
  requires?: string | null;
  /** Parameter values of a snippet component. */
  params?: Record<string, string>;
  children?: Component[];
}

export interface Variable {
  name: string;
  default?: string;
  description?: string;
}

/** Offsets are JavaScript string indices into the version body; `end` is exclusive. */
export interface ProtectedSpan {
  start: number;
  end: number;
  reason?: string;
}

export interface DiffPart {
  type: 'same' | 'added' | 'removed';
  value: string;
}

export interface StepLog {
  stepId: string;
  position: number;
  kind: PreStepKind;
  ai: boolean;
  status: 'applied' | 'unchanged' | 'skipped' | 'failed';
  reason?: string;
  notes: string[];
  before: string;
  after: string;
  diff: DiffPart[];
}

export interface PreprocessResult {
  pipelineId: string | null;
  original: string;
  processed: string;
  log: StepLog[];
}
