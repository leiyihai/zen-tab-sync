"use strict";

/**
 * 本地存储管理模块
 * 使用 browser.storage.local 持久化配置和同步状态
 */

const STORAGE_KEYS = {
  BAIDU_APP_KEY: "baidu_app_key",
  BAIDU_SECRET_KEY: "baidu_secret_key",
  BAIDU_ACCESS_TOKEN: "baidu_access_token",
  BAIDU_REFRESH_TOKEN: "baidu_refresh_token",
  BAIDU_TOKEN_EXPIRY: "baidu_token_expiry",
  BAIDU_SYNC_FOLDER: "baidu_sync_folder",
  LAST_SYNC_TIMESTAMP: "last_sync_timestamp",
  LAST_SYNC_DATA_HASH: "last_sync_data_hash",
  SYNC_INTERVAL: "sync_interval",
  AUTO_SYNC_ENABLED: "auto_sync_enabled",
  LAST_SYNC_STATUS: "last_sync_status",
  CONFLICT_STRATEGY: "conflict_strategy",
};

const DEFAULTS = {
  [STORAGE_KEYS.SYNC_INTERVAL]: 30,
  [STORAGE_KEYS.AUTO_SYNC_ENABLED]: false,
  [STORAGE_KEYS.CONFLICT_STRATEGY]: "last_write_wins",
  [STORAGE_KEYS.BAIDU_SYNC_FOLDER]: "/apps/zen-tab-sync/",
  [STORAGE_KEYS.LAST_SYNC_STATUS]: { state: "never", message: "", timestamp: 0 },
};

const Storage = {
  /**
   * 获取单个配置值
   */
  async get(key) {
    const result = await browser.storage.local.get(key);
    if (result[key] !== undefined) return result[key];
    return DEFAULTS[key];
  },

  /**
   * 获取多个配置值
   */
  async getMany(keys) {
    const result = await browser.storage.local.get(keys);
    for (const key of keys) {
      if (result[key] === undefined && DEFAULTS[key] !== undefined) {
        result[key] = DEFAULTS[key];
      }
    }
    return result;
  },

  /**
   * 设置单个配置值
   */
  async set(key, value) {
    await browser.storage.local.set({ [key]: value });
  },

  /**
   * 批量设置配置值
   */
  async setMany(obj) {
    await browser.storage.local.set(obj);
  },

  /**
   * 删除配置
   */
  async remove(key) {
    await browser.storage.local.remove(key);
  },

  /**
   * 获取所有同步相关配置
   */
  async getSyncConfig() {
    return this.getMany([
      STORAGE_KEYS.BAIDU_APP_KEY,
      STORAGE_KEYS.BAIDU_SECRET_KEY,
      STORAGE_KEYS.BAIDU_ACCESS_TOKEN,
      STORAGE_KEYS.BAIDU_REFRESH_TOKEN,
      STORAGE_KEYS.BAIDU_TOKEN_EXPIRY,
      STORAGE_KEYS.BAIDU_SYNC_FOLDER,
      STORAGE_KEYS.LAST_SYNC_TIMESTAMP,
      STORAGE_KEYS.SYNC_INTERVAL,
      STORAGE_KEYS.AUTO_SYNC_ENABLED,
      STORAGE_KEYS.CONFLICT_STRATEGY,
    ]);
  },

  /**
   * 保存百度网盘 token
   */
  async saveBaiduToken(tokenData) {
    const expiry = Date.now() + (tokenData.expires_in || 7200) * 1000;
    await this.setMany({
      [STORAGE_KEYS.BAIDU_ACCESS_TOKEN]: tokenData.access_token,
      [STORAGE_KEYS.BAIDU_REFRESH_TOKEN]: tokenData.refresh_token,
      [STORAGE_KEYS.BAIDU_TOKEN_EXPIRY]: expiry,
    });
  },

  /**
   * 清除百度网盘认证信息
   */
  async clearBaiduAuth() {
    await browser.storage.local.remove([
      STORAGE_KEYS.BAIDU_ACCESS_TOKEN,
      STORAGE_KEYS.BAIDU_REFRESH_TOKEN,
      STORAGE_KEYS.BAIDU_TOKEN_EXPIRY,
    ]);
  },

  /**
   * 更新同步状态
   */
  async updateSyncStatus(state, message) {
    const status = { state, message, timestamp: Date.now() };
    await this.set(STORAGE_KEYS.LAST_SYNC_STATUS, status);
    return status;
  },

  /**
   * 保存上次同步的元数据
   */
  async saveSyncMetadata(timestamp, dataHash) {
    await this.setMany({
      [STORAGE_KEYS.LAST_SYNC_TIMESTAMP]: timestamp,
      [STORAGE_KEYS.LAST_SYNC_DATA_HASH]: dataHash,
    });
  },

  keys: STORAGE_KEYS,
};

// 在 background script 中全局可用
if (typeof globalThis !== "undefined") {
  globalThis.Storage = Storage;
}
