export type WorkspaceState = "up" | "partial" | "stopped" | "paused" | "down" | "unknown";

/** One needs-you item from werkmeister-core's state model (SW-487). */
export type NeedItem = {
  id: string;
  kind: string;
  what: string;
  since: string | null;
  action: string;
  source: "session" | "gate" | "pr" | "lifecycle" | "containers" | "notice" | "text";
  session?: string;
  file?: string;
  url?: string;
  /** A stored notice's id: the card offers ✕ Dismiss. */
  dismiss?: string;
};

/** werkmeister-core `WorkspaceState` (SW-487): phase, activity, the needs-you list and the agent word (SW-558). */
export type StateModel = {
  phase: { id: string; label: string; stage: string | null };
  activity: { id: string; label: string; since: string | null; session: string | null };
  needs: NeedItem[];
  agent: { id: "working" | "needs-you" | "done" | "idle"; since: string | null };
};

export type WorkspaceRow = {
  name: string;
  path: string;
  issueId: string | null;
  /** The issue's page in the configured tracker; null when it can't be built from config. */
  issueUrl: string | null;
  /** Free-form tags from `.werkmeister/workspace.yml`'s `labels` list; `focus` drives the pane's Focused only toggle. */
  labels: string[];
  /** `task` from .werkmeister/workspace.yml. */
  task: string | null;
  /** `description` from .werkmeister/workspace.yml. */
  description: string | null;
  /** `work_type` from .werkmeister/workspace.yml. */
  workType: string | null;
  /** `feature` from .werkmeister/workspace.yml: the key intercept rows and slots are filed under. */
  feature: string | null;
  /** The first ICM stage whose output/ is still empty; null when not an ICM workspace or every stage has output. */
  stage: { index: number; total: number; name: string } | null;
  /** werkmeister-core `lifecycleOf` — PR files only, no network; null when it could not be read. */
  lifecycle: {
    state: "working" | "ready" | "pr-open" | "merged" | "shipped" | "closed-out" | "abandoned";
    prs: { dir: string; status: string; url: string | null }[];
  } | null;
  /** Title of the workspace's newest on-disk Claude session; the card shows none (SW-52), Continue needs one. */
  sessionTitle: string | null;
  /** That session's transcript `entrypoint`: claude-vscode, claude-desktop, sdk-cli, ...; null when unknown. */
  sessionOrigin: string | null;
  state: WorkspaceState;
  running: number;
  total: number;
  services: ServiceHealth[];
  /** Core's state model (SW-487), the agent word included (SW-558); null or absent with a core older than it. */
  workspaceState?: StateModel | null;
  /** JIT phase from the newest live note (SW-47), or null. */
  phase: string | null;
  /** `autonomous` in workspace.yml. */
  autonomous: boolean;
  /** SW-577: the model the workspace runs, or null when it records none. */
  model: string | null;
  /** mtime (ISO) of the newest Claude transcript, or null. */
  lastActivity: string | null;
  /** `werkmeister-<feature>`: the key resources are joined on (SW-41). */
  project: string | null;
  /** The earliest running container's start and what started it; null when none runs. */
  started: { at: string; by: "up" | "gate" | "restart" | "person" } | null;
  /** Containers restarting under their restart policy, with their last log line. */
  crashLoops: { service: string; restarts: number; lastLog: string | null }[];
  /** Held by Pause (SW-70): when, and the containers Resume brings back; null when not paused. */
  paused: { at: string; containers: string[] } | null;
  /** Resume left a "continue" for this workspace's live session, for the pane to send. */
  resumeNudge: boolean;
  /** Sessions with a `pr watch` wake held for them (SW-418), and when each file last changed. */
  heldWakes: { session: string; at: string }[];
  /** The desktop-app session whose cwd lies in this workspace. */
  /** `pinned`: the session is pinned in the app's sidebar. */
  session: {
    id: string;
    title: string;
    link: string | null;
    pinned: boolean;
  } | null;
};

/** One repo worktree's PR for its branch (werkmeister-core getWorkspacePRs, via `gh`); url null when it has none. */
export type RepoPr = {
  repo: string;
  url: string | null;
  state: "OPEN" | "MERGED" | "CLOSED" | null;
  title: string | null;
  /** Absent from a core older than SW-47. */
  ci?: "pass" | "running" | "fail" | null;
  failingChecks?: number;
  /** GitHub's `mergeable`, as core's RepoPr; the strip's conflicts chip reads it (SW-1010). */
  mergeable?: "MERGEABLE" | "CONFLICTING" | "UNKNOWN" | null;
  /** Its place in GitHub's merge queue; absent when it is in none (SW-1507). */
  queuePosition?: number;
};

/** One container's health, as workspace-status reports it. */
export type ServiceHealth = {
  name: string;
  state: "healthy" | "starting" | "unhealthy" | "running" | "down";
};

/** Shared infra (`werkmeister infra connect`): the `infra` block of workspace-status. */
export type InfraStatus = {
  state: "up" | "partial" | "down" | "unknown";
  running: number;
  total: number;
  services: ServiceHealth[];
};

/** werkmeister-core `getWorkspaceResources`: one stats sweep, CPU in % of one core. */
export type WorkspaceResources = {
  projects: Record<string, { cpuPercent: number; memMib: number }>;
  host: { load: [number, number, number]; cores: number; featureCpuPercent: number };
};

/** One feature×service row of `werkmeister feature status --intercepts --json` (werkmeister-core `InterceptRow`). */
export type InterceptRow = {
  feature: string;
  service: string;
  deployment: string | null;
  interceptable: boolean;
  blocker: string | null;
  intercepted: boolean;
  /** Null when the owning feature can't be read: never treat that intercept as yours. */
  intercepted_by: string | null;
};

