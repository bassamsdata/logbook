import type { AgentKind } from "../../shared/types.ts";
import { claudeSource } from "./claude.ts";
import { codexSource } from "./codex.ts";
import { opencodeSource } from "./opencode.ts";
import { piSource } from "./pi.ts";
import type { Source } from "./types.ts";

export const SOURCES: Record<AgentKind, Source> = { claude: claudeSource, codex: codexSource, pi: piSource, opencode: opencodeSource };
