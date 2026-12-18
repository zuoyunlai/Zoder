import type { ListSessionsResponse } from "@agentclientprotocol/sdk";
import type {
  AcpConnection,
  AgentMention,
  ContextReport,
  ToolListItem,
} from "../acp/connection";
import type { CapabilityId } from "../backendCapabilities";
import { errorMessage } from "../errors";
import { filterUserInvocableCommands, type SkillEntry } from "../skills";
import type { SlashCommand } from "../slashCommands";
import type { AppState } from "./store";

type CatalogKey =
  | "listSchedules"
  | "createSchedule"
  | "updateSchedule"
  | "deleteSchedule"
  | "pauseSchedule"
  | "unpauseSchedule"
  | "runScheduleNow"
  | "listScheduleSessions"
  | "listRecipes"
  | "saveRecipe"
  | "decodeRecipe"
  | "parseRecipe"
  | "encodeRecipe"
  | "recipeToYaml"
  | "deleteRecipe"
  | "listExtensions"
  | "setExtensionEnabled"
  | "addExtension"
  | "removeExtension"
  | "listSkills"
  | "listSkillLayers"
  | "createSkill"
  | "updateSkill"
  | "deleteSkill"
  | "exportSkill"
  | "importSkill"
  | "listApps"
  | "importApp"
  | "exportApp"
  | "deleteApp"
  | "listSlashCommands"
  | "listTools"
  | "listAgentMentions"
  | "loadContextReport"
  | "setToolPermissions";

interface CatalogDeps {
  ensureConnection: () => Promise<AcpConnection>;
  gooseAction: <T>(
    family: CapabilityId | null,
    label: string,
    call: () => Promise<T>,
  ) => Promise<T>;
  gooseOptional: <T>(
    family: CapabilityId | null,
    fallback: T,
    call: () => Promise<T>,
  ) => Promise<T>;
  get: () => Pick<AppState, "workspace" | "currentId">;
  set: (partial: Partial<AppState>) => void;
}

