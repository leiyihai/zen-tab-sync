"use strict";

/**
 * Popup 脚本
 * 处理弹窗 UI 交互
 */

let currentStatus = { state: "idle", message: "", timestamp: 0 };
let pendingRestoreResolve = null;

// ============ DOM 引用 ============

const els = {
  statusIndicator: document.getElementById("statusIndicator"),
  statusText: document.getElementById("statusText"),
  statusTime: document.getElementById("statusTime"),
  btnUpload: document.getElementById("btnUpload"),
  btnDownload: document.getElementById("btnDownload"),
  workspaceCount: document.getElementById("workspaceCount"),
  tabCount: document.getElementById("tabCount"),
  baiduStatus: document.getElementById("baiduStatus"),
  progressBar: document.getElementById("progressBar"),
  confirmOverlay: document.getElementById("confirmOverlay"),
  confirmMessage: document.getElementById("confirmMessage"),
  infoSection: document.getElementById("infoSection"),
};

// ============ 初始化 ============

document.addEventListener("DOMContentLoaded", async () => {
  await refreshUI();
  await loadLocalDataPreview();

  // 按钮事件
  els.btnUpload.addEventListener("click", handleUpload);
  els.btnDownload.addEventListener("click", handleDownload);
  document.getElementById("btnSettings").addEventListener("click", openSettings);
  document.getElementById("btnCancel").addEventListener("click", cancelRestore);
  document.getElementById("btnConfirm").addEventListener("click", confirmRestore);
});

// ============ UI 刷新 ============

async function refreshUI() {
  // 获取认证状态
  try {
    const response = await browser.runtime.sendMessage({ type: "baidu:isAuthenticated" });
    const isAuth = response?.authenticated;

    els.baiduStatus.textContent = isAuth ? "已登录" : "未登录";
    els.baiduStatus.style.color = isAuth ? "var(--success)" : "var(--text-muted)";
    els.btnUpload.disabled = !isAuth;
    els.btnDownload.disabled = !isAuth;
  } catch {
    els.baiduStatus.textContent = "错误";
    els.btnUpload.disabled = true;
    els.btnDownload.disabled = true;
  }

  // 获取同步状态
  try {
    const status = await browser.runtime.sendMessage({ type: "sync:status" });
    if (status) {
      currentStatus = status;
      updateStatusUI(status);
    }
  } catch {
    // 忽略错误
  }
}

function updateStatusUI(status) {
  const statusDot = document.querySelector(".status-dot");
  statusDot.className = "status-dot " + (status.state || "idle");

  els.statusText.textContent = status.message || "就绪";

  if (status.timestamp > 0) {
    const d = new Date(status.timestamp);
    els.statusTime.textContent = d.toLocaleString("zh-CN", {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } else {
    els.statusTime.textContent = "";
  }

  // 同步中显示进度条
  if (status.state === "uploading" || status.state === "downloading") {
    els.progressBar.classList.remove("hidden");
  } else {
    els.progressBar.classList.add("hidden");
  }
}

async function loadLocalDataPreview() {
  try {
    const data = await browser.runtime.sendMessage({ type: "data:preview" });
    if (data && data.workspaces) {
      els.workspaceCount.textContent = data.workspaces.length;
      const totalTabs = data.workspaces.reduce((sum, ws) => sum + ws.tabs.length, 0);
      els.tabCount.textContent = totalTabs;
    }
  } catch (e) {
    els.workspaceCount.textContent = "-";
    els.tabCount.textContent = "-";
    console.warn("[ZenTabSync] 无法加载本地数据预览:", e.message);
  }
}

// ============ 事件处理 ============

async function handleUpload() {
  setButtonsDisabled(true);
  setStatus("syncing", "正在同步...");
  els.progressBar.classList.remove("hidden");

  try {
    const result = await browser.runtime.sendMessage({ type: "sync:upload" });
    await refreshUI();
    await loadLocalDataPreview();

    if (!result.success && !result.skipped) {
      setStatus("error", result.message);
    }
  } catch (e) {
    setStatus("error", e.message);
  } finally {
    setButtonsDisabled(false);
    // 延迟隐藏进度条
    setTimeout(() => {
      if (currentStatus.state !== "syncing") {
        els.progressBar.classList.add("hidden");
      }
    }, 500);
  }
}

async function handleDownload() {
  setButtonsDisabled(true);
  setStatus("syncing", "正在从云端下载...");
  els.progressBar.classList.remove("hidden");

  try {
    const result = await browser.runtime.sendMessage({ type: "sync:download" });
    await refreshUI();

    if (result.success) {
      await loadLocalDataPreview();
    }
  } catch (e) {
    setStatus("error", e.message);
  } finally {
    setButtonsDisabled(false);
    setTimeout(() => {
      if (currentStatus.state !== "syncing") {
        els.progressBar.classList.add("hidden");
      }
    }, 500);
  }
}

function openSettings() {
  browser.runtime.openOptionsPage();
}

// ============ 确认对话框 ============

function showConfirmDialog(workspaceCount, tabCount, sourceDevice) {
  els.confirmMessage.textContent =
    `即将从「${sourceDevice}」恢复 ${workspaceCount} 个工作区的 ${tabCount} 个标签页。` +
    `当前标签页将保留，但会在此窗口打开所有已同步的标签页。是否继续？`;

  els.confirmOverlay.classList.remove("hidden");

  return new Promise((resolve) => {
    pendingRestoreResolve = resolve;
  });
}

function cancelRestore() {
  els.confirmOverlay.classList.add("hidden");
  if (pendingRestoreResolve) {
    pendingRestoreResolve(false);
    pendingRestoreResolve = null;
  }
}

function confirmRestore() {
  els.confirmOverlay.classList.add("hidden");
  if (pendingRestoreResolve) {
    pendingRestoreResolve(true);
    pendingRestoreResolve = null;
  }
}

// ============ 工具函数 ============

function setStatus(state, message) {
  currentStatus = { state, message, timestamp: Date.now() };
  updateStatusUI(currentStatus);
}

function setButtonsDisabled(disabled) {
  els.btnUpload.disabled = disabled;
  els.btnDownload.disabled = disabled;
}

// ============ 监听来自 background 的消息 ============

browser.runtime.onMessage.addListener((message) => {
  if (message.type === "confirmRestore") {
    return showConfirmDialog(
      message.workspaceCount,
      message.tabCount,
      message.sourceDevice
    );
  }

  // 同步完成通知（来自定时同步）
  if (message.type === "syncComplete") {
    refreshUI();
    loadLocalDataPreview();
    return Promise.resolve();
  }
});
