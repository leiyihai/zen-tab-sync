"use strict";

var { ExtensionCommon } = ChromeUtils.importESModule(
  "resource://gre/modules/ExtensionCommon.sys.mjs"
);

ChromeUtils.defineESModuleGetters(this, {
  SessionStore: "resource:///modules/sessionstore/SessionStore.sys.mjs",
});

const SKIP_URL_PREFIXES = [
  "about:",
  "chrome:",
  "moz-extension:",
  "resource:",
  "javascript:",
  "data:",
];

const ALLOWED_ABOUT = new Set(["about:newtab", "about:home", "about:blank"]);

function shouldSkipUrl(url) {
  if (!url) return true;
  for (const prefix of SKIP_URL_PREFIXES) {
    if (url.startsWith(prefix)) {
      return !ALLOWED_ABOUT.has(url);
    }
  }
  return false;
}

var zenWorkspaceSync = class extends ExtensionCommon.ExtensionAPI {
  getAPI(context) {
    const { Services } = ChromeUtils.import(
      "resource://gre/modules/Services.jsm"
    );

    return {
      zenWorkspaceSync: {
        /**
         * 获取所有工作区及其标签页完整数据
         */
        async getAllWorkspaceData() {
          try {
            const state = JSON.parse(SessionStore.getBrowserState());
            const workspaceMap = new Map();

            for (const win of state.windows || []) {
              // 收集工作区元数据
              if (win.zenWorkspaces) {
                for (const [uuid, wsData] of Object.entries(win.zenWorkspaces)) {
                  if (!workspaceMap.has(uuid)) {
                    workspaceMap.set(uuid, {
                      uuid,
                      name: wsData.name || "未命名工作区",
                      icon: wsData.icon || "",
                      tabs: [],
                    });
                  }
                }
              }

              // 收集标签页
              for (const tab of win.tabs || []) {
                const wsId = tab.zenWorkspace;
                if (!wsId) continue;

                const ws = workspaceMap.get(wsId);
                if (!ws) {
                  // 工作区可能不在 zenWorkspaces 中（已删除但标签仍存在）
                  workspaceMap.set(wsId, {
                    uuid: wsId,
                    name: "未知工作区",
                    icon: "",
                    tabs: [],
                  });
                  // 重新获取
                  const newWs = workspaceMap.get(wsId);
                  if (newWs) {
                    collectTabData(tab, newWs);
                  }
                  continue;
                }

                collectTabData(tab, ws);
              }
            }

            // 没有工作区数据时，尝试通过 DOM 获取
            if (workspaceMap.size === 0) {
              fallbackDomCollection(workspaceMap, Services);
            }

            return {
              workspaces: Array.from(workspaceMap.values()),
              timestamp: Date.now(),
              zenVersion: Services.appinfo.version,
            };
          } catch (e) {
            console.error("[ZenTabSync] getAllWorkspaceData error:", e);
            throw new Error(`获取工作区数据失败: ${e.message}`);
          }
        },

        /**
         * 恢复工作区数据（尽力而为，将标签页在当前窗口打开）
         */
        async restoreWorkspaceData(data) {
          try {
            const win = Services.wm.getMostRecentWindow("navigator:browser");
            if (!win) {
              throw new Error("找不到浏览器窗口");
            }

            const results = {
              workspacesCreated: 0,
              tabsOpened: 0,
              tabsFailed: 0,
              errors: [],
            };

            for (const ws of data.workspaces || []) {
              // 尝试切换到/创建工作区
              try {
                await switchToWorkspace(win, ws);
              } catch (e) {
                results.errors.push(`工作区 "${ws.name}" 切换失败: ${e.message}`);
              }

              // 恢复标签页
              for (const tab of ws.tabs || []) {
                try {
                  const createProps = {
                    url: tab.url || "about:newtab",
                    pinned: tab.type === "pinned" || tab.type === "essential",
                    active: false,
                  };

                  const newTab = win.gBrowser.addTab(
                    createProps.url,
                    { createProperties: createProps }
                  );

                  if (newTab) {
                    // 设置工作区归属
                    if (ws.uuid) {
                      newTab.setAttribute("zen-workspace-id", ws.uuid);
                    }
                    // 设置常驻标签页标记
                    if (tab.type === "essential") {
                      newTab.setAttribute("zen-essential", "true");
                      newTab.setAttribute("pinned", "true");
                    }
                    results.tabsOpened++;
                  }
                } catch (e) {
                  results.tabsFailed++;
                  results.errors.push(`标签页 "${tab.url}" 恢复失败: ${e.message}`);
                }
              }
            }

            return results;
          } catch (e) {
            console.error("[ZenTabSync] restoreWorkspaceData error:", e);
            throw new Error(`恢复数据失败: ${e.message}`);
          }
        },

        async getVersion() {
          const { Services } = ChromeUtils.import(
            "resource://gre/modules/Services.jsm"
          );
          return Services.appinfo.version;
        },
      },
    };
  }
};