export function createCatalogActions(deps: CatalogDeps): Pick<AppState, CatalogKey> {
  const { ensureConnection, gooseAction, gooseOptional, get, set } = deps;
  return {
    async listSchedules() {
      const conn = await ensureConnection();
      if (!conn.listSchedules) {
        throw new Error("当前后端不支持定时计划");
      }
      return gooseAction("schedules", "定时计划", () => conn.listSchedules!());
    },

    async createSchedule(input) {
      const conn = await ensureConnection();
      if (!conn.createSchedule) {
        throw new Error("当前后端不支持定时计划");
      }
      await gooseAction("schedules", "定时计划", () =>
        conn.createSchedule!(input),
      );
    },

    async updateSchedule(id, cron) {
      const conn = await ensureConnection();
      if (!conn.updateSchedule) {
        throw new Error("当前后端不支持定时计划");
      }
      await gooseAction("schedules", "定时计划", () =>
        conn.updateSchedule!(id, cron),
      );
    },

    async deleteSchedule(id) {
      const conn = await ensureConnection();
      if (!conn.deleteSchedule) {
        throw new Error("当前后端不支持定时计划");
      }
      await gooseAction("schedules", "定时计划", () =>
        conn.deleteSchedule!(id),
      );
    },

    async pauseSchedule(id) {
      const conn = await ensureConnection();
      if (!conn.pauseSchedule) {
        throw new Error("当前后端不支持定时计划");
      }
      await gooseAction("schedules", "定时计划", () => conn.pauseSchedule!(id));
    },

    async unpauseSchedule(id) {
      const conn = await ensureConnection();
      if (!conn.unpauseSchedule) {
        throw new Error("当前后端不支持定时计划");
      }
      await gooseAction("schedules", "定时计划", () =>
        conn.unpauseSchedule!(id),
      );
    },

    async runScheduleNow(id) {
      const conn = await ensureConnection();
      if (!conn.runScheduleNow) {
        throw new Error("当前后端不支持定时计划");
      }
      return gooseAction("schedules", "定时计划", () =>
        conn.runScheduleNow!(id),
      );
    },

    async listScheduleSessions(id, limit = 5) {
      const conn = await ensureConnection();
      if (!conn.listScheduleSessions) {
        return [];
      }
      const result = await gooseOptional<ListSessionsResponse>(
        "schedules",
        { sessions: [] },
        async () =>
          (await conn.listScheduleSessions!(id, limit)) as ListSessionsResponse,
      );
      return result.sessions ?? [];
    },

    async listRecipes() {
      const conn = await ensureConnection();
      if (!conn.listRecipes) {
        throw new Error("当前后端不支持配方");
      }
      return gooseAction("recipes", "配方", () => conn.listRecipes!());
    },

    async saveRecipe(recipe, id) {
      const conn = await ensureConnection();
      if (!conn.saveRecipe) {
        throw new Error("当前后端不支持配方");
      }
      const saved = await gooseAction("recipes", "配方", () =>
        conn.saveRecipe!(recipe, id),
      );
      return saved.id;
    },

    async decodeRecipe(deeplink) {
      const conn = await ensureConnection();
      if (!conn.decodeRecipe) {
        throw new Error("当前后端不支持配方");
      }
      return gooseAction("recipes", "配方", () =>
        conn.decodeRecipe!(deeplink),
      );
    },

    async parseRecipe(content) {
      const conn = await ensureConnection();
      if (!conn.parseRecipe) {
        throw new Error("当前后端不支持配方");
      }
      return gooseAction("recipes", "配方", () => conn.parseRecipe!(content));
    },

    async encodeRecipe(recipe) {
      const conn = await ensureConnection();
      if (!conn.encodeRecipe) {
        throw new Error("当前后端不支持配方");
      }
      return gooseAction("recipes", "配方", () => conn.encodeRecipe!(recipe));
    },

    async recipeToYaml(recipe) {
      const conn = await ensureConnection();
      if (!conn.recipeToYaml) {
        throw new Error("当前后端不支持配方");
      }
      return gooseAction("recipes", "配方", () => conn.recipeToYaml!(recipe));
    },

    async deleteRecipe(id) {
      const conn = await ensureConnection();
      if (!conn.deleteRecipe) {
        throw new Error("当前后端不支持配方");
      }
      await gooseAction("recipes", "配方", () => conn.deleteRecipe!(id));
    },

    async listExtensions() {
      const conn = await ensureConnection();
      if (!conn.listExtensions) {
        throw new Error("当前后端不支持扩展管理");
      }
      return gooseAction("extensions", "扩展管理", () => conn.listExtensions!());
    },

    async setExtensionEnabled(configKey, enabled) {
      const conn = await ensureConnection();
      if (!conn.setExtensionEnabled) {
        throw new Error("当前后端不支持扩展管理");
      }
      await gooseAction("extensions", "扩展管理", () =>
        conn.setExtensionEnabled!(configKey, enabled),
      );
    },

    async addExtension(extension, enabled) {
      const conn = await ensureConnection();
      if (!conn.addExtension) {
        throw new Error("当前后端不支持扩展管理");
      }
      await gooseAction("extensions", "扩展管理", () =>
        conn.addExtension!(extension, enabled),
      );
    },

    async removeExtension(configKey) {
      const conn = await ensureConnection();
      if (!conn.removeExtension) {
        throw new Error("当前后端不支持扩展管理");
      }
      await gooseAction("extensions", "扩展管理", () =>
        conn.removeExtension!(configKey),
      );
    },

    async listSkills() {
      const conn = await ensureConnection();
      if (!conn.listSkills) {
        throw new Error("当前后端不支持技能");
      }
      return gooseAction("skills", "技能", () =>
        conn.listSkills!(get().workspace),
      );
    },

    async listSkillLayers() {
      const conn = await ensureConnection();
      // One request: layered list preferred, plain list as the older fallback.
      return gooseAction("skills", "技能", async () => {
        if (conn.listSkillLayers) {
          return conn.listSkillLayers(get().workspace);
        }
        if (conn.listSkills) {
          return conn.listSkills(get().workspace);
        }
        throw new Error("当前后端不支持技能");
      });
    },

    async createSkill(input) {
      const conn = await ensureConnection();
      if (!conn.createSkill) {
        throw new Error("当前后端不支持技能");
      }
      await gooseAction("skills", "技能", () =>
        conn.createSkill!(input, get().workspace),
      );
    },

    async updateSkill(entry, input) {
      const conn = await ensureConnection();
      if (!conn.updateSkill) {
        throw new Error("当前后端不支持技能");
      }
      await gooseAction("skills", "技能", () => conn.updateSkill!(entry, input));
    },

    async deleteSkill(entry) {
      const conn = await ensureConnection();
      if (!conn.deleteSkill) {
        throw new Error("当前后端不支持技能");
      }
      await gooseAction("skills", "技能", () => conn.deleteSkill!(entry));
    },

    async exportSkill(entry) {
      const conn = await ensureConnection();
      if (!conn.exportSkill) {
        throw new Error("当前后端不支持技能");
      }
      return gooseAction("skills", "技能", () => conn.exportSkill!(entry));
    },

    async importSkill(data, global) {
      const conn = await ensureConnection();
      if (!conn.importSkill) {
        throw new Error("当前后端不支持技能");
      }
      const imported = await gooseAction("skills", "技能", () =>
        conn.importSkill!(data, get().workspace, global),
      );
      return imported;
    },

    async listApps() {
      const conn = await ensureConnection();
      if (!conn.listApps) {
        throw new Error("当前后端不支持应用");
      }
      return gooseAction("apps", "应用", () => conn.listApps!());
    },

    async importApp(html) {
      const conn = await ensureConnection();
      if (!conn.importApp) {
        throw new Error("当前后端不支持应用");
      }
      const result = await gooseAction("apps", "应用", () =>
        conn.importApp!(html),
      );
      return result.name;
    },

    async exportApp(name) {
      const conn = await ensureConnection();
      if (!conn.exportApp) {
        throw new Error("当前后端不支持应用");
      }
      return gooseAction("apps", "应用", () => conn.exportApp!(name));
    },

    async deleteApp(name) {
      const conn = await ensureConnection();
      if (!conn.deleteApp) {
        throw new Error("当前后端不支持应用");
      }
      await gooseAction("apps", "应用", () => conn.deleteApp!(name));
    },

    async listSlashCommands() {
      const conn = await ensureConnection();
      if (!conn.listSlashCommands) {
        return [];
      }
      try {
        const commands = await gooseOptional<SlashCommand[]>(null, [], () =>
          conn.listSlashCommands!(get().workspace, get().currentId ?? undefined),
        );
        if (!conn.listSkills) return commands;
        try {
          const skills = await gooseOptional<SkillEntry[] | null>(
            "skills",
            null,
            () => conn.listSkills!(get().workspace),
          );
          if (!skills) return commands;
          return filterUserInvocableCommands(commands, skills);
        } catch {
          return commands;
        }
      } catch {
        return [];
      }
    },

    async listTools(sessionId) {
      try {
        const conn = await ensureConnection();
        if (!conn.listTools) return [];
        return await gooseOptional<ToolListItem[]>("tools", [], () =>
          conn.listTools!(sessionId),
        );
      } catch (error) {
        set({ error: errorMessage(error) });
        return [];
      }
    },

    async listAgentMentions(options) {
      try {
        const conn = await ensureConnection();
        if (!conn.listAgentMentions) return [];
        return await gooseOptional<AgentMention[]>(null, [], () =>
          conn.listAgentMentions!(options),
        );
      } catch {
        return [];
      }
    },

    async loadContextReport(sessionId) {
      const id = sessionId ?? get().currentId;
      if (!id) return;
      try {
        const conn = await ensureConnection();
        if (!conn.getContextReport) return;
        const report = await gooseOptional<ContextReport | undefined>(
          "contextReport",
          undefined,
          () => conn.getContextReport!(id),
        );
        if (!report) return;
        if (get().currentId === id) set({ contextReport: report });
      } catch {
        // The status bar keeps showing the usage number when the report fails.
      }
    },

    async setToolPermissions(entries) {
      try {
        const conn = await ensureConnection();
        if (!conn.setToolPermissions) return;
        const applied = await gooseOptional<boolean>("tools", false, async () => {
          await conn.setToolPermissions!(entries);
          return true;
        });
        if (!applied) return;
        set({ notice: "工具权限已更新" });
      } catch (error) {
        set({ error: errorMessage(error) });
      }
    },
  };
}
