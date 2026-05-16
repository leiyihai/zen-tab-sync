"use strict";

/**
 * 后台脚本
 * 处理同步调度、消息通信和生命周期管理
 */

// ============ 生命周期 ============

// 插件安装/更新时初始化
browser.runtime.onInstalled.addListener(async (details) => {
  console.log("[ZenTabSync] 插件已安装/更新:", details.reason);

  // 初始化默认配置
  const config = await Storage.getSyncConfig();

  // 创建默认同步文件夹路径
  if (!config.baidu_sync_folder) {
    await Storage.set(Storage.keys.BAIDU_SYNC_FOLDER, "/apps/zen-tab-sync/");
  }

  // 如果是首次安装，打开设置页面
  if (details.reason === "install") {
    browser.runtime.openOptionsPage();
  }

  // 设置自动同步
  await SyncEngine.startAutoSync();
});

// 浏览器启动时恢复自动同步
browser.runtime.onStartup.addListener(async () => {
  console.log("[ZenTabSync] 浏览器启动，恢复自动同步");
  await SyncEngine.startAutoSync();
});

// ============ 定时器 (Alarms) ============

browser.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === "auto-sync") {
    console.log("[ZenTabSync] 自动同步触发");

    const isAuth = await BaiduApi.isAuthenticated().catch(() => false);
    if (!isAuth) {
      console.log("[ZenTabSync] 未登录，跳过自动同步");
      return;
    }

    await SyncEngine.uploadSync(false);
  }
});

// ============ 消息处理 ============

browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
  handleMessage(message, sender).then(sendResponse).catch((e) => {
    sendResponse({ success: false, error: e.message });
  });
  return true; // 保持消息通道打开（异步响应）
});

async function handleMessage(message, sender) {
  switch (message.type) {
    // ===== 同步操作 =====
    case "sync:upload":
      return SyncEngine.uploadSync(true);

    case "sync:download":
      return SyncEngine.downloadSync(true);

    case "sync:status":
      return Storage.get(Storage.keys.LAST_SYNC_STATUS);

    case "sync:getConfig":
      return Storage.getSyncConfig();

    // ===== 百度网盘认证 =====
    case "baidu:authorize":
      return BaiduApi.authorize().then(() => ({
        success: true,
        message: "授权成功",
      }));

    case "baidu:isAuthenticated":
      return { authenticated: await BaiduApi.isAuthenticated() };

    case "baidu:logout":
      await BaiduApi.logout();
      return { success: true, message: "已登出" };

    case "baidu:getUserInfo":
      // 直接返回，调用方处理 errno
      return BaiduApi.getUserInfo();

    case "baidu:getQuota":
      return BaiduApi.getQuota();

    // ===== 设置操作 =====
    case "settings:save":
      await Storage.setMany(message.data);
      // 如果同步间隔改变，重新设置定时器
      if (message.data.sync_interval !== undefined ||
          message.data.auto_sync_enabled !== undefined) {
        await SyncEngine.startAutoSync();
      }
      return { success: true };

    case "settings:get":
      return Storage.getMany(message.keys);

    // ===== 数据操作 =====
    case "data:preview":
      return SyncEngine.collectCurrentData();

    case "data:getBackup":
      return Storage.get("last_restore_backup");

    // ===== 确认对话框 =====
    case "confirmRestore":
      // 消息从 sync-engine 发到 popup，通过 runtime 广播
      // popup 监听这个消息并显示确认对话框
      return { confirmed: true };

    default:
      return { success: false, error: `未知消息类型: ${message.type}` };
  }
}

// ============ 标签页事件监听 ============

// 标签页更新时，如果开启了自动同步，延迟触发一次同步
let autoSyncTimeout = null;

browser.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  // 只关心 URL 变化（页面加载完成）
  if (changeInfo.status !== "complete") return;

  // 跳过非 HTTP(S) 页面
  if (!tab.url || !tab.url.startsWith("http")) return;

  scheduleAutoSyncDebounce();
});

browser.tabs.onCreated.addListener((tab) => {
  if (!tab.url || !tab.url.startsWith("http")) return;
  scheduleAutoSyncDebounce();
});

browser.tabs.onRemoved.addListener(() => {
  scheduleAutoSyncDebounce();
});

browser.tabs.onMoved.addListener(() => {
  scheduleAutoSyncDebounce();
});

/**
 * 防抖：标签页变化后 2 分钟自动同步一次
 * 避免频繁同步导致 API 限流
 */
function scheduleAutoSyncDebounce() {
  if (autoSyncTimeout) {
    clearTimeout(autoSyncTimeout);
  }

  Storage.get(Storage.keys.AUTO_SYNC_ENABLED).then((enabled) => {
    if (!enabled) return;

    autoSyncTimeout = setTimeout(async () => {
      const isAuth = await BaiduApi.isAuthenticated().catch(() => false);
      if (isAuth) {
        console.log("[ZenTabSync] 检测到标签页变化，触发增量同步");
        await SyncEngine.uploadSync(false);
      }
    }, 2 * 60 * 1000); // 2 分钟防抖
  });
}

// ============ 首次启动检查 ============

(async function init() {
  console.log("[ZenTabSync] 后台脚本已启动");

  // 验证 experiment API 是否可用
  try {
    const version = await browser.zenWorkspaceSync.getVersion();
    console.log(`[ZenTabSync] Zen 版本: ${version}`);
  } catch (e) {
    console.warn("[ZenTabSync] Experiment API 不可用:", e.message);
    console.warn(
      "[ZenTabSync] 请确保在 Zen 浏览器中加载此插件，" +
      "并已启用 experiment_apis 支持"
    );
  }

  // 恢复自动同步状态
  await SyncEngine.startAutoSync();
})();