/** What `werkmeister feature status --intercepts --json` prints (werkmeister-core `InterceptsSnapshot`). */
export type InterceptsSnapshot = {
  available: boolean;
  /** On PATH, connected or not. Absent from a core older than SW-12: fall back to `available`. */
  installed?: boolean;
  connected_namespace: string | null;
  intercepts: InterceptRow[];
  /** Registry services with k8s coordinates; the rest get no intercept control. */
  remote_services: string[];
};

/** The wave sessions the daemon still has to open: the fields the pane draws of werkmeister-core's `SessionStarts` (SW-1763). */
export type SessionStarts = {
  paused: boolean;
  checked_at: number | null;
  added_at: number | null;
  entries: {
    workspace: string;
    state: "waiting" | "starting" | "needs-person" | "not-confirmed" | "started" | "failed";
    reason: string;
  }[];
};

/** One field of the Create tab's form, from the RJSF bundle getFormSchema builds. */
export type FormField = {
  key: string;
  title: string;
  /** The schema's description: one line under the title. */
  help: string;
  kind: "text" | "textarea" | "select" | "multi" | "check";
  options: string[];
  /** A select's shown label per option (`ui:enumNames`); {} shows the values. */
  labels: Record<string, string>;
  /** A multi-pick's options by group heading (`ui:options.groups`); {} draws them ungrouped. */
  groups: Record<string, string[]>;
  /** A refinable field's instruction for buildRefinePrompt ("" = its default); null when it has no Refine button. */
  refine: string | null;
  required: boolean;
  pattern: string | null;
  placeholder: string;
};

/** The RJSF bundle getFormSchema builds: what the browser form renders, and the Create tab too. */
export type FormBundle = {
  schema: {
    properties?: Record<
      string,
      {
        title?: string;
        description?: string;
        type?: string;
        enum?: string[];
        pattern?: string;
        items?: { enum?: string[] };
      }
    >;
    required?: string[];
  };
  uiSchema: Record<string, unknown>;
  formData: Draft;
};

/** The Create tab's values by field key; a multi-pick is a list. */
export type Draft = Record<string, string | string[] | boolean>;

declare module "claude-code" {
  interface PluginState {
    werkmeister: {
      rows: WorkspaceRow[];
      /** The AbovePrompt band's row: the workspace this session runs in; null outside one or before the first read. */
      bandRow: WorkspaceRow | null;
      error: string;
      busy: string;
      /** `close-out:<name>`, `abandon:<name>` or `intercept:<name>/<service>` between a button's two presses; '' when none is pending. */
      confirmEnd: string;
      /** The reason typed for a pending abandon. */
      abandonReason: string;
      note: string;
      infra: InfraStatus | null;
      /** `Can't reach the Docker engine: <cause>` from the last status read; null when Docker answered (SW-1423). */
      engineError: string | null;
      /** The last stats sweep, refreshed slower than rows; null when it failed, unset before the first. */
      resources: WorkspaceResources | null;
      /** The last intercept read; null when it failed or timed out. */
      intercepts: InterceptsSnapshot | null;
      /** The last read of the wave starts; null when it failed or core is older than SW-1763. */
      starts: SessionStarts | null;
      /** The configured issue tracker's sign-in check; null until checked or if the check failed. */
      tracker: { ok: boolean; reason?: string; fix: string } | null;
      /** Each workspace's repo PRs by workspace name; unset before the first poll (cards say `loading…`), refreshed slower than rows, as each is a `gh` call. */
      prs: Record<string, RepoPr[]>;
      /** How the last PR poll ended; `failed` reads `PRs unavailable · retry` on the cards. */
      prsPoll: "ok" | "failed";
      /** The PR poll's needs-you items and phase detail by workspace name (SW-487). */
      prNeeds: Record<string, { needs: NeedItem[]; phaseDetail: string | null }>;
      /** The ? legend is shown. */
      legend: boolean;
      /** Inline (above the prompt) the list shows one line per workspace; expanded it fills the room. */
      collapsed: boolean;
      /** Docked, the pane is opened at the widest the dock allows (45% of the terminal). */
      wide: boolean;
      /** The pane's open tab. */
      tab: "list" | "create";
      /** List only workspaces labelled `focus`. */
      focus: boolean;
      /**
       * The Create tab's form as loaded and the tracker's name; null until loaded. The raw
       * bundle, not the fields: state outlives a plugin reload, and fields are drawn from it fresh.
       */
      formSchema: { bundle: FormBundle; trackerLabel: string } | null;
      draft: Draft;
      /** '' idle, or what the Create tab is waiting on. */
      formBusy: "" | "fetch" | "create" | "refine";
      /** The Create tab's last-clicked text field, by key: the one drawn with a cursor. */
      focusedField: string;
      /** The project the Create tab last filled in from the repos (SW-925); a person's pick differs from it and is kept. */
      projectAuto: string;
      /** A main-loop model turn is running, from turn.start to turn.complete (SW-463). */
      turnRunning: boolean;
      /** Desktop's wrap_up box asked the person something; their next prompt answers it. It outlives its turn. */
      wrapUpOpen: boolean;
      /** The `at` of the held wake the band last prompted this session for; '' when none. */
      wakePrompted: string;
      /** The session was resumed and its transcript not yet checked for a cut-off question (SW-1582). */
      resumed: boolean;
      /** How many items, waiting ones included, were left at the Stop guard's last block; 0 once a stop went through (SW-1185). */
      stopBlocked: number;
      /** Each background task running at the last stop, by id, and when a stop first saw it, in ms (SW-1556). */
      stopTasksSeen: Record<string, number>;
    };
  }
}
