"use strict";

/**
 * 同步引擎
 * 负责数据序列化、同步协调、冲突解决
 */

const SYNC_FILE_PATH = "/apps/zen-tab-sync/workspace-data.json";
const SYNC_VERSION = 1;

const SyncEngine = {
  /**
   * 从 Zen 浏览器获取当前完整数据
   */
  async collectCurrentData() {
    try {
      const data = await browser.zenWorkspaceSync.getAllWorkspaceData();

      // 添加同步元数据
      const syncData = {
        version: SYNC_VERSION,
        timestamp: data.timestamp || Date.now(),
        zenVersion: data.zenVersion || "unknown",
        deviceId: await this.getDeviceId(),
        deviceName: await this.getDeviceName(),
        workspaces: data.workspaces.map((ws) => ({
          uuid: ws.uuid,
          name: ws.name,
          icon: ws.icon || "",
          tabs: (ws.tabs || []).map((tab, idx) => ({
            url: tab.url,
            title: tab.title || "",
            type: tab.type || "regular",
            position: idx,
          })),
        })),
      };

      return syncData;
    } catch (e) {
      console.error("[ZenTabSync] 收集数据失败:", e);
      throw e;
    }
  },

  /**
   * 计算数据哈希（用于变更检测）
   */
  async computeDataHash(data) {
    const json = JSON.stringify(data);
    const encoder = new TextEncoder();
    const buffer = encoder.encode(json);
    const hashBuffer = await crypto.subtle.digest("SHA-256", buffer);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map((b) => b.toString(16).padStart(2, "0")).join("");
  },

  /**
   * 执行上传同步
   */
  async uploadSync(showNotification = true) {
    const status = { success: false, message: "", timestamp: Date.now() };

    try {
      // 1. 检查认证
      const isAuth = await BaiduApi.isAuthenticated();
      if (!isAuth) {
        throw new Error("未登录百度网盘，请在设置中完成授权");
      }

      // 2. 收集当前数据
      await Storage.updateSyncStatus("uploading", "正在收集工作区数据...");
      const data = await this.collectCurrentData();

      // 3. 检查是否有变更（通过比较哈希值）
      const dataHash = await this.computeDataHash(data);
      const lastHash = await Storage.get(Storage.keys.LAST_SYNC_DATA_HASH);

      if (lastHash === dataHash) {
        await Storage.updateSyncStatus("success", "数据未变化，无需同步");
        if (showNotification) {
          this.notify("同步完成", "数据未变化，无需上传");
        }
        return { success: true, message: "数据未变化", skipped: true };
      }

      // 4. 检查远程数据（冲突检测）
      await Storage.updateSyncStatus("uploading", "正在检查远程数据...");
      const remoteData = await BaiduApi.downloadText(SYNC_FILE_PATH);
      const conflictStrategy = await Storage.get(Storage.keys.CONFLICT_STRATEGY);

      if (remoteData) {
        try {
          const remote = JSON.parse(remoteData);
          if (remote.deviceId !== data.deviceId && remote.timestamp > data.timestamp) {
            // 远程数据更新，根据策略处理
            if (conflictStrategy === "remote_wins") {
              throw new Error("远程数据更新，已跳过本次上传（远程优先策略）");
            }
            // last_write_wins: 继续上传（覆盖远程）
          }
        } catch {
          // 远程数据解析失败，继续上传覆盖
        }
      }

      // 5. 序列化并上传
      await Storage.updateSyncStatus("uploading", "正在上传到百度网盘...");
      const jsonData = JSON.stringify(data, null, 2);
      const result = await BaiduApi.uploadText(SYNC_FILE_PATH, jsonData);

      if (result.errno !== 0) {
        throw new Error(`上传失败: ${result.errmsg || result.errno}`);
      }

      // 6. 保存同步元数据
      await Storage.saveSyncMetadata(data.timestamp, dataHash);
      await Storage.updateSyncStatus("success", `上传成功 (${new Date().toLocaleTimeString()})`);

      if (showNotification) {
        const tabCount = data.workspaces.reduce((sum, ws) => sum + ws.tabs.length, 0);
        this.notify(
          "同步成功",
          `已上传 ${data.workspaces.length} 个工作区，${tabCount} 个标签页`
        );
      }

      return { success: true, message: "上传完成", workspaceCount: data.workspaces.length };
    } catch (e) {
      console.error("[ZenTabSync] 上传同步失败:", e);
      await Storage.updateSyncStatus("error", e.message);

      if (showNotification) {
        this.notify("同步失败", e.message);
      }

      return { success: false, message: e.message };
    }
  },

  /**
   * 执行下载同步（从云端恢复数据）
   */
  async downloadSync(showNotification = true) {
    try {
      // 1. 检查认证
      const isAuth = await BaiduApi.isAuthenticated();
      if (!isAuth) {
        throw new Error("未登录百度网盘，请在设置中完成授权");
      }

      // 2. 下载远程数据
      await Storage.updateSyncStatus("downloading", "正在从百度网盘下载数据...");
      const rawData = await BaiduApi.downloadText(SYNC_FILE_PATH);

      if (!rawData) {
        throw new Error("云端未找到同步数据，请先上传一次");
      }

      const data = JSON.parse(rawData);

      if (!data.workspaces || !Array.isArray(data.workspaces)) {
        throw new Error("云端数据格式无效");
      }

      // 3. 检查版本兼容性
      if (data.version && data.version > SYNC_VERSION) {
        throw new Error(
          `云端数据版本 (v${data.version}) 高于当前支持版本 (v${SYNC_VERSION})，请更新插件`
        );
      }

      // 4. 收集本地当前数据（备份）
      await Storage.updateSyncStatus("downloading", "正在备份本地数据...");
      const localData = await this.collectCurrentData();
      const localBackup = JSON.stringify(localData, null, 2);

      // 保存备份到 localStorage
      await Storage.set("last_restore_backup", localBackup);

      // 5. 询问用户确认（如果是恢复操作）
      const tabCount = data.workspaces.reduce((sum, ws) => sum + (ws.tabs || []).length, 0);
      const confirmed = await this.confirmRestore(data.workspaces.length, tabCount, data.deviceName);

      if (!confirmed) {
        await Storage.updateSyncStatus("cancelled", "用户取消恢复操作");
        return { success: false, message: "用户取消", cancelled: true };
      }

      // 6. 恢复数据到浏览器
      await Storage.updateSyncStatus("downloading", "正在恢复工作区和标签页...");
      const result = await browser.zenWorkspaceSync.restoreWorkspaceData(data);

      // 7. 更新同步元数据
      const dataHash = await this.computeDataHash(data);
      await Storage.saveSyncMetadata(data.timestamp || Date.now(), dataHash);
      await Storage.updateSyncStatus("success", `恢复成功 (${new Date().toLocaleTimeString()})`);

      if (showNotification) {
        this.notify(
          "恢复完成",
          `已恢复 ${data.workspaces.length} 个工作区，成功打开 ${result.tabsOpened} 个标签页`
        );
      }

      return {
        success: true,
        message: "恢复完成",
        tabsOpened: result.tabsOpened,
        tabsFailed: result.tabsFailed,
      };
    } catch (e) {
      console.error("[ZenTabSync] 下载同步失败:", e);
      await Storage.updateSyncStatus("error", e.message);

      if (showNotification) {
        this.notify("恢复失败", e.message);
      }

      return { success: false, message: e.message };
    }
  },

  /**
   * 恢复确认对话框
   */
  async confirmRestore(workspaceCount, tabCount, sourceDevice) {
    // 通过 runtime.sendMessage 发送确认请求到 popup
    // 如果 popup 没打开，则默认确认
    try {
      const response = await browser.runtime.sendMessage({
        type: "confirmRestore",
        workspaceCount,
        tabCount,
        sourceDevice: sourceDevice || "未知设备",
      });

      // 如果有活跃的 popup 监听器，等待其响应
      // 如果没有，这里会抛出错误，默认允许恢复
      return response?.confirmed !== false;
    } catch {
      // popup 未打开，默认允许
      return true;
    }
  },

  /**
   * 启动自动同步
   */
  async startAutoSync() {
    const enabled = await Storage.get(Storage.keys.AUTO_SYNC_ENABLED);
    const interval = await Storage.get(Storage.keys.SYNC_INTERVAL);

    if (enabled) {
      browser.alarms.create("auto-sync", {
        periodInMinutes: interval,
      });
      console.log(`[ZenTabSync] 自动同步已启动，间隔: ${interval} 分钟`);
    } else {
      await browser.alarms.clear("auto-sync");
      console.log("[ZenTabSync] 自动同步已停止");
    }
  },

  /**
   * 停止自动同步
   */
  async stopAutoSync() {
    await browser.alarms.clear("auto-sync");
    console.log("[ZenTabSync] 自动同步已停止");
  },

  /**
   * 获取设备 ID
   */
  async getDeviceId() {
    let deviceId = await Storage.get("device_id");
    if (!deviceId) {
      deviceId = crypto.randomUUID();
      await Storage.set("device_id", deviceId);
    }
    return deviceId;
  },

  /**
   * 获取设备名称
   */
  async getDeviceName() {
    let deviceName = await Storage.get("device_name");
    if (!deviceName) {
      deviceName = `Zen Browser (${navigator.platform || "Unknown"})`;
    }
    return deviceName;
  },

  /**
   * 发送浏览器通知
   */
  notify(title, message) {
    try {
      browser.notifications.create({
        type: "basic",
        iconUrl: browser.runtime.getURL("icons/icon-48.png"),
        title,
        message,
      });
    } catch {
      // 静默忽略通知失败
    }
  },
};

if (typeof globalThis !== "undefined") {
  globalThis.SyncEngine = SyncEngine;
}
