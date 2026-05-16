"use strict";

/**
 * Options 页面脚本
 * 处理设置页面的全部交互
 */

// ============ DOM 引用 ============

const els = {
  appKey: document.getElementById("appKey"),
  secretKey: document.getElementById("secretKey"),
  syncFolder: document.getElementById("syncFolder"),
  autoSyncEnabled: document.getElementById("autoSyncEnabled"),
  syncInterval: document.getElementById("syncInterval"),
  conflictStrategy: document.getElementById("conflictStrategy"),
  deviceName: document.getElementById("deviceName"),
  authStatus: document.getElementById("authStatus"),
  authDot: document.getElementById("authDot"),
  authText: document.getElementById("authText"),
  quotaTotal: document.getElementById("quotaTotal"),
  quotaUsed: document.getElementById("quotaUsed"),
  userName: document.getElementById("userName"),
  userType: document.getElementById("userType"),
  toast: document.getElementById("toast"),
};

// ============ 初始化 ============

document.addEventListener("DOMContentLoaded", async () => {
  await loadSettings();
  await refreshAuthStatus();
  await loadQuotaInfo();

  // 绑定事件
  document.getElementById("btnSave").addEventListener("click", saveSettings);
  document.getElementById("btnAuthorize").addEventListener("click", authorize);
  document.getElementById("btnLogout").addEventListener("click", logout);
  document.getElementById("btnRefreshQuota").addEventListener("click", loadQuotaInfo);
});

// ============ 加载/保存设置 ============

async function loadSettings() {
  try {
    const config = await browser.runtime.sendMessage({
      type: "settings:get",
      keys: [
        "baidu_app_key",
        "baidu_secret_key",
        "baidu_sync_folder",
        "auto_sync_enabled",
        "sync_interval",
        "conflict_strategy",
        "device_name",
      ],
    });

    els.appKey.value = config.baidu_app_key || "";
    els.secretKey.value = config.baidu_secret_key || "";
    els.syncFolder.value = config.baidu_sync_folder || "/apps/zen-tab-sync/";
    els.autoSyncEnabled.checked = config.auto_sync_enabled || false;
    els.syncInterval.value = config.sync_interval || 30;
    els.conflictStrategy.value = config.conflict_strategy || "last_write_wins";
    els.deviceName.value = config.device_name || "";
  } catch (e) {
    showToast("加载设置失败: " + e.message, true);
  }
}

async function saveSettings() {
  try {
    await browser.runtime.sendMessage({
      type: "settings:save",
      data: {
        baidu_app_key: els.appKey.value.trim(),
        baidu_secret_key: els.secretKey.value.trim(),
        baidu_sync_folder: els.syncFolder.value.trim() || "/apps/zen-tab-sync/",
        auto_sync_enabled: els.autoSyncEnabled.checked,
        sync_interval: parseInt(els.syncInterval.value),
        conflict_strategy: els.conflictStrategy.value,
        device_name: els.deviceName.value.trim(),
      },
    });

    showToast("设置已保存");
  } catch (e) {
    showToast("保存失败: " + e.message, true);
  }
}

// ============ 认证 ============

async function authorize() {
  // 先保存 App Key 和 Secret Key（需要这两个才能启动 OAuth）
  await browser.runtime.sendMessage({
    type: "settings:save",
    data: {
      baidu_app_key: els.appKey.value.trim(),
      baidu_secret_key: els.secretKey.value.trim(),
    },
  });

  const appKey = els.appKey.value.trim();
  const secretKey = els.secretKey.value.trim();

  if (!appKey || !secretKey) {
    showToast("请先填写 App Key 和 Secret Key", true);
    return;
  }

  try {
    document.getElementById("btnAuthorize").disabled = true;
    document.getElementById("btnAuthorize").textContent = "正在授权...";

    const result = await browser.runtime.sendMessage({ type: "baidu:authorize" });

    if (result.success) {
      await refreshAuthStatus();
      await loadQuotaInfo();
      showToast("百度网盘授权成功");
    } else {
      showToast("授权失败: " + (result.error || "未知错误"), true);
    }
  } catch (e) {
    showToast("授权失败: " + e.message, true);
  } finally {
    document.getElementById("btnAuthorize").disabled = false;
    document.getElementById("btnAuthorize").textContent = "登录百度网盘";
  }
}

async function logout() {
  try {
    await browser.runtime.sendMessage({ type: "baidu:logout" });
    await refreshAuthStatus();
    els.quotaTotal.textContent = "-";
    els.quotaUsed.textContent = "-";
    els.userName.textContent = "-";
    els.userType.textContent = "-";
    showToast("已登出");
  } catch (e) {
    showToast("登出失败: " + e.message, true);
  }
}

async function refreshAuthStatus() {
  try {
    const response = await browser.runtime.sendMessage({ type: "baidu:isAuthenticated" });
    const isAuth = response?.authenticated;

    if (isAuth) {
      els.authDot.className = "auth-dot active";
      els.authText.textContent = "已登录";
    } else {
      els.authDot.className = "auth-dot";
      els.authText.textContent = "未登录";
    }
  } catch {
    els.authDot.className = "auth-dot";
    els.authText.textContent = "状态未知";
  }
}

// ============ 网盘信息 ============

async function loadQuotaInfo() {
  try {
    const response = await browser.runtime.sendMessage({ type: "baidu:isAuthenticated" });
    if (!response?.authenticated) {
      return;
    }

    // 获取用户信息
    const userInfo = await browser.runtime.sendMessage({ type: "baidu:getUserInfo" });
    if (userInfo.errno === 0) {
      els.userName.textContent = userInfo.baidu_name || userInfo.netdisk_name || "-";
      els.userType.textContent =
        userInfo.vip_type === 0 ? "普通用户" :
        userInfo.vip_type === 1 ? "普通会员" :
        userInfo.vip_type === 2 ? "超级会员" : "-";
    }

    // 获取配额
    const quota = await browser.runtime.sendMessage({ type: "baidu:getQuota" });
    if (quota.errno === 0) {
      els.quotaTotal.textContent = formatBytes(quota.total);
      els.quotaUsed.textContent = formatBytes(quota.used);
    }
  } catch (e) {
    console.warn("加载网盘信息失败:", e.message);
  }
}

// ============ 工具函数 ============

function formatBytes(bytes) {
  if (!bytes || bytes === 0) return "0 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + " " + sizes[i];
}

function showToast(message, isError = false) {
  const toast = els.toast;
  toast.textContent = message;
  toast.className = "toast" + (isError ? " error" : "");
  clearTimeout(toast._timeout);
  toast._timeout = setTimeout(() => {
    toast.classList.add("hidden");
  }, 2500);
}