/**
 * 从 session tab 收集标签数据
 */
function collectTabData(tab, ws) {
  const entry = tab.entries && tab.entries[tab.index - 1];
  if (!entry || shouldSkipUrl(entry.url)) return;

  // 根据 priority 确定类型：essential > pinned > regular
  let type = "regular";
  if (tab.zenEssential) {
    type = "essential";
  } else if (tab.pinned) {
    type = "pinned";
  }

  ws.tabs.push({
    url: entry.url,
    title: entry.title || "",
    type: type,
  });
}

/**
 * 备选方案：通过 DOM 属性收集工作区数据
 */
function fallbackDomCollection(workspaceMap, Services) {
  const win = Services.wm.getMostRecentWindow("navigator:browser");
  if (!win || !win.gBrowser) return;

  const workspaceSet = new Map();

  for (const tab of win.gBrowser.tabs) {
    const wsId = tab.getAttribute("zen-workspace-id");
    if (!wsId) continue;

    if (!workspaceSet.has(wsId)) {
      workspaceSet.set(wsId, {
        uuid: wsId,
        name: `工作区 ${workspaceSet.size + 1}`,
        icon: "",
        tabs: [],
      });
    }

    const ws = workspaceSet.get(wsId);
    const browser = tab.linkedBrowser;
    const url = browser?.currentURI?.spec || "";
    const title = browser?.contentTitle || tab.label || "";

    if (shouldSkipUrl(url)) continue;

    let type = "regular";
    if (tab.hasAttribute("zen-essential") && tab.getAttribute("zen-essential") === "true") {
      type = "essential";
    } else if (tab.pinned) {
      type = "pinned";
    }

    ws.tabs.push({ url, title, type });
  }

  for (const [id, ws] of workspaceSet) {
    workspaceMap.set(id, ws);
  }
}

/**
 * 切换到指定工作区
 */
async function switchToWorkspace(win, wsData) {
  // 尝试使用 Zen 内部 API 切换工作区
  if (win.gZenWorkspaces) {
    const ws = win.gZenWorkspaces._workspaceCache?.get(wsData.uuid);
    if (ws) {
      await win.gZenWorkspaces.selectWorkspace(wsData.uuid, win);
      return;
    }
    // 工作区不存在，尝试创建
    if (win.gZenWorkspaces.createAndSaveWorkspace) {
      const newWs = await win.gZenWorkspaces.createAndSaveWorkspace(
        wsData.name || "恢复的工作区",
        wsData.icon || ""
      );
      if (newWs) {
        await win.gZenWorkspaces.selectWorkspace(newWs.uuid, win);
        return;
      }
    }
  }

  // 降级：仅切换当前活动工作区
  if (win.gZenWorkspaces && win.gZenWorkspaces.activeWorkspace?.uuid !== wsData.uuid) {
    try {
      await win.gZenWorkspaces.selectWorkspace(wsData.uuid, win);
    } catch (e) {
      console.warn("[ZenTabSync] 无法切换工作区:", e.message);
    }
  }
}
